import { isSignedIn, profiles, type Route, routeOf } from "./credentials.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import type { Account } from "./knowz-api.ts";
import { openInBrowser } from "./sign-in.ts";
import { type Ability, type BeginOptions, ROUTES, storeFor } from "./store.ts";

/** A server that does not answer must not hold up the list of the others. */
const TIMEOUT_MS = 6_000;

/** One Knowz account that the settings use, or that was added for OpenBot. */
export interface SavedAccount extends Account {
  /** The name of the sign-in. */
  profile: string;
  label: string;
  route: Route;
  /** What agents cannot do in the vaults of this account. */
  lacks: readonly Ability[];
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
  const store = storeFor(profile, { timeoutMs: TIMEOUT_MS });
  const account = await store.account();
  const label = account.email ? `${account.workspace} (${account.email})` : account.workspace;
  return { ...account, profile, label: store.route === "mcp" ? `${label}, by MCP` : label, route: store.route, lacks: store.lacks };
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
 * Adds one more account by the route that the person chose, with a sign-in in the browser where one is needed.
 * It does not change the account of other Knowz programs.
 */
export async function addAccount(print: (line: string) => void, route: Route = "api", options: BeginOptions = {}): Promise<string> {
  const { page, code, done } = await ROUTES[route].begin(options);
  if (!page) return done;
  print(code
    ? `Approve the sign-in in your browser. The page says "Knowz memory for OpenBot", or "Knowz CLI" on an older Knowz server. The code is ${code}.`
    : "Approve the sign-in in your browser.");
  print(openInBrowser(page) ? `If no page opens: ${page}` : page);
  return done;
}
