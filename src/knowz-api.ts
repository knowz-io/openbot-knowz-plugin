import { randomUUID } from "node:crypto";
import { type Steps, USUAL } from "./config.ts";
import type { KnowzSignIn } from "./credentials.ts";
import { MemoryError } from "./errors.ts";
import { asList, asRecord, oneLine, parseJson, text } from "./helpers.ts";
import { fetchWhole, OneAtATime, patientSend, type Reply, retryAfterMs } from "./http.ts";
import type { ItemChange, MemoryStore } from "./store.ts";

export interface Vault {
  id: string;
  name: string;
  description: string;
  parentId: string | null;
  canRead: boolean;
  canWrite: boolean;
  /** How many notes it has, without the vaults below it. */
  notes: number;
}

export interface Account {
  workspace: string;
  email: string;
}

export interface Item {
  id: string;
  title: string;
  content: string;
  vaultId: string;
  updatedAt: string;
  /** This program made it, so it can follow the processing of a vault. A note of a person never does. */
  own?: boolean;
}

/** One result of a search. The text is the start of the note, or empty when Knowz sent none. */
export interface Hit {
  id: string;
  start: string;
}

/** Where a note came from. Knowz keeps one note for one origin. */
export interface Origin {
  id: string;
  writtenAt: string;
}

export interface SemanticHits {
  hits: Hit[];
  /** False when Knowz answered without its vector index, so near matches can be missing. */
  complete: boolean;
}

export interface ItemPage {
  items: { id: string; title: string; updatedAt: string }[];
  total: number;
}

export interface KnowzApiOptions {
  signIn: () => KnowzSignIn | Promise<KnowzSignIn>;
  timeoutMs?: number;
}

/** The folder of the notes that were memories of OpenBot. The rest of the path is the ID that OpenBot gave. */
const MOST_NAME_CHARS = 80;
const ORIGINS = "openbot-memory/from-openbot";
/** The folder of all notes that this program makes. */
const OWN = "openbot-memory";

interface RequestOptions {
  body?: unknown;
  timeoutMs?: number;
  /** For a call that would make a second object when it runs twice. */
  once?: boolean;
}

/** The part of the Knowz REST API that memory needs. */
export class KnowzApi implements MemoryStore {
  readonly route = "api";
  readonly lacks = [];
  readonly #options: KnowzApiOptions;
  #signIn: KnowzSignIn | null = null;
  #semanticRoute: "search" | "query" = "search";
  readonly #searches = new OneAtATime();

  constructor(options: KnowzApiOptions) {
    this.#options = options;
  }

  /** Who the sign-in belongs to. */
  async account(): Promise<Account> {
    const signIn = (this.#signIn ??= await this.#options.signIn());
    const reply = await this.#send("POST", "/api/v1/auth/validate-key", { body: { apiKey: signIn.key } });
    // This address answers 400 for a key that it does not know.
    const data = asRecord(dataOf(reply.status === 400 ? { ...reply, status: 401 } : reply));
    const tenant = asRecord(data?.tenant);
    const user = asRecord(data?.user);
    return { workspace: text(tenant?.name), email: text(user?.email) || text(tenant?.email) };
  }

  async listVaults(): Promise<Vault[]> {
    const data = await this.#data("GET", "/api/v1/vaults");
    const list = Array.isArray(data) ? data : asList(asRecord(data)?.items);
    return list.map(toVault);
  }

  async getVault(id: string): Promise<Vault> {
    return toVault(await this.#data("GET", `/api/v1/vaults/${encodeURIComponent(id)}`));
  }

  async createVault(name: string, description: string): Promise<Vault> {
    const reply = await this.#send("POST", "/api/v1/vaults", { body: { name, description }, once: true });
    // A sign-in for chosen vaults gets the same answer here as one that ended.
    if (reply.status === 401 && (await this.account().catch(() => null))) {
      throw new MemoryError("forbidden", "This Knowz sign-in is limited to some vaults, so it cannot make a vault. Use one of its vaults, or sign in again and choose all vaults.");
    }
    return toVault(dataOf(reply));
  }

  /**
   * The unique path makes a second attempt safe: when the first answer was lost, Knowz returns
   * the item that the first attempt made. A note with an origin has the same path in every run.
   */
  async createItem(vaultId: string, title: string, content: string, origin?: Origin, steps: Steps = USUAL): Promise<string> {
    const operation = origin?.id ?? randomUUID();
    const body = {
      title,
      content,
      vaultId,
      type: "Note",
      ...planOf(steps),
      filePath: `${origin ? ORIGINS : OWN}/${operation}`,
      contentHash: operation,
      // The day that Knowz shows, and the day that words like "tomorrow" in the text refer to.
      ...(origin && { primaryDate: origin.writtenAt, temporalAnchorAt: origin.writtenAt }),
    };
    const data = asRecord(await this.#data("POST", "/api/v1/knowledge", { body }));
    return requiredId(data?.id);
  }

  async getItem(id: string): Promise<Item | null> {
    const reply = await this.#send("GET", itemPath(id));
    if (reply.status === 404) return null;
    const data = asRecord(dataOf(reply));
    return {
      id: requiredId(data?.id),
      title: text(data?.title),
      content: text(data?.content),
      vaultId: text(data?.vaultId),
      updatedAt: text(data?.updatedAt),
      own: text(data?.filePath).startsWith(`${OWN}/`),
    };
  }

  async updateItem(id: string, change: ItemChange, steps: Steps = USUAL, anew = false): Promise<void> {
    // Without a word about enrichment, a note keeps the steps that it had, such as its summary.
    dataOf(await this.#send("PUT", itemPath(id), { body: anew ? { ...change, ...planOf(steps) } : change }));
  }

  async namesIn(id: string): Promise<string[]> {
    const reply = await this.#send("GET", `${itemPath(id)}/linked-entities`);
    // An older server does not know the address.
    if (reply.status === 404) return [];
    const data = asRecord(dataOf(reply));
    const linked = [...asList(data?.people), ...asList(data?.places)].map((entry) => text(asRecord(entry)?.name));
    // Knowz links a person only when it is sure who that is. A name alone is still what the note is about.
    // A name comes from the text of a note, so it can be anything. A real one is short.
    const names = [...asList(data?.pendingPersonNames).map(text), ...linked].map(oneLine);
    return [...new Set(names)].filter((name) => name !== "" && name.length <= MOST_NAME_CHARS);
  }

  /** A change of the plan alone starts nothing, so this asks for a run too. An older Knowz server does every step in that run. */
  async process(id: string, steps: Steps): Promise<void> {
    dataOf(await this.#send("PUT", itemPath(id), { body: planOf(steps) }));
    const reply = await this.#send("POST", `${itemPath(id)}/regenerate`, { body: { useStoredPlan: true } });
    // A sign-in for chosen vaults gets the same answer here as one that ended.
    if (reply.status === 401 && (await this.account().catch(() => null))) {
      throw new MemoryError("forbidden", "This Knowz sign-in is limited to some vaults, so it cannot start the processing of a note that is there already. Sign in again and choose all vaults, or do it in the Knowz app.");
    }
    dataOf(reply);
  }

  /** An item that is already gone counts as deleted. */
  async deleteItem(id: string): Promise<void> {
    const reply = await this.#send("DELETE", itemPath(id));
    if (reply.status !== 404) dataOf(reply);
  }

  async listItems(vaultId: string, page: number, pageSize: number, children = false): Promise<ItemPage> {
    const query = new URLSearchParams({
      vaultId,
      includeDescendants: String(children),
      pageNumber: String(page),
      pageSize: String(pageSize),
    });
    const data = asRecord(await this.#data("GET", `/api/v1/knowledge?${query}`));
    return {
      items: asList(data?.items).map((entry) => {
        const item = asRecord(entry);
        return { id: requiredId(item?.id), title: text(item?.title), updatedAt: text(item?.updatedAt) };
      }),
      total: Number(data?.totalCount ?? 0),
    };
  }

  /** The origins that have a note, in all vaults of the account, or only `id`. A note that was moved or corrected counts too. */
  async listOrigins(id?: string): Promise<Map<string, string>> {
    const items = await this.#listByPath({ pathPrefix: id ? `${ORIGINS}/${id}` : ORIGINS });
    return new Map(items.map((item) => [text(item?.filePath).slice(ORIGINS.length + 1), requiredId(item?.id)]));
  }

  async listOwn(vaultId: string): Promise<string[]> {
    const items = await this.#listByPath({ pathPrefix: OWN, vaultId, includeDescendants: "false" });
    return items.map((item) => requiredId(item?.id));
  }

  async #listByPath(filter: Record<string, string>): Promise<ReturnType<typeof asRecord>[]> {
    const found: ReturnType<typeof asRecord>[] = [];
    for (let page = 1; ; page += 1) {
      const query = new URLSearchParams({ ...filter, pageNumber: String(page), pageSize: "100" });
      const items = asList(asRecord(await this.#data("GET", `/api/v1/knowledge?${query}`))?.items).map(asRecord);
      found.push(...items);
      if (items.length < 100) return found;
    }
  }

  /** Word search. It sees an item at once, before Knowz has indexed it for search by meaning. */
  async wordSearch(vaultId: string, words: string, limit: number, children = false): Promise<Hit[]> {
    const query = new URLSearchParams({ query: words, vaultId, includeChildren: String(children), limit: String(limit) });
    const data = await this.#data("GET", `/api/v1/knowledge/search?${query}`);
    const list = Array.isArray(data) ? data : asList(asRecord(data)?.items);
    return list.map(toHit);
  }

  /**
   * Search by meaning. The first route is a plain vector search. A sign-in that is limited to some
   * vaults cannot use it, so the client then changes to the question route. A server before 0.50.321
   * does not know `retrievalOnly`, and also writes an answer that nobody reads.
   */
  semanticSearch(vaultId: string, query: string, limit: number, children = false): Promise<SemanticHits> {
    return this.#searches.run(() => this.#searchByMeaning(vaultId, query, limit, children));
  }

  async #searchByMeaning(vaultId: string, query: string, limit: number, children: boolean): Promise<SemanticHits> {
    if (this.#semanticRoute === "search") {
      const reply = await this.#send("POST", "/api/v1/mcp/tools/call", {
        body: { name: "search_knowledge", arguments: { query, vaultId, includeChildVaults: children, limit } },
      });
      if (reply.status !== 401 && reply.status !== 403) return vectorHits(reply);
      const viaQuestion = await this.#questionSearch(vaultId, query, limit, children);
      this.#semanticRoute = "query";
      return viaQuestion;
    }
    return this.#questionSearch(vaultId, query, limit, children);
  }

  async #questionSearch(vaultId: string, query: string, limit: number, children: boolean): Promise<SemanticHits> {
    const data = asRecord(
      await this.#data("POST", "/api/v1/knowledge/query", {
        body: { query, vaultId, includeDescendants: children, maxResults: limit, retrievalOnly: true },
        timeoutMs: 60_000,
      }),
    );
    return { hits: asList(data?.sources).map(toHit), complete: true };
  }

  async #data(method: string, path: string, options: RequestOptions = {}): Promise<unknown> {
    return dataOf(await this.#send(method, path, options));
  }

  #send(method: string, path: string, options: RequestOptions = {}): Promise<Reply> {
    // The user can sign in again while the adapter runs. Use the new key without a restart.
    const renew = async () => {
      const before = this.#signIn;
      this.#signIn = await this.#options.signIn();
      return before?.key !== this.#signIn.key;
    };
    return patientSend(() => this.#attempt(method, path, options), { once: options.once, renew });
  }

  async #attempt(method: string, path: string, { body, timeoutMs = this.#options.timeoutMs }: RequestOptions): Promise<Reply> {
    const signIn = (this.#signIn ??= await this.#options.signIn());
    const headers: Record<string, string> = { "X-Api-Key": signIn.key, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetchWhole(signIn.apiUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, timeoutMs);
    return { status: response.status, json: asRecord(parseJson(await response.text())), retryAfterMs: retryAfterMs(response) };
  }
}

/** Without a choice this says what it always said, so a server of any version understands it. */
function planOf({ index, summary, graph }: Steps): object {
  if (index && !summary && !graph) return { enrichment: false };
  return { processingPlan: { version: 1, summarize: summary, extractEntities: graph, buildLocalRetrieval: index, indexInAzureSearch: index } };
}

export function dataOf(reply: Reply): unknown {
  const { status, json } = reply;
  if (status >= 200 && status < 300 && json && json.success !== false) return json.data;
  switch (status) {
    case 401:
      throw new MemoryError("signin", "Knowz did not accept the sign-in. It is expired or was revoked. To sign in again, run `knowz-openbot account renew` in a terminal.");
    case 403:
      throw new MemoryError("forbidden", "The Knowz sign-in has no access to this vault.");
    case 404:
      throw new MemoryError("not-found", "Knowz has no such vault or memory.");
    case 409:
      throw new MemoryError("busy", "Knowz is still working on this note, or the note is encrypted and cannot be changed here.");
    case 402:
    case 429:
      throw new MemoryError("limit", "Knowz refused the request because a usage limit is reached.");
    default:
      throw new MemoryError("server", `Knowz could not do the request (HTTP ${status}).`);
  }
}

function toHit(entry: unknown): Hit {
  const item = asRecord(entry);
  return { id: requiredId(item?.id), start: text(item?.content) };
}

function vectorHits(reply: Reply): SemanticHits {
  const { status, json } = reply;
  // This route answers in the MCP result shape, not in the usual Knowz envelope.
  if (status < 200 || status >= 300 || !json || json.isError === true) {
    dataOf({ ...reply, status: status < 300 ? 500 : status });
  }
  const payload = asRecord(parseJson(text(asRecord(asList(json?.content)[0])?.text)));
  if (!payload || !Array.isArray(payload.items)) {
    throw new MemoryError("server", "Knowz sent a search answer that the adapter cannot read.");
  }
  return {
    hits: payload.items.map(toHit),
    complete: payload.degraded !== true,
  };
}

function toVault(value: unknown): Vault {
  const vault = asRecord(value);
  return {
    id: requiredId(vault?.id),
    name: text(vault?.name),
    description: text(vault?.description),
    parentId: text(vault?.parentVaultId) || null,
    canRead: vault?.canRead !== false,
    canWrite: vault?.canWrite !== false,
    notes: typeof vault?.knowledgeCount === "number" ? vault.knowledgeCount : 0,
  };
}

function itemPath(id: string): string {
  return `/api/v1/knowledge/${encodeURIComponent(id)}`;
}

export function requiredId(value: unknown): string {
  if (typeof value === "string" && value) return value;
  throw new MemoryError("server", "Knowz sent an answer without an ID.");
}
