import type { Steps } from "./config.ts";
import type { Embeddings, Route } from "./credentials.ts";
import { readSignIn, routeOf } from "./credentials.ts";
import { MemoryError } from "./errors.ts";
import { type Account, type Hit, type Item, type ItemPage, KnowzApi, type Origin, type SemanticHits, type Vault } from "./knowz-api.ts";
import { beginSignIn } from "./sign-in.ts";
import * as local from "./store-local.ts";
import * as mcp from "./store-mcp.ts";

/**
 * What a store can lack: search by meaning, deletion of a note, a mark that says where a note came from, any
 * processing of a note, the choice of single steps of it, or the names that Knowz found in a note.
 * The caller asks before it begins something that needs it, and a call that needs it fails as "unsupported".
 */
export type Ability = "meaning" | "forget" | "origins" | "processing" | "steps" | "names";

export interface ItemChange {
  title?: string;
  content?: string;
  vaultId?: string;
  changeReason: string;
}

/** One place that keeps memories. Each vault is in exactly one. */
export interface MemoryStore {
  readonly route: Route;
  readonly lacks: readonly Ability[];

  account(): Promise<Account>;
  listVaults(): Promise<Vault[]>;
  getVault(id: string): Promise<Vault>;
  createVault(name: string, description: string): Promise<Vault>;

  /** A second call with the same origin makes no second note. Without an origin, a store repeats a call only when that is safe. */
  createItem(vaultId: string, title: string, content: string, origin?: Origin, steps?: Steps): Promise<string>;
  /** Null when the note is gone. */
  getItem(id: string): Promise<Item | null>;
  /** The note keeps the steps that it has, unless `anew`. A store that must be told with each text always takes them from `steps`. */
  updateItem(id: string, change: ItemChange, steps?: Steps, anew?: boolean): Promise<void>;
  /** Gives a note that is there other steps, and starts them. */
  process(id: string, steps: Steps): Promise<void>;
  /** The people and places that Knowz found in a note. Empty for a note without entity extraction. */
  namesIn(id: string): Promise<string[]>;
  /** A note that is already gone counts as deleted. */
  deleteItem(id: string): Promise<void>;
  /** The newest first. */
  listItems(vaultId: string, page: number, pageSize: number, children?: boolean): Promise<ItemPage>;
  /** The origins that have a note, with the ID of the note, in all vaults of the account, or only `id`. */
  listOrigins(id?: string): Promise<Map<string, string>>;
  /** The IDs of the notes in this one vault that this program made. */
  listOwn(vaultId: string): Promise<string[]>;

  /** A note with exactly this title comes first, and a note that was just saved is there. */
  wordSearch(vaultId: string, words: string, limit: number, children?: boolean): Promise<Hit[]>;
  semanticSearch(vaultId: string, query: string, limit: number, children?: boolean): Promise<SemanticHits>;
}

export interface OpenOptions {
  timeoutMs?: number;
}

export interface BeginOptions {
  /** The address of the server. Each route has its own usual one. */
  url?: string;
  /** Only for memories on this computer. */
  embeddings?: Embeddings;
}

/** A new account that is not ready yet. */
export interface SignIn {
  /** The page where the person approves it. Empty when nobody has to approve anything. */
  page: string;
  /** The page shows the same code. Empty when the page has none. */
  code: string;
  /** The name of the new account. */
  done: Promise<string>;
  cancel: () => void;
}

/** What each way to a store gives. */
export interface RouteModule {
  open(profile: string, options: OpenOptions): MemoryStore;
  begin(options: BeginOptions): Promise<SignIn>;
}

const api: RouteModule = {
  open: (profile, options) => new KnowzApi({ signIn: () => readSignIn(profile), ...options }),
  begin: ({ url }) => beginSignIn(url),
};

export const ROUTES: Record<Route, RouteModule> = { api, mcp, local };

/** The store of one account, by the route that was chosen for it. */
export function storeFor(profile: string, options: OpenOptions = {}): MemoryStore {
  const route: RouteModule | undefined = ROUTES[routeOf(profile)];
  if (!route) throw new MemoryError("config", `The account "${profile}" was made by a newer version of this program.`);
  return route.open(profile, options);
}

/** What a person must know before they choose a route. */
export const ROUTE_TEXT: Record<Route, { name: string; about: string }> = {
  api: { name: "Knowz account", about: "Everything works. You can limit the sign-in to some vaults in the browser." },
  mcp: { name: "Knowz account, by MCP", about: "For testing. Agents cannot forget a memory there, and old memories of OpenBot cannot go there." },
  local: { name: "This computer only", about: "No account and no network. Nobody makes a backup. Search is by words, or by meaning with a model server of your own." },
};
