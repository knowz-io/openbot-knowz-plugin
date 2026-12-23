import { createDecipheriv, scryptSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { MemoryError } from "./errors.ts";

/**
 * Reads the sign-in that the Knowz CLI saved. This module never writes it, so `knowz login`
 * stays the only place where a Knowz key enters the computer.
 */

const KEYCHAIN_SERVICE = "knowz-cli";
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 } as const;

export interface KnowzSignIn {
  apiUrl: string;
  key: string;
}

export function knowzCliDirectory(): string {
  return process.env.KNOWZ_CONFIG_DIR ?? join(homedir(), ".knowz");
}

export function readSignIn(profile: string): KnowzSignIn {
  const apiUrl = profileApiUrl(profile);
  const key = usesEncryptedFile() ? readEncryptedFile(profile) : readKeychain(profile);
  if (!key) {
    throw new MemoryError("signin", `No Knowz sign-in is saved for the profile "${profile}". ${signInHint(profile)}`);
  }
  return { apiUrl, key };
}

export function signInHint(profile: string): string {
  return `Run: knowz login --sso --profile ${profile}`;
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

function profileApiUrl(profile: string): string {
  const path = join(knowzCliDirectory(), "config.json");
  if (!existsSync(path)) {
    throw new MemoryError("signin", `The Knowz CLI is not set up. ${signInHint(profile)}`);
  }
  const config = parseJson(readFileSync(path, "utf8")) as {
    profiles?: Record<string, { apiUrl?: unknown } | undefined>;
  } | null;
  const apiUrl = config?.profiles?.[profile]?.apiUrl;
  if (typeof apiUrl !== "string") {
    throw new MemoryError("signin", `The Knowz CLI has no profile "${profile}". ${signInHint(profile)}`);
  }
  return checkedApiUrl(apiUrl);
}

function usesEncryptedFile(): boolean {
  if (process.env.KNOWZ_FORCE_FILE_KEYSTORE === "1") return true;
  const marker = join(knowzCliDirectory(), "credential-backend");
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

function readEncryptedFile(profile: string): string | null {
  const directory = knowzCliDirectory();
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
    throw new MemoryError("signin", `The saved Knowz sign-in cannot be opened. ${signInHint(profile)}`, {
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
