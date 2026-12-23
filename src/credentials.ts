import { spawnSync } from "node:child_process";
import { createDecipheriv, scryptSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { hostname } from "node:os";
import { join } from "node:path";
import { MemoryError, patiently } from "./errors.ts";
import { knowzCliDirectory, ownAccountsDirectory } from "./files.ts";

/**
 * Reads the sign-ins that the Knowz CLI saved. This module never writes one, so `knowz login`
 * stays the only place where a Knowz key enters the computer.
 */

const KEYCHAIN_SERVICE = "knowz-cli";
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 } as const;

export interface KnowzSignIn {
  apiUrl: string;
  key: string;
}

/** macOS can ask the user before it gives a key, and nobody may be there. So a read ends after a while. */
let patienceMs = 20_000;
let tell: ((line: string) => void) | null = null;

/** For a command in a terminal: a person sits there, has more time, and is told what macOS wants. */
export function expectPerson(print: (line: string) => void): void {
  patienceMs = 120_000;
  tell = print;
}

export async function readSignIn(profile: string): Promise<KnowzSignIn> {
  const directory = directoryOf(profile);
  if (!directory) throw new MemoryError("signin", `This computer has no Knowz profile "${profile}". ${REPAIR}`);
  const key = usesEncryptedFile(directory) ? readEncryptedFile(directory, profile) : await readKeychain(profile);
  if (!key) throw new MemoryError("signin", `No Knowz sign-in is saved for the profile "${profile}". ${REPAIR}`);
  return { apiUrl: checkedApiUrl(String(profilesIn(directory)[profile]?.apiUrl)), key };
}

export interface Profile {
  name: string;
  /** True for a sign-in that `knowz-openbot account add` made. */
  own: boolean;
}

/** All profiles, also the ones that the Knowz CLI lists although nobody signed in to them. */
export function profiles(): Profile[] {
  const names = new Set([knowzCliDirectory(), ownAccountsDirectory()].flatMap((directory) => Object.keys(profilesIn(directory))));
  return [...names].map((name) => ({ name, own: directoryOf(name) === ownAccountsDirectory() }));
}

/** Looks if there is a key, and does not read it, because macOS asks the user about each key that a program reads. */
export function isSignedIn(profile: string): boolean {
  const directory = directoryOf(profile);
  if (!directory) return false;
  if (usesEncryptedFile(directory)) return readEncryptedFile(directory, profile) !== null;
  if (process.platform !== "darwin") return new (keyring().Entry)(KEYCHAIN_SERVICE, profile).getPassword() !== null;
  return spawnSync("/usr/bin/security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", profile], { stdio: "ignore" }).status === 0;
}

const REPAIR = "To sign in again, run `knowz-openbot account renew` in a terminal.";

function directoryOf(profile: string): string | null {
  return [knowzCliDirectory(), ownAccountsDirectory()].find((directory) => Object.hasOwn(profilesIn(directory), profile)) ?? null;
}

function profilesIn(directory: string): Record<string, { apiUrl?: unknown } | undefined> {
  const path = join(directory, "config.json");
  if (!existsSync(path)) return {};
  return (parseJson(readFileSync(path, "utf8")) as { profiles?: Record<string, { apiUrl?: unknown }> } | null)?.profiles ?? {};
}

/** Plain http would send the key in clear text, so only a server on this computer may use it. */
export function checkedApiUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new MemoryError("config", "The Knowz profile has an API address that is not a URL.");
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new MemoryError("config", "The Knowz API address must use https, or http on this computer.");
  }
  if (url.username || url.password) {
    throw new MemoryError("config", "The Knowz API address must not contain a user name or password.");
  }
  return url.origin + url.pathname.replace(/\/+$/u, "");
}

function usesEncryptedFile(directory: string): boolean {
  if (process.env.KNOWZ_FORCE_FILE_KEYSTORE === "1") return true;
  const marker = join(directory, "credential-backend");
  return existsSync(marker) && readFileSync(marker, "utf8").trim() === "encrypted-file";
}

function keyring(): typeof import("@napi-rs/keyring") {
  return createRequire(import.meta.url)("@napi-rs/keyring") as typeof import("@napi-rs/keyring");
}

/** Reads that wait for the user. A second read of the same key joins the first, so macOS asks once. */
const reads = new Map<string, Promise<string | null>>();

/** True while macOS shows its question. Node.js cannot end by itself then. */
export const keychainWaits = (): boolean => reads.size > 0;

async function readKeychain(profile: string): Promise<string | null> {
  const read = reads.get(profile) ?? new (keyring().AsyncEntry)(KEYCHAIN_SERVICE, profile).getPassword().finally(() => reads.delete(profile));
  reads.set(profile, read);
  const question = `macOS asks if "node" may read the Knowz sign-in "${profile}" in the keychain`;
  const allow = "Enter the login password of this Mac there, and choose Always Allow.";
  const hint = setTimeout(() => tell?.(`${question}. ${allow}`), 1_500);
  try {
    return await patiently(read, patienceMs, () => new MemoryError("signin", `${question}, and nobody answered. ${allow} Then try again.`));
  } catch (error) {
    if (error instanceof MemoryError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/no (?:matching )?entry|not found|no such|does not exist/iu.test(message)) return null;
    throw new MemoryError(
      "signin",
      "The system keychain is locked or did not allow the read. Unlock it, then try again.",
      { cause: error },
    );
  } finally {
    clearTimeout(hint);
  }
}

interface Envelope {
  mode: "passphrase" | "machine-bound";
  salt: string;
  nonce: string;
  ct: string;
  tag: string;
}

function readEncryptedFile(directory: string, profile: string): string | null {
  const path = join(directory, "credentials.enc");
  if (!existsSync(path)) return null;
  try {
    const envelope = JSON.parse(readFileSync(path, "utf8")) as Envelope;
    const bytes = (value: string) => Buffer.from(value, "base64");
    const secret =
      envelope.mode === "passphrase"
        ? (process.env.KNOWZ_KEYRING_PASSPHRASE ?? "")
        : Buffer.concat([
            bytes(readFileSync(join(directory, ".install-salt"), "utf8")),
            Buffer.from(hostname()),
          ]);
    const key = scryptSync(secret, bytes(envelope.salt), 32, SCRYPT);
    const decipher = createDecipheriv("aes-256-gcm", key, bytes(envelope.nonce), { authTagLength: 16 });
    decipher.setAuthTag(bytes(envelope.tag));
    const plain = Buffer.concat([decipher.update(bytes(envelope.ct)), decipher.final()]).toString("utf8");
    const value = (JSON.parse(plain) as Record<string, unknown>)[profile];
    return typeof value === "string" && value ? value : null;
  } catch (error) {
    throw new MemoryError("signin", `The saved Knowz sign-in cannot be opened. ${REPAIR}`, {
      cause: error,
    });
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
