import { createDecipheriv, scryptSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { hostname } from "node:os";
import { join } from "node:path";
import { MemoryError } from "./errors.ts";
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

export function readSignIn(profile: string): KnowzSignIn {
  const directory = directoryOf(profile);
  if (!directory) throw new MemoryError("signin", `This computer has no Knowz profile "${profile}". ${REPAIR}`);
  const key = savedKey(directory, profile);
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

export function isSignedIn(profile: string): boolean {
  const directory = directoryOf(profile);
  return directory !== null && savedKey(directory, profile) !== null;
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

function savedKey(directory: string, profile: string): string | null {
  return usesEncryptedFile(directory) ? readEncryptedFile(directory, profile) : readKeychain(profile);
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

function readKeychain(profile: string): string | null {
  try {
    const { Entry } = createRequire(import.meta.url)("@napi-rs/keyring") as typeof import("@napi-rs/keyring");
    return new Entry(KEYCHAIN_SERVICE, profile).getPassword();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/no (?:matching )?entry|not found|no such|does not exist/iu.test(message)) return null;
    throw new MemoryError(
      "signin",
      "The system keychain is locked or did not allow the read. Unlock it, then try again.",
      { cause: error },
    );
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
