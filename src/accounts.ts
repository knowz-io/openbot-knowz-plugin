import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { freeName } from "./config.ts";
import { isSignedIn, profiles, readSignIn } from "./credentials.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { ownAccountsDirectory } from "./files.ts";
import { type Account, KnowzApi } from "./knowz-api.ts";

/** A server that does not answer must not hold up the list of the others. */
const TIMEOUT_MS = 6_000;

/** One Knowz account that the settings use, or that was added for OpenBot. */
export interface SavedAccount extends Account {
  /** The name of the sign-in. */
  profile: string;
  label: string;
}

export interface Accounts {
  accounts: SavedAccount[];
  /** Sign-ins that do not work now. */
  broken: { profile: string; reason: string }[];
  /**
   * Sign-ins of other Knowz programs on this computer. Their keys are not read, because nobody chose them
   * here, and because macOS asks the user about each key that is read for the first time.
   */
  others: string[];
}

export async function listAccounts(inUse: string[]): Promise<Accounts> {
  const known = profiles();
  const opened = known.filter(({ name, own }) => (own && isSignedIn(name)) || inUse.includes(name)).map(({ name }) => name);
  const answers = await Promise.all(
    [...new Set([...opened, ...inUse])].map(async (profile) => {
      try {
        return { profile, account: await openAccount(profile) };
      } catch (error) {
        return { profile, reason: toMemoryError(error).message };
      }
    }),
  );
  const accounts = answers.flatMap(({ account }) => (account ? [account] : []));
  const labels = accounts.map(({ label }) => label);
  for (const account of accounts) {
    if (labels.filter((label) => label === account.label).length > 1) account.label += `, sign-in "${account.profile}"`;
  }
  return {
    accounts,
    broken: answers.flatMap(({ profile, reason }) => (reason === undefined ? [] : [{ profile, reason }])),
    others: known.map(({ name }) => name).filter((name) => !opened.includes(name) && isSignedIn(name)),
  };
}

/** Reads the key of one sign-in, and asks Knowz whose it is. */
export async function openAccount(profile: string): Promise<SavedAccount> {
  const account = await new KnowzApi({ signIn: () => readSignIn(profile), timeoutMs: TIMEOUT_MS }).account();
  return { ...account, profile, label: account.email ? `${account.workspace} (${account.email})` : account.workspace };
}

/** Finds a sign-in by its name, or by a workspace or email that only one opened account has. */
export function accountNamed({ accounts, others }: Accounts, wanted: string): string {
  const text = wanted.trim().toLowerCase();
  const names = [...accounts.map(({ profile }) => profile), ...others];
  const byName = names.find((name) => name === wanted.trim()) ?? names.find((name) => name.toLowerCase() === text);
  const matches = accounts.filter((account) => account.email.toLowerCase() === text || account.workspace.toLowerCase() === text);
  const found = byName ?? (matches.length === 1 ? matches[0]!.profile : undefined);
  if (found) return found;
  const problem = matches.length > 1 ? `More than one account fits "${wanted}".` : `No Knowz sign-in fits "${wanted}".`;
  const list = [...accounts.map(({ profile, label }) => `${profile} = ${label}`), ...others].join("; ");
  throw new MemoryError("signin", `${problem} ${list ? `This computer has: ${list}.` : ""} To add one, run: knowz-openbot account add`);
}

/**
 * Signs in with the Knowz command line, in the browser of the user. The sign-in goes to the keychain as usual.
 * Its profile goes to a folder of the adapter, because `knowz login` makes a new profile the active one,
 * and that would send the other work of the user to a different account.
 */
export async function addAccount(apiUrl?: string): Promise<string> {
  const profile = freeName("openbot", profiles().map(({ name }) => name));
  mkdirSync(ownAccountsDirectory(), { recursive: true, mode: 0o700 });
  const installed = spawnSync("knowz", ["--version"], { stdio: "ignore" }).status === 0;
  const [program, first] = installed ? ["knowz", []] : ["npx", ["--yes", "@knowzai/cli"]];
  const args = [...(first as string[]), "login", "--sso", "--profile", profile, ...(apiUrl ? ["--api-url", apiUrl] : [])];
  const { KNOWZ_PROFILE: _profile, KNOWZ_API_URL: _url, ...env } = process.env;
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(program as string, args, { stdio: "inherit", env: { ...env, KNOWZ_CONFIG_DIR: ownAccountsDirectory() } });
    child.on("error", reject);
    child.on("close", resolve);
  });
  if (code !== 0) throw new MemoryError("signin", "The Knowz sign-in did not finish. Nothing was changed.");
  await readSignIn(profile);
  return profile;
}
