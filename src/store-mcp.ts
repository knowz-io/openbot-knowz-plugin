import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type CallToolResult, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { checkedApiUrl, serverOf } from "./credentials.ts";
import { MemoryError } from "./errors.ts";
import {
  type Account,
  asList,
  asRecord,
  dataOf,
  DEFAULT_TIMEOUT_MS,
  type Hit,
  type Item,
  type ItemPage,
  MAX_BUSY_WAIT_MS,
  MAX_BUSY_WAITS,
  type Origin,
  parseJson,
  pause,
  type Reply,
  requiredId,
  type SemanticHits,
  text,
  type Vault,
} from "./knowz-api.ts";
import { beginMcpSignIn, fetchWhole, McpTokens } from "./mcp-oauth.ts";
import type { BeginOptions, MemoryStore, OpenOptions, SignIn } from "./store.ts";

/** Knowz over its MCP server, with a sign-in by OAuth. */
export function open(profile: string, options: OpenOptions): MemoryStore {
  return new KnowzMcp(profile, options);
}

export const begin = ({ url }: BeginOptions): Promise<SignIn> => beginMcpSignIn(url);

/** The most that Knowz gives in one list. */
const LIST_SIZE = 100;
/** Knowz keeps no longer title. */
const MAX_TITLE = 500;

type Title = Pick<Item, "id" | "title">;
interface Session {
  token: string;
  client: Promise<Client>;
}

/** The part of the MCP tools of Knowz that memory needs. The answers are data for this program, and no agent sees their words. */
class KnowzMcp implements MemoryStore {
  readonly route = "mcp";
  readonly lacks = ["forget", "origins"] as const;
  readonly #profile: string;
  readonly #timeoutMs: number;
  readonly #tokens: McpTokens;
  #session: Session | undefined;
  #lastSearch: Promise<unknown> = Promise.resolve();

  constructor(profile: string, { timeoutMs = DEFAULT_TIMEOUT_MS }: OpenOptions) {
    this.#profile = profile;
    this.#timeoutMs = timeoutMs;
    this.#tokens = new McpTokens(profile);
  }

  /** Knowz tells a program with this sign-in the user and the email, and not the workspace. A user is in one workspace only. */
  async account(): Promise<Account> {
    const { issuer, client } = await this.#tokens.origin();
    const about = asRecord(parseJson(await (await fetchWhole(`${issuer.replace(/\/$/u, "")}/.well-known/openid-configuration`, {}, this.#timeoutMs)).text()));
    if (typeof about?.userinfo_endpoint !== "string") throw unreadable();
    const url = checkedApiUrl(about.userinfo_endpoint);
    const reply = await this.#send(async (token) => {
      const response = await fetchWhole(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } }, this.#timeoutMs);
      return { status: response.status, json: asRecord(parseJson(await response.text())), retryAfterMs: retryAfterMs(response) };
    });
    // Knowz took the token, and only does not name a person whose email is not verified. The memories work.
    if (reply.status === 403) return { id: `${this.#address()} ${client}`, workspace: "Knowz", email: "" };
    const user = goodAnswer(reply);
    return { id: `${this.#address()} ${requiredId(user.sub)}`, workspace: "Knowz", email: text(user.email) };
  }

  async listVaults(): Promise<Vault[]> {
    const { vaults } = await this.#data("list_vaults", { includeStats: true });
    if (!Array.isArray(vaults)) throw unreadable();
    return vaults.map(toVault);
  }

  /** No tool gives one vault, so this reads the list. */
  async getVault(id: string): Promise<Vault> {
    const vault = (await this.listVaults()).find((entry) => sameId(entry.id, id));
    if (!vault) throw new MemoryError("not-found", "Knowz has no such vault or memory.");
    return vault;
  }

  async createVault(name: string, description: string): Promise<Vault> {
    return toVault(goodAnswer(await this.#call("create_vault", { name, description }, true)));
  }

  /** The tool takes no path and no mark of its own, so a repeated call would make a second note. */
  async createItem(vaultId: string, title: string, content: string, origin?: Origin): Promise<string> {
    if (origin) throw new MemoryError("unsupported", `Knowz keeps no mark over MCP that says where a note came from. ${UNCHANGED}`);
    try {
      const reply = await this.#call("create_knowledge", { title, content, vaultId, knowledgeType: "Note", enrichment: false }, true);
      return requiredId(goodAnswer(reply).id);
    } catch (error) {
      const unclear = error instanceof MemoryError && ["network", "timeout", "server"].includes(error.kind);
      throw unclear ? new MemoryError("unconfirmed", "Knowz did not say if it saved the memory.", { cause: error }) : error;
    }
  }

  async getItem(id: string): Promise<Item | null> {
    const reply = await this.#call("get_knowledge_item", { id });
    if (reply.status === 404) return null;
    const item = goodAnswer(reply);
    return {
      id: requiredId(item.id),
      title: text(item.title),
      content: text(item.content),
      vaultId: text(asRecord(item.vault)?.id),
      updatedAt: text(item.updatedAt),
    };
  }

  /** An answer of "partial" or "failed" only means that Knowz kept something else than it was sent. The caller reads the note back. */
  async updateItem(id: string, { title, content, vaultId }: { title?: string; content?: string; vaultId?: string }): Promise<void> {
    // The tool switches the processing of a note on or off with each new text. A note that has a summary keeps it up to date.
    const enrichment = content !== undefined && text(goodAnswer(await this.#call("get_knowledge_item", { id })).summary) !== "";
    await this.#data("update_knowledge", { id, title, content, vaultId, enrichment });
  }

  async deleteItem(_id: string): Promise<void> {
    throw new MemoryError("unsupported", `Knowz has no way to delete a note over MCP. ${UNCHANGED} The user can delete it in the Knowz app.`);
  }

  async listOrigins(_id?: string): Promise<Map<string, string>> {
    throw new MemoryError("unsupported", `Knowz keeps no mark over MCP that says where a note came from. ${UNCHANGED}`);
  }

  /** The list has the day of the first save only, and it is in the order of that day. */
  async listItems(vaultId: string, page: number, pageSize: number, children = false): Promise<ItemPage> {
    const data = await this.#data("list_matching_items", { vaultId, includeChildVaults: children, page, pageSize });
    if (!Array.isArray(data.items)) throw unreadable();
    const total = Number(data.totalCount ?? 0);
    // Knowz also gives an empty list for a vault that is gone, and an agent must not take that for "nothing is saved".
    if (total === 0) await this.getVault(vaultId);
    return { items: data.items.map(asRecord).map((item) => ({ id: requiredId(item?.id), title: text(item?.title), updatedAt: text(item?.createdAt) })), total };
  }

  /**
   * Compares the titles of the newest notes, which are there at once. A short memory is its own title. The search
   * by meaning also finds words inside the text, but only a moment after the save.
   */
  async wordSearch(vaultId: string, words: string, limit: number, children = false): Promise<Hit[]> {
    const { items, total } = await this.listItems(vaultId, 1, LIST_SIZE, children);
    const wanted = wordsOf(words);
    const same = (title: string) => title === words || (wanted.length > 0 && wordsOf(title).join(" ") === wanted.join(" "));
    const known = new Set(items.map(({ id }) => id));
    const older = total > items.length && words.length <= MAX_TITLE ? await this.#olderNotes(vaultId, words, (item) => same(item.title) && !known.has(item.id), limit, children) : [];
    const telling = new Set(wanted.filter((word) => word.length > 2));
    const share = (title: string) => new Set(wordsOf(title).filter((word) => telling.has(word))).size / Math.max(1, telling.size);
    const alike = items.map((item) => ({ item, share: share(item.title) })).filter((entry) => entry.share >= 0.5 && !same(entry.item.title));
    const near = alike.sort((left, right) => right.share - left.share).map(({ item }) => item);
    // A title that was cut ends with a mark that the text does not have.
    return [...items.filter(({ title }) => same(title)), ...older, ...near].slice(0, limit).map(({ id, title }) => ({ id, start: title.replace(/…$/u, "") }));
  }

  /** The notes with the same title that are not among the newest. The search by title goes over all vaults, so each find is read. */
  async #olderNotes(vaultId: string, words: string, fits: (item: Title) => boolean, limit: number, children: boolean): Promise<Title[]> {
    // The server gives some signs another meaning, and it can have changed others when it saved the title.
    const pattern = words.replace(/[^\p{L}\p{N} ]+/gu, "*");
    const data = await this.#data("search_by_title_pattern", { pattern, limit: LIST_SIZE });
    const found = asList(data.items).map(asRecord).map((item) => ({ id: requiredId(item?.id), title: text(item?.title) })).filter(fits);
    if (found.length === 0) return [];
    const vaults = children ? below(vaultId, await this.listVaults()) : [vaultId];
    const items = await Promise.all(found.slice(0, limit).map(({ id }) => this.getItem(id)));
    return items.filter((item) => item !== null).filter((item) => vaults.some((id) => sameId(id, item.vaultId)));
  }

  semanticSearch(vaultId: string, query: string, limit: number, children = false): Promise<SemanticHits> {
    // Knowz runs two searches at a time for one account. One at a time leaves room for other programs.
    const next = this.#lastSearch.then(async () => {
      const data = await this.#data("search_knowledge", { query, vaultId, includeChildVaults: children, limit });
      if (!Array.isArray(data.items)) throw unreadable();
      const hits = data.items.map(asRecord).map((item) => ({ id: requiredId(item?.id), start: text(item?.content) }));
      return { hits, complete: data.degraded !== true };
    });
    this.#lastSearch = next.catch(() => undefined);
    return next;
  }

  #address(): string {
    return checkedApiUrl(String(serverOf(this.#profile)));
  }

  async #data(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return goodAnswer(await this.#call(tool, args));
  }

  #call(tool: string, args: Record<string, unknown>, once = false): Promise<Reply> {
    return this.#send((token) => this.#attempt(token, tool, args), once);
  }

  /** Makes one more attempt after a lost connection, a timeout or a gateway error, waits when Knowz is busy, and renews the sign-in once. */
  async #send(attempt: (token: string) => Promise<Reply>, once = false): Promise<Reply> {
    let token = await this.#tokens.current();
    let reply = await attempt(token).catch((error: unknown) => {
      const passing = error instanceof MemoryError && (error.kind === "network" || error.kind === "timeout");
      if (!passing || once) throw error;
      return null;
    });
    if (reply === null || (!once && [502, 503, 504].includes(reply.status))) {
      await pause(300);
      reply = await attempt(token);
    }
    // Knowz did nothing with a request that it refused, so a repeat is safe, also for a save.
    if (reply.status === 401) {
      token = await this.#tokens.renew(token);
      reply = await attempt(token);
    }
    for (let wait = 0; wait < MAX_BUSY_WAITS && reply.status === 429 && reply.retryAfterMs <= MAX_BUSY_WAIT_MS; wait += 1) {
      await pause(reply.retryAfterMs);
      reply = await attempt(token);
    }
    return reply;
  }

  async #attempt(token: string, tool: string, args: Record<string, unknown>, again = true): Promise<Reply> {
    const session = this.#sessionFor(token);
    try {
      const client = await session.client;
      // The request itself ends earlier. This limit is for an answer that belongs to no request.
      const result = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: this.#timeoutMs + 1_000 });
      return toReply(result as CallToolResult);
    } catch (error) {
      if (error instanceof MemoryError) throw error;
      if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) throw new MemoryError("timeout", "Knowz did not answer in time.");
      if (!(error instanceof Refused)) throw unreadable();
      if (error.reply.status !== 404) return error.reply;
      // The server forgot the session, for example after a restart, and did nothing with the request.
      if (this.#session === session) this.#session = undefined;
      return again ? this.#attempt(token, tool, args, false) : { ...error.reply, status: NO_TOOL };
    }
  }

  /** One session for all calls. A new token gets a new one, because the person can have signed in as somebody else. */
  #sessionFor(token: string): Session {
    if (this.#session?.token === token) return this.#session;
    const session = { token, client: this.#connect(token) };
    this.#session = session;
    session.client.catch(() => {
      if (this.#session === session) this.#session = undefined;
    });
    return session;
  }

  async #connect(token: string): Promise<Client> {
    const client = new Client({ name: "knowz-openbot", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL(`${this.#address()}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: async (url, init) => {
        // The client asks for a stream of messages from the server. Knowz has none, and nothing here would read them.
        if (init?.method !== "POST") return new Response(null, { status: 405 });
        const response = await fetchWhole(url, init, this.#timeoutMs);
        if (!response.ok) throw new Refused({ status: response.status, json: null, retryAfterMs: retryAfterMs(response) });
        return response;
      },
    });
    await client.connect(transport, { timeout: this.#timeoutMs + 1_000 });
    return client;
  }
}

/** The server refused the request before any tool ran. */
class Refused extends Error {
  readonly reply: Reply;
  constructor(reply: Reply) {
    super(`HTTP ${reply.status}`);
    this.reply = reply;
  }
}

const UNCHANGED = "Nothing was changed.";
/** In place of a 404 for the address or the tool, because a 404 here means that a note is gone. */
const NO_TOOL = 501;
const unreadable = () => new MemoryError("server", "Knowz sent an answer that the adapter cannot read.");
const retryAfterMs = (response: Response) => Number(response.headers.get("Retry-After") ?? Number.NaN) * 1_000;
const sameId = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const wordsOf = (line: string): string[] => line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * A tool of Knowz also reports most failures as a normal result: with the HTTP status of the server behind it,
 * or only with a sentence. Here each one gets the status that the direct way has for it.
 */
function toReply({ content, isError }: CallToolResult): Reply {
  const [part] = content;
  const json = asRecord(parseJson(part?.type === "text" ? part.text : ""));
  if (json && !isError && json.success !== false && !json.error) return { status: 200, json, retryAfterMs: Number.NaN };
  const given = Number(json?.statusCode ?? json?.status);
  const status = given === 404 ? NO_TOOL : given >= 400 ? given : statusOf(`${text(json?.error)}. ${text(json?.message)}`);
  return { status, json: null, retryAfterMs: Number(json?.retryAfterSeconds ?? Number.NaN) * 1_000 };
}

function statusOf(sentence: string): number {
  if (/\blimit reached|quota/iu.test(sentence)) return 402;
  if (/access denied|permission|sandbox/iu.test(sentence)) return 403;
  if (/not found|not accessible|^invalid .*id\b/iu.test(sentence)) return 404;
  // Knowz says so for a note that it still works on, just after the save, and for an encrypted one.
  if (/encrypted|consolidated|^failed to update/iu.test(sentence)) return 409;
  return 500;
}

function goodAnswer(reply: Reply): Record<string, unknown> {
  if (reply.status === 200 && reply.json) return reply.json;
  if (reply.status >= 400) dataOf(reply);
  throw unreadable();
}

/** Knowz does not say over MCP if the user can write to a vault. A save to one that is only for reading is refused. */
function toVault(value: unknown): Vault {
  const vault = asRecord(value);
  return {
    id: requiredId(vault?.id),
    name: text(vault?.name),
    description: text(vault?.description),
    parentId: text(vault?.parentVaultId) || null,
    canRead: true,
    canWrite: true,
    notes: typeof vault?.itemCount === "number" ? vault.itemCount : 0,
  };
}

/** The vault, and all vaults under it. */
function below(vaultId: string, vaults: Vault[]): string[] {
  const under = vaults.filter(({ parentId }) => parentId !== null && sameId(parentId, vaultId));
  return [vaultId, ...under.flatMap(({ id }) => below(id, vaults))];
}
