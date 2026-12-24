import { randomUUID } from "node:crypto";
import type { KnowzSignIn } from "./credentials.ts";
import { MemoryError } from "./errors.ts";
import type { MemoryStore } from "./store.ts";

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
  /** Two sign-ins with the same value reach the same vaults. */
  id: string;
  workspace: string;
  email: string;
}

export interface Item {
  id: string;
  title: string;
  content: string;
  vaultId: string;
  updatedAt: string;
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

export const DEFAULT_TIMEOUT_MS = 20_000;
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** The folder of the notes that were memories of OpenBot. The rest of the path is the ID that OpenBot gave. */
const ORIGINS = "openbot-memory/from-openbot";
/** An agent waits for the answer, so a longer wait is reported as a limit. */
export const MAX_BUSY_WAIT_MS = 3_000;
export const MAX_BUSY_WAITS = 3;

interface RequestOptions {
  body?: unknown;
  timeoutMs?: number;
  /** For a call that would make a second object when it runs twice. */
  once?: boolean;
}

export interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  /** NaN when Knowz did not say how long to wait. */
  retryAfterMs: number;
}

/** The part of the Knowz REST API that memory needs. It follows no redirect, so the key goes to one host only. */
export class KnowzApi implements MemoryStore {
  readonly route = "api";
  readonly lacks = [];
  readonly #options: KnowzApiOptions;
  #signIn: KnowzSignIn | null = null;
  #semanticRoute: "search" | "query" = "search";
  #lastSearch: Promise<unknown> = Promise.resolve();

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
    const id = `${signIn.apiUrl} ${requiredId(tenant?.tenantId)} ${text(user?.userId)}`;
    return { id, workspace: text(tenant?.name), email: text(user?.email) || text(tenant?.email) };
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
  async createItem(vaultId: string, title: string, content: string, origin?: Origin): Promise<string> {
    const operation = origin?.id ?? randomUUID();
    const body = {
      title,
      content,
      vaultId,
      type: "Note",
      enrichment: false,
      filePath: origin ? `${ORIGINS}/${operation}` : `openbot-memory/${operation}`,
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
    };
  }

  async updateItem(
    id: string,
    change: { title?: string; content?: string; vaultId?: string; changeReason: string },
  ): Promise<void> {
    // Without a word about enrichment, a note keeps the processing that it had, such as its summary.
    dataOf(await this.#send("PUT", itemPath(id), { body: change }));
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
    const found = new Map<string, string>();
    for (let page = 1; ; page += 1) {
      const query = new URLSearchParams({ pathPrefix: id ? `${ORIGINS}/${id}` : ORIGINS, pageNumber: String(page), pageSize: "100" });
      const items = asList(asRecord(await this.#data("GET", `/api/v1/knowledge?${query}`))?.items).map(asRecord);
      for (const item of items) found.set(text(item?.filePath).slice(ORIGINS.length + 1), requiredId(item?.id));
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
    // Knowz runs two searches at a time for one account. One at a time leaves room for other programs.
    const next = this.#lastSearch.then(() => this.#searchByMeaning(vaultId, query, limit, children));
    this.#lastSearch = next.catch(() => undefined);
    return next;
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

  /** Makes one more attempt after a lost connection, a timeout or a gateway error, and waits when Knowz is busy. */
  async #send(method: string, path: string, options: RequestOptions = {}): Promise<Reply> {
    let reply = await this.#attempt(method, path, options).catch((error: unknown) => {
      const passing = error instanceof MemoryError && (error.kind === "network" || error.kind === "timeout");
      if (!passing || options.once) throw error;
      return null;
    });
    if (reply === null || (!options.once && [502, 503, 504].includes(reply.status))) {
      await pause(300);
      reply = await this.#attempt(method, path, options);
    }
    // Knowz did nothing with a request that it refused as too many, so a repeat is safe.
    for (let wait = 0; wait < MAX_BUSY_WAITS && reply.status === 429 && reply.retryAfterMs <= MAX_BUSY_WAIT_MS; wait += 1) {
      await pause(reply.retryAfterMs);
      reply = await this.#attempt(method, path, options);
    }
    if (reply.status !== 401) return reply;
    // The user can sign in again while the adapter runs. Use the new key without a restart.
    const before = this.#signIn;
    const now = (this.#signIn = await this.#options.signIn());
    return before?.key === now.key ? reply : this.#attempt(method, path, options);
  }

  async #attempt(method: string, path: string, options: RequestOptions): Promise<Reply> {
    const signIn = (this.#signIn ??= await this.#options.signIn());
    const timeoutMs = options.timeoutMs ?? this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const headers: Record<string, string> = { "X-Api-Key": signIn.key, Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    try {
      const response = await fetch(signIn.apiUrl + path, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const raw = await response.text();
      if (raw.length > MAX_RESPONSE_BYTES) throw new MemoryError("server", "Knowz sent an answer that is too large.");
      const retryAfterMs = Number(response.headers.get("Retry-After") ?? Number.NaN) * 1_000;
      return { status: response.status, json: asRecord(parseJson(raw)), retryAfterMs };
    } catch (error) {
      if (error instanceof MemoryError) throw error;
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new MemoryError("timeout", "Knowz did not answer in time.", { cause: error });
      }
      throw new MemoryError("network", "Knowz cannot be reached.", { cause: error });
    }
  }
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

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
