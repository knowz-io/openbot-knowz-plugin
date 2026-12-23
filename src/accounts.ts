import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { freeName } from "./config.ts";
import { isSignedIn, profiles, readSignIn } from "./credentials.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { ownAccountsDirectory } from "./files.ts";
import { type Account, KnowzApi } from "./knowz-api.ts";

/** One Knowz account that this computer is signed in to. */
export interface SavedAccount extends Account {
  /** The name of the sign-in. */
  profile: string;
  /** More sign-ins to the same account, which nothing here uses. */
  otherProfiles: string[];
  label: string;
}

export interface Accounts {
  accounts: SavedAccount[];
  /** Sign-ins that do not work now. */
  broken: { profile: string; reason: string }[];
}

/** A server that does not answer must not hold up the list of the others. */
const TIMEOUT_MS = 6_000;

/**
 * One entry for each account. A sign-in that the settings use, or that was made for OpenBot, always has its
 * own entry, because it can be limited to some vaults.
 */
export async function listAccounts(inUse: string[]): Promise<Accounts> {
  const known = profiles().filter(({ name }) => isSignedIn(name));
  const special = known.filter(({ name, own }) => own || inUse.includes(name)).map(({ name }) => name);
  const names = [...special, ...known.map(({ name }) => name).filter((name) => !special.includes(name))];
  const answers = await Promise.all(
    names.map(async (profile) => {
      try {
        return { profile, account: await new KnowzApi({ signIn: () => readSignIn(profile), timeoutMs: TIMEOUT_MS }).account() };
      } catch (error) {
        return { profile, reason: toMemoryError(error).message };
      }
    }),
  );
  const accounts: SavedAccount[] = [];
  const broken: Accounts["broken"] = [];
  for (const { profile, account, reason } of answers) {
    if (!account) {
      broken.push({ profile, reason });
      continue;
    }
    const same = special.includes(profile) ? undefined : accounts.find((entry) => entry.id === account.id && !special.includes(entry.profile));
    if (same) same.otherProfiles.push(profile);
    else accounts.push({ ...account, profile, otherProfiles: [], label: labelOf(account) });
  }
  const labels = accounts.map((account) => account.label);
  for (const account of accounts) {
    if (labels.filter((label) => label === account.label).length > 1) account.label += `, sign-in "${account.profile}"`;
  }
  return { accounts, broken };
}

function labelOf({ workspace, email }: Account): string {
  return email ? `${workspace} (${email})` : workspace;
}

/** Finds an account by the name of a sign-in, or by a workspace or email that only one account has. */
export function accountNamed(accounts: SavedAccount[], wanted: string): SavedAccount {
  const text = wanted.trim().toLowerCase();
  const byProfile = accounts.find((account) => [account.profile, ...account.otherProfiles].some((name) => name.toLowerCase() === text));
  const others = accounts.filter((account) => account.email.toLowerCase() === text || account.workspace.toLowerCase() === text);
  const found = byProfile ?? (others.length === 1 ? others[0] : undefined);
  if (found) return found;
  const list = accounts.map((account) => `${account.profile} = ${account.label}`).join("; ");
  const problem = others.length > 1 ? `More than one account fits "${wanted}".` : `No Knowz sign-in fits "${wanted}".`;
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
  readSignIn(profile);
  return profile;
}
