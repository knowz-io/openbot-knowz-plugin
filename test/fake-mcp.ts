import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { ownAccountsDirectory } from "../src/files.ts";
import type { MemoryStore, OpenOptions } from "../src/store.ts";
import { begin, open } from "../src/store-mcp.ts";

/**
 * A small stand-in for the MCP server of Knowz with its sign-in, for failures that a real one does not make on
 * request. The forms of the answers, with their odd parts, are those of the MCP server of Knowz 0.50
 * and of the API behind it.
 * It is not proof that a real server works with this program: that proof is in test/live.
 */

interface StoredItem {
  id: string;
  title: string;
  content: string;
  summary: string | null;
  vaultId: string;
  createdAt: string;
  updatedAt: string;
}

interface StoredVault {
  id: string;
  name: string;
  description: string;
  parentVaultId: string | null;
}

export interface Fault {
  /** Which requests to change, by the start of "initialize", "tools/call name" or "METHOD /path". */
  match: string;
  times: number;
  act: "drop-before" | "drop-after" | "hang" | { status: number; body?: string; retryAfter?: string } | { result: unknown };
}

type Json = Record<string, any>;

export class FakeMcp {
  readonly items = new Map<string, StoredItem>();
  readonly vaults = new Map<string, StoredVault>();
  /** What came in, in the form that `Fault.match` has. */
  readonly requests: string[] = [];
  readonly person = { sub: randomUUID(), email: "bot@example.com", email_verified: true };
  faults: Fault[] = [];
  /** How long an access token works. */
  lifeSeconds = 30 * 24 * 60 * 60;
  /** The two tokens that work now. A renewal ends both. */
  tokens: { client: string; access: string; refresh: string; until: number } | null = null;
  /** All tokens and codes that this server ever gave, for a search in logs and errors. */
  readonly secrets: string[] = [];
  /** False imitates an index that has not seen the newest notes yet. */
  indexed = true;
  vaultLimit = Number.POSITIVE_INFINITY;
  /** Another server that this one names for the email of the person. */
  userinfoAt: string | null = null;
  /** Arguments of the last call of each tool. */
  readonly last = new Map<string, Json>();
  sessions = new Set<string>();
  #codes = new Map<string, { client: string; redirect: string; challenge: string }>();
  readonly #server: Server;

  constructor() {
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => this.#handle(request, response, Buffer.concat(chunks).toString()));
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    return this.address();
  }

  address(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  addVault(name: string, more: Partial<StoredVault> = {}): string {
    const vault = { id: randomUUID(), name, description: "", parentVaultId: null, ...more };
    this.vaults.set(vault.id, vault);
    return vault.id;
  }

  addItem(vaultId: string, title: string, content = title): string {
    const now = new Date().toISOString();
    const item = { id: randomUUID(), title, content, summary: null, vaultId, createdAt: now, updatedAt: now };
    this.items.set(item.id, item);
    return item.id;
  }

  textsIn(vaultId: string): string[] {
    return [...this.items.values()].filter((item) => item.vaultId === vaultId).map((item) => item.content);
  }

  count(match: string): number {
    return this.requests.filter((request) => request.startsWith(match)).length;
  }

  #handle(request: IncomingMessage, response: ServerResponse, raw: string): void {
    const url = new URL(request.url ?? "/", this.address());
    const message = url.pathname === "/mcp" && request.method === "POST" ? (JSON.parse(raw) as Json) : null;
    const name = message ? [message.method, message.params?.name].filter(Boolean).join(" ") : `${request.method} ${url.pathname}`;
    this.requests.push(name);
    const fault = this.faults.find((entry) => entry.times > 0 && name.startsWith(entry.match));
    if (fault) fault.times -= 1;
    const act = fault?.act;
    if (act === "hang") return;
    if (act === "drop-before") return void request.socket.destroy();
    if (typeof act === "object" && "status" in act) {
      response.writeHead(act.status, { "Content-Type": "application/json", ...(act.retryAfter && { "Retry-After": act.retryAfter }) });
      return void response.end(act.body ?? JSON.stringify({ error: "secret internal detail" }));
    }
    const answer = message ? () => this.#mcp(request, response, message, act) : () => this.#oauth(request, response, url, raw);
    if (act === "drop-after") {
      if (message?.method === "tools/call") this.tool(message.params.name, message.params.arguments);
      return void request.socket.destroy();
    }
    // A save takes a moment, as in a real server, so calls at the same moment really overlap.
    if (message?.params?.name === "create_knowledge") setTimeout(answer, 20);
    else answer();
  }

  // The sign-in

  #oauth(request: IncomingMessage, response: ServerResponse, url: URL, raw: string): void {
    const base = this.address();
    const send = (status: number, body: unknown, headers = {}) => {
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
      response.end(JSON.stringify(body));
    };
    const server = {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      revocation_endpoint: `${base}/oauth/revoke`,
      registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "client_credentials", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
      token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic", "none"],
      scopes_supported: ["openid", "email", "mcp:read", "mcp:write"],
    };
    switch (`${request.method} ${url.pathname}`) {
      case "GET /.well-known/oauth-protected-resource":
      case "GET /.well-known/oauth-protected-resource/mcp":
        return send(200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["mcp:read", "mcp:write"], bearer_methods_supported: ["header"] });
      case "GET /.well-known/oauth-authorization-server":
        return send(200, server);
      case "GET /.well-known/openid-configuration":
        return send(200, { ...server, userinfo_endpoint: `${this.userinfoAt ?? base}/oauth/userinfo`, claims_supported: ["sub", "email", "email_verified"] });
      case "POST /oauth/register": {
        const { client_name, redirect_uris, grant_types, response_types } = JSON.parse(raw) as Json;
        return send(201, { client_id: `mcp-${randomUUID().replaceAll("-", "")}`, client_name, redirect_uris, grant_types, response_types, token_endpoint_auth_method: "none", client_id_issued_at: Math.floor(Date.now() / 1_000), client_secret_expires_at: 0 });
      }
      case "GET /oauth/authorize": {
        const get = (name: string) => url.searchParams.get(name) ?? "";
        const redirect = get("redirect_uri");
        if (get("response_type") !== "code" || !get("client_id") || !redirect.startsWith("http://127.0.0.1:") || get("code_challenge_method") !== "S256") return send(400, { error: "invalid_request" });
        if (get("resource") !== `${base}/mcp`) return send(400, { error: "invalid_target" });
        if (!get("scope").includes("mcp:write")) return send(400, { error: "invalid_scope" });
        const code = this.#secret("mcp_code_");
        this.#codes.set(code, { client: get("client_id"), redirect, challenge: get("code_challenge") });
        // The real server shows a page for the sign-in here, and sends the browser on after that.
        response.writeHead(302, { Location: `${redirect}?${new URLSearchParams({ code, state: get("state"), iss: base })}` });
        return void response.end();
      }
      case "POST /oauth/token": {
        const form = new URLSearchParams(raw);
        const refuse = (error_description: string) => send(400, { error: "invalid_grant", error_description });
        if (form.get("resource") !== `${base}/mcp`) return send(400, { error: "invalid_target" });
        const client = form.get("client_id") ?? "";
        if (form.get("grant_type") === "refresh_token") {
          if (form.get("refresh_token") !== this.tokens?.refresh || client !== this.tokens?.client) return refuse("Invalid or expired refresh token");
          return send(200, this.newTokens(client));
        }
        const code = form.get("code") ?? "";
        const grant = this.#codes.get(code);
        this.#codes.delete(code);
        const proof = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        if (!grant || grant.client !== client || grant.redirect !== form.get("redirect_uri") || grant.challenge !== proof) return refuse("Invalid or expired authorization code");
        return send(200, this.newTokens(client));
      }
      case "GET /oauth/userinfo":
        return this.#accepts(request) ? send(200, this.person) : send(401, { error: "invalid_token", error_description: "The access token is invalid or expired" });
      default:
        return send(404, {});
    }
  }

  /** Gives new tokens, and ends the old ones. */
  newTokens(client: string): Json {
    this.tokens = { client, access: this.#secret("mcp_access_"), refresh: this.#secret("mcp_refresh_"), until: Date.now() + this.lifeSeconds * 1_000 };
    return { access_token: this.tokens.access, token_type: "Bearer", expires_in: this.lifeSeconds, scope: "openid email mcp:read mcp:write", refresh_token: this.tokens.refresh, refresh_token_expires_in: 90 * 24 * 60 * 60 };
  }

  #secret(start: string): string {
    const secret = start + randomBytes(32).toString("base64url");
    this.secrets.push(secret);
    return secret;
  }

  #accepts(request: IncomingMessage): boolean {
    return this.tokens !== null && request.headers.authorization === `Bearer ${this.tokens.access}` && this.tokens.until > Date.now();
  }

  // The tools

  #mcp(request: IncomingMessage, response: ServerResponse, { id, method, params }: Json, act: Fault["act"] | undefined): void {
    if (!this.#accepts(request)) {
      const metadata = `${this.address()}/.well-known/oauth-protected-resource/mcp`;
      response.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": `Bearer resource_metadata="${metadata}"` });
      return void response.end(JSON.stringify({ error: "unauthorized", error_description: "Authentication required" }));
    }
    const given = request.headers["mcp-session-id"];
    if (method !== "initialize" && !this.sessions.has(String(given))) {
      // Knowz would take an unknown session as a new one. The MCP standard has this answer, and a later version could give it.
      response.writeHead(404, { "Content-Type": "application/json" });
      return void response.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32001, message: "Session not found" } }));
    }
    const session = method === "initialize" ? randomUUID() : String(given);
    this.sessions.add(session);
    if (id === undefined) return void response.writeHead(202, { "Mcp-Session-Id": session }).end();
    const result = (): unknown => {
      if (method === "initialize") return { protocolVersion: params.protocolVersion, capabilities: { logging: {}, resources: {}, tools: {} }, serverInfo: { name: "knowz-mcp", version: "2.0.0" } };
      if (typeof act === "object" && "result" in act) return act.result;
      return toolResult(this.tool(params.name, params.arguments ?? {}));
    };
    response.writeHead(200, { "Content-Type": "text/event-stream", "Mcp-Session-Id": session });
    response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result: result() })}\n\n`);
  }

  /** What a tool of the API behind the MCP server answers. */
  tool(tool: string, args: Json): unknown {
    this.last.set(tool, args);
    const item = this.items.get(String(args.id).toLowerCase());
    const vaultGone = args.vaultId !== undefined && !this.vaults.has(args.vaultId);
    switch (tool) {
      case "list_vaults": {
        const vaults = [...this.vaults.values()].sort((left, right) => left.name.localeCompare(right.name));
        return {
          totalCount: vaults.length,
          vaults: vaults.map(({ id, name, description, parentVaultId }) => ({ id, name, description, parentVaultId, vaultType: null, vaultRole: "Unspecified", effectiveRole: "Unspecified", itemCount: this.textsIn(id).length })),
        };
      }
      case "create_vault": {
        if (this.vaults.size >= this.vaultLimit) return { error: "Failed to create vault", message: `Vault limit reached (${this.vaultLimit}). Delete existing vaults or contact your administrator for help.` };
        return { status: "created", displayName: args.name, vaultType: null, message: "Vault created", ...this.vaults.get(this.addVault(args.name, { description: args.description })) };
      }
      case "create_knowledge": {
        if (vaultGone) return { error: "Write access denied to the specified vault", vaultId: args.vaultId };
        const id = this.addItem(args.vaultId, args.title, args.content);
        return { status: "created", id, title: args.title, message: "Knowledge item created successfully", vaultId: args.vaultId, vaultName: this.vaults.get(args.vaultId)?.name, routing: null };
      }
      case "get_knowledge_item": {
        if (!/^[0-9a-f-]{36}$/iu.test(args.id)) return { error: "Invalid knowledge item ID" };
        if (!item) return { error: "Knowledge item not found", id: args.id };
        const { vaultId, ...rest } = item;
        return { ...rest, attachmentContext: null, type: "Note", vault: { id: vaultId, name: this.vaults.get(vaultId)?.name }, topic: null, tags: [], attachments: [], source: null, relatedItems: null };
      }
      case "update_knowledge": {
        if (!item) return { error: "Knowledge item not found", id: args.id };
        if (vaultGone) return { error: "Destination vault not found", vaultId: args.vaultId };
        const fields = (["title", "content", "vaultId"] as const).filter((field) => args[field]);
        for (const field of fields) item[field] = args[field];
        item.updatedAt = new Date().toISOString();
        return { status: "updated", id: item.id, updated: fields, failed: [], item: { id: item.id, title: item.title, vaultId: item.vaultId }, message: "Knowledge item updated and verified." };
      }
      case "list_matching_items": {
        // A vault that is gone also gives an empty list, and no error.
        const all = this.#in(args.vaultId, args.includeChildVaults !== false);
        const items = all.slice((args.page - 1) * args.pageSize, args.page * args.pageSize).map(({ id, title, createdAt }) => ({ id, title, type: "Note", filePath: null, summary: null, createdAt }));
        return { success: true, items, totalCount: all.length, page: args.page, pageSize: args.pageSize, totalPages: Math.ceil(all.length / args.pageSize), durationMs: 3 };
      }
      case "search_by_title_pattern": {
        const found = this.#in().filter(({ title }) => like(args.pattern).test(title));
        const items = found.slice(0, args.limit).map(({ id, title, createdAt }) => ({ id, title, type: "Note", summary: null, createdAt }));
        return { success: true, pattern: args.pattern, matchCount: found.length, returnedCount: items.length, items, durationMs: 3 };
      }
      case "search_knowledge": {
        const words = String(args.query).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
        const score = ({ content }: StoredItem) => words.filter((word) => content.toLowerCase().includes(word)).length;
        const found = this.indexed ? this.#in(args.vaultId, args.includeChildVaults !== false).filter((item) => score(item) > 0) : [];
        const items = found.sort((left, right) => score(right) - score(left)).slice(0, args.limit).map((item) => ({ id: item.id, title: item.title, summary: null, content: cut(item.content), vault: this.vaults.get(item.vaultId)?.name, score: score(item), createdAt: item.createdAt, updatedAt: item.updatedAt }));
        return { query: args.query, totalResults: items.length, returnedCount: items.length, usedVector: true, retrievalProfile: "VectorPrimary", degraded: items.length === 0, items };
      }
      default:
        throw new Error(`The stand-in has no tool "${tool}".`);
    }
  }

  /** The newest first, in one vault, with the vaults below it, or in all. */
  #in(vaultId?: string, below = false): StoredItem[] {
    const reached = new Set(vaultId === undefined ? this.vaults.keys() : [vaultId]);
    if (below) for (const { id, parentVaultId } of [...this.vaults.values()]) if (reached.has(parentVaultId ?? "")) reached.add(id);
    return [...this.items.values()].filter((item) => reached.has(item.vaultId)).reverse();
  }
}

/** The form in which every tool answers, also with a failure. */
export const toolResult = (answer: unknown) => ({ content: [{ type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer, null, 2) }] });

const cut = (content: string) => (content.length > 500 ? `${content.slice(0, 500)}...` : content);

/** The real server escapes signs with brackets, as SQL Server wants it. PostgreSQL takes the brackets as signs of the title. */
function like(pattern: string): RegExp {
  const escaped = pattern.replace(/[[\]%_]/gu, (sign) => `[${sign}]`).replace(/\*+/gu, "%").replaceAll("?", "_");
  const parts = [...escaped].map((sign) => (sign === "%" ? ".*" : sign === "_" ? "." : sign.replace(/[\\^$.*+?()[\]{}|/]/u, "\\$&")));
  return new RegExp(`^${parts.join("")}$`, "su");
}

/** A folder of settings for this test only, with the sign-ins in a file and not in the keychain. */
export function throwawayFolder(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "knowz-openbot-mcp-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  Object.assign(process.env, { KNOWZ_OPENBOT_DIR: directory, KNOWZ_CONFIG_DIR: join(directory, "knowz"), KNOWZ_FORCE_FILE_KEYSTORE: "1" });
  return directory;
}

/** What a person does in the browser. It gives the page that the browser shows at the end. */
export async function approve(page: string, change = (_answer: URL): void => undefined): Promise<{ status: number; text: string }> {
  const { headers } = await fetch(page, { redirect: "manual" });
  const answer = new URL(headers.get("Location")!);
  change(answer);
  const shown = await fetch(answer);
  return { status: shown.status, text: await shown.text() };
}

/** Signs in through the browser, and gives the name of the new account. */
export async function signInTo(server: FakeMcp): Promise<string> {
  const { page, done } = await begin({ url: server.address() });
  await approve(page);
  return done;
}

/** The accounts of `folder`, also after `startAdapter` made another folder for its settings. */
export function openFrom(folder: string, profile: string, options: OpenOptions = {}): MemoryStore {
  const [accounts, here] = [join(folder, "accounts"), ownAccountsDirectory()];
  if (here !== accounts && !existsSync(here)) symlinkSync(accounts, here);
  return open(profile, options);
}
