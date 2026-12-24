import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { MemoryError, patiently } from "./errors.ts";
import { adapterDirectory, knowzCliDirectory, ownAccountsDirectory, writePrivateFile } from "./files.ts";
import { parseJson } from "./helpers.ts";

/**
 * Keeps the sign-ins of this program, and reads those that the Knowz CLI saved. It never changes one of the CLI.
 * Both use the keychain, or on a computer without one a file of the same form. That file is encrypted with a key that is made
 * from another file next to it, so it protects against a copy of the one file only.
 */

const OWN_SERVICE = "knowz-openbot";
const CLI_SERVICE = "knowz-cli";
const ENCRYPTED_FILE = "encrypted-file";
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 } as const;

export interface KnowzSignIn {
  apiUrl: string;
  key: string;
}

/** The way to the memories of an account: the Knowz API, the MCP server of Knowz, or a file on this computer. */
export type Route = "api" | "mcp" | "local";

/** A model server on this computer that turns text into numbers, for a search by meaning. */
export interface Embeddings {
  url: string;
  model: string;
}

/** What the accounts file has for one account. It never has a secret. An entry without a route is one of the Knowz API. */
export interface ProfileEntry {
  route?: Route;
  apiUrl?: string;
  mcpUrl?: string;
  embeddings?: Embeddings;
  /** When this program made the account. A name can be used again after its account was removed. */
  made?: string;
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
  const { apiUrl } = entryOf(profile);
  return { key: await readSecret(profile), apiUrl: checkedApiUrl(String(apiUrl)) };
}

/** The key of an account, or what its route keeps in place of one. */
export async function readSecret(profile: string): Promise<string> {
  const directory = directoryOf(profile);
  if (!directory) throw noProfile(profile);
  const secret = usesEncryptedFile(directory) ? readEncryptedFile(directory, profile) : await readFirst(servicesOf(directory, profile), profile);
  if (!secret) throw new MemoryError("signin", `No Knowz sign-in is saved for the profile "${profile}". ${REPAIR}`);
  return secret;
}

export function entryOf(profile: string): ProfileEntry {
  const directory = directoryOf(profile);
  const entry = directory && profilesIn(directory)[profile];
  if (!entry) throw noProfile(profile);
  return entry;
}

/** An account that is not there counts as one of the Knowz API, and its first use says that it is missing. */
export function routeOf(profile: string): Route {
  // Only this program knows routes, so a word that the Knowz CLI may have there means nothing.
  const route = directoryOf(profile) === ownAccountsDirectory() ? entryOf(profile).route : undefined;
  return route ?? "api";
}

/** Changes when the name belongs to another account, for example a new one after the old one was removed. */
export function versionOf(profile: string): string {
  if (!directoryOf(profile)) return "";
  const { route, apiUrl, mcpUrl, made } = entryOf(profile);
  return JSON.stringify([route, apiUrl, mcpUrl, made]);
}

/** The Knowz server of a sign-in. This reads no key. */
export function serverOf(profile: string): string | undefined {
  if (!directoryOf(profile)) return undefined;
  const { apiUrl, mcpUrl } = entryOf(profile);
  return mcpUrl ?? apiUrl;
}

const noProfile = (profile: string) => new MemoryError("signin", `This computer has no Knowz profile "${profile}". ${REPAIR}`);

/** Keeps a new sign-in of this program for the Knowz API. */
export const saveSignIn = (profile: string, { apiUrl, key }: KnowzSignIn): Promise<void> => saveAccount(profile, { apiUrl }, key);

/** Keeps an account of this program, new or changed. An account without a secret has none in the keychain either. */
export async function saveAccount(profile: string, entry: ProfileEntry, secret?: string): Promise<void> {
  if (secret !== undefined) await saveSecret(profile, secret);
  writeProfiles({ ...profilesIn(ownAccountsDirectory()), [profile]: { made: new Date().toISOString(), ...entry } });
}

export async function saveSecret(profile: string, secret: string): Promise<void> {
  const directory = ownAccountsDirectory();
  if (!usesEncryptedFile(directory)) {
    try {
      await new (keyring().AsyncEntry)(OWN_SERVICE, itemName(OWN_SERVICE, profile)).setPassword(secret);
    } catch (error) {
      if (process.platform === "darwin") {
        throw new MemoryError("signin", "The keychain did not take the Knowz sign-in. Unlock it, then try again.", { cause: error });
      }
      writePrivateFile(join(directory, "credential-backend"), ENCRYPTED_FILE);
    }
  }
  if (usesEncryptedFile(directory)) writeEncryptedFile(directory, { ...openEncryptedFile(directory), [profile]: secret });
}

/** Removes an account of this program from the computer. A key works until somebody revokes it in Knowz, and a file with memories stays. */
export function forgetSignIn(profile: string): void {
  const directory = ownAccountsDirectory();
  const { [profile]: found, ...rest } = profilesIn(directory);
  if (!found) throw new MemoryError("invalid", `"${profile}" is not a sign-in that knowz-openbot made.`);
  if (found.route === "local") return writeProfiles(rest);
  if (usesEncryptedFile(directory)) {
    const { [profile]: _key, ...keys } = openEncryptedFile(directory);
    writeEncryptedFile(directory, keys);
  } else {
    for (const service of servicesOf(directory, profile)) {
      if (process.platform === "darwin") spawnSync("/usr/bin/security", ["delete-generic-password", "-s", service, "-a", itemName(service, profile)], { stdio: "ignore" });
      else new (keyring().Entry)(service, itemName(service, profile)).deletePassword();
    }
  }
  writeProfiles(rest);
}

function writeProfiles(profiles: object): void {
  writePrivateFile(join(ownAccountsDirectory(), "config.json"), `${JSON.stringify({ profiles }, null, 2)}\n`);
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
  if (routeOf(profile) === "local") return true;
  if (usesEncryptedFile(directory)) return readEncryptedFile(directory, profile) !== null;
  return servicesOf(directory, profile).some((service) =>
    process.platform === "darwin"
      ? spawnSync("/usr/bin/security", ["find-generic-password", "-s", service, "-a", itemName(service, profile)], { stdio: "ignore" }).status === 0
      : new (keyring().Entry)(service, itemName(service, profile)).getPassword() !== null,
  );
}

const REPAIR = "To sign in again, run `knowz-openbot account renew` in a terminal.";

/** A new account of this program gets a name that is free in both places. So when both have it, the CLI got its profile later. */
function directoryOf(profile: string): string | null {
  return [ownAccountsDirectory(), knowzCliDirectory()].find((directory) => Object.hasOwn(profilesIn(directory), profile)) ?? null;
}

/** Until version 0.5, the Knowz CLI saved the sign-ins of this program too. What it has for a profile of its own is not ours. */
function servicesOf(directory: string, profile: string): string[] {
  if (directory !== ownAccountsDirectory()) return [CLI_SERVICE];
  return Object.hasOwn(profilesIn(knowzCliDirectory()), profile) ? [OWN_SERVICE] : [OWN_SERVICE, CLI_SERVICE];
}

/** There is one keychain, so a second folder of settings, such as one for a test, needs names of its own. */
function itemName(service: string, profile: string): string {
  const directory = adapterDirectory();
  if (service !== OWN_SERVICE || directory === join(userInfo().homedir, ".knowz", "openbot-memory")) return profile;
  return `${profile} ${createHash("sha256").update(directory).digest("hex").slice(0, 8)}`;
}

function profilesIn(directory: string): Record<string, ProfileEntry | undefined> {
  const path = join(directory, "config.json");
  if (!existsSync(path)) return {};
  return (parseJson(readFileSync(path, "utf8")) as { profiles?: Record<string, ProfileEntry> } | null)?.profiles ?? {};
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

/** For a folder that goes away again: its sign-ins stay out of the keychain, and go away with it. */
export const useEncryptedFile = (): void => writePrivateFile(join(ownAccountsDirectory(), "credential-backend"), ENCRYPTED_FILE);

function usesEncryptedFile(directory: string): boolean {
  if (process.env.KNOWZ_FORCE_FILE_KEYSTORE === "1") return true;
  const marker = join(directory, "credential-backend");
  return existsSync(marker) && readFileSync(marker, "utf8").trim() === ENCRYPTED_FILE;
}

function keyring(): typeof import("@napi-rs/keyring") {
  return createRequire(import.meta.url)("@napi-rs/keyring") as typeof import("@napi-rs/keyring");
}

/** Reads that wait for the user. A second read of the same key joins the first, so macOS asks once. */
const reads = new Map<string, Promise<string | null>>();

/** True while macOS shows its question. Node.js cannot end by itself then. */
export const keychainWaits = (): boolean => reads.size > 0;

async function readFirst(services: string[], profile: string): Promise<string | null> {
  for (const service of services) {
    const key = await readKeychain(service, profile);
    if (key) return key;
  }
  return null;
}

async function readKeychain(service: string, profile: string): Promise<string | null> {
  const item = `${service} ${profile}`;
  const read = reads.get(item) ?? new (keyring().AsyncEntry)(service, itemName(service, profile)).getPassword().finally(() => reads.delete(item));
  reads.set(item, read);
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
  const value = openEncryptedFile(directory)[profile];
  return typeof value === "string" && value ? value : null;
}

/** The key for the file. A copy of the file alone cannot be opened, and a copy of the whole folder can. */
function machineKey(directory: string, salt: Buffer): Buffer {
  const install = Buffer.from(readFileSync(join(directory, ".install-salt"), "utf8"), "base64");
  return scryptSync(Buffer.concat([install, Buffer.from(hostname())]), salt, 32, SCRYPT);
}

function writeEncryptedFile(directory: string, keys: Record<string, unknown>): void {
  if (!existsSync(join(directory, ".install-salt"))) writePrivateFile(join(directory, ".install-salt"), randomBytes(32).toString("base64"));
  const [salt, nonce] = [randomBytes(16), randomBytes(12)];
  const cipher = createCipheriv("aes-256-gcm", machineKey(directory, salt), nonce);
  const ct = Buffer.concat([cipher.update(JSON.stringify(keys), "utf8"), cipher.final()]);
  const text = (value: Buffer) => value.toString("base64");
  const envelope: Envelope = { mode: "machine-bound", salt: text(salt), nonce: text(nonce), ct: text(ct), tag: text(cipher.getAuthTag()) };
  writePrivateFile(join(directory, "credentials.enc"), JSON.stringify({ v: 1, ...envelope }));
}

function openEncryptedFile(directory: string): Record<string, unknown> {
  const path = join(directory, "credentials.enc");
  if (!existsSync(path)) return {};
  try {
    const envelope = JSON.parse(readFileSync(path, "utf8")) as Envelope;
    const bytes = (value: string) => Buffer.from(value, "base64");
    const salt = bytes(envelope.salt);
    const key = envelope.mode === "passphrase" ? scryptSync(process.env.KNOWZ_KEYRING_PASSPHRASE ?? "", salt, 32, SCRYPT) : machineKey(directory, salt);
    const decipher = createDecipheriv("aes-256-gcm", key, bytes(envelope.nonce), { authTagLength: 16 });
    decipher.setAuthTag(bytes(envelope.tag));
    const plain = Buffer.concat([decipher.update(bytes(envelope.ct)), decipher.final()]).toString("utf8");
    return JSON.parse(plain) as Record<string, unknown>;
  } catch (error) {
    throw new MemoryError("signin", `The saved Knowz sign-in cannot be opened. ${REPAIR}`, {
      cause: error,
    });
  }
}
