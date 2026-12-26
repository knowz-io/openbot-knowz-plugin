import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A small stand-in for the Knowz API, for failures that a real server does not make on request.
 * It copies the answers that a real Knowz 0.50 server gave. It is not proof that memory works:
 * that proof is in test/live.
 */

interface StoredItem {
  id: string;
  title: string;
  content: string;
  vaultId: string;
  filePath: string | null;
  contentHash?: string;
  /** The day that Knowz shows for the note. */
  primaryDate?: string;
  /** What Knowz does with the note: the steps, or false for a note that only gets chunks and the search index. */
  plan?: { summarize: boolean; extractEntities: boolean; buildLocalRetrieval: boolean; indexInAzureSearch: boolean } | false;
  updatedAt: string;
}

interface StoredVault {
  id: string;
  name: string;
  description: string;
  parentVaultId: string | null;
  canRead: boolean;
  canWrite: boolean;
}

export interface Fault {
  /** Which requests to change, as "METHOD /path-start". */
  match: string;
  times: number;
  act: { status: number; body?: unknown; retryAfter?: string } | "drop-before" | "drop-after" | "hang" | "redirect" | "not-json";
}

export class FakeKnowz {
  readonly items = new Map<string, StoredItem>();
  readonly vaults = new Map<string, StoredVault>();
  /** The notes that Knowz was asked to process again. */
  readonly runs: { id: string; plan: StoredItem["plan"]; body: unknown }[] = [];
  readonly requests: { method: string; path: string; key: string | undefined }[] = [];
  key = "ukz_test";
  readonly account = { tenant: { tenantId: randomUUID(), name: "Test workspace" }, user: { userId: randomUUID(), email: "bot@example.com" } };
  faults: Fault[] = [];
  /** False imitates a Knowz server whose vector index does not answer. */
  vectorSearch = true;
  /** True imitates a sign-in that is limited to some vaults: only some addresses know it, and the others answer as for an ended one. */
  vaultLimitedKey = false;
  /** A second key that reaches only these vaults. */
  limited: { key: string; vaults: string[] } | null = null;
  /** True imitates a server that keeps only the start of a text. */
  cutsText = false;
  /** The sign-in in the browser: the person did nothing yet, refused it, or approved it and got this key. */
  signIn: { answer: "wait" | "denied" | "approved"; key: string } = { answer: "wait", key: "ukz_test" };
  /** Knowz before 0.50.349 does not know the sign-in of this plugin. */
  oldSignIn = false;
  signInScope = "";
  /** Search still returns these although the item is changed or gone, like an index that is behind. */
  readonly staleIndex = new Map<string, string>();
  /** What Knowz found in a note: people that wait for a decision of the user, and what is linked already. */
  readonly names = new Map<string, { waiting?: string[]; people?: string[]; places?: string[] }>();
  /** The questions of the searches by meaning. */
  readonly searched: string[] = [];
  /** Searches that came while two others ran. */
  refused = 0;
  #searches = 0;
  readonly #server: Server;

  constructor() {
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const url = new URL(request.url ?? "/", "http://fake");
        const method = request.method ?? "GET";
        const key = request.headers["x-api-key"] as string | undefined;
        this.requests.push({ method, path: url.pathname, key });
        const send = (status: number, body: unknown, retryAfter?: string) => {
          response.writeHead(status, { "Content-Type": "application/json", ...(retryAfter ? { "Retry-After": retryAfter } : {}) });
          response.end(typeof body === "string" ? body : JSON.stringify(body));
        };
        const run = () => this.#answer(method, url, key, chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null);
        const fault = this.faults.find((entry) => entry.times > 0 && `${method} ${url.pathname}`.startsWith(entry.match));
        if (!fault) {
          const reply = () => {
            const { status, body } = run();
            send(status, body);
          };
          // These take a moment, as in a real server, so calls at the same moment really overlap.
          if (method === "POST" && url.pathname === "/api/v1/knowledge") return setTimeout(reply, 20);
          if (url.pathname !== "/api/v1/mcp/tools/call") return reply();
          // A real server refuses a third search at the same moment for one account.
          if (this.#searches >= 2) this.refused += 1;
          if (this.#searches >= 2) return send(429, { success: false, errors: ["busy"] }, "2");
          this.#searches += 1;
          return setTimeout(() => {
            this.#searches -= 1;
            reply();
          }, 20);
        }
        fault.times -= 1;
        if (fault.act === "drop-before") return request.socket.destroy();
        if (fault.act === "drop-after") {
          run();
          return request.socket.destroy();
        }
        if (fault.act === "hang") return undefined;
        if (fault.act === "redirect") {
          response.writeHead(302, { Location: "http://127.0.0.1:1/steal" });
          return response.end();
        }
        if (fault.act === "not-json") return send(200, "<html>gateway</html>");
        return send(fault.act.status, fault.act.body ?? { success: false, errors: ["secret internal detail"] }, fault.act.retryAfter);
      });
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
    const vault = { id: randomUUID(), name, description: "", parentVaultId: null, canRead: true, canWrite: true, ...more };
    this.vaults.set(vault.id, vault);
    return vault.id;
  }

  textsIn(vaultId: string): string[] {
    return [...this.items.values()].filter((item) => item.vaultId === vaultId).map((item) => item.content);
  }

  #answer(method: string, url: URL, key: string | undefined, body: any): { status: number; body: unknown } {
    const ok = (data: unknown) => ({ status: 200, body: { success: true, data } });
    const fail = (status: number) => ({ status, body: { success: false, errors: ["secret internal detail"] } });
    const path = url.pathname;
    if (path === "/api/v1/auth/validate-key") return [this.key, this.limited?.key].includes(body.apiKey) ? ok({ isValid: true, ...this.account }) : fail(400);
    if (path === "/api/v1/auth/device/code") {
      if (!(this.oldSignIn ? ["cli"] : ["cli", "openbot"]).includes(body.scope) || !body.installationName) return { status: 400, body: { error: "invalid_request" } };
      this.signInScope = body.scope;
      const page = `${this.address()}/link`;
      return { status: 200, body: { device_code: "device", user_code: "ABCD-EFGH", verification_uri: page, verification_uri_complete: `${page}?user_code=ABCD-EFGH`, expires_in: 600, interval: 1 } };
    }
    if (path === "/api/v1/auth/device/token") {
      if (body.device_code !== "device") return { status: 400, body: { error: "expired_token" } };
      if (body.scope !== this.signInScope) return { status: 400, body: { error: "access_denied" } };
      if (this.signIn.answer === "wait") return { status: 400, body: { error: "authorization_pending", interval: 1 } };
      if (this.signIn.answer === "denied") return { status: 400, body: { error: "access_denied" } };
      return { status: 200, body: { credential: this.signIn.key, credentialIssued: true, account: { displayName: "Test workspace" } } };
    }
    const limited = this.limited?.key === key ? this.limited : null;
    if (key !== this.key && !limited) return fail(401);
    if (limited && path === "/api/v1/vaults" && method === "POST") return fail(401);
    if (limited && body?.vaultId && !limited?.vaults.includes(body.vaultId)) return fail(403);
    const id = /^\/api\/v1\/knowledge\/([0-9a-f-]{36})(?:\/(?:regenerate|linked-entities))?$/u.exec(path)?.[1];

    if (path === "/api/v1/vaults" && method === "GET") return ok([...this.vaults.values()].map((vault) => ({ ...vault, knowledgeCount: this.textsIn(vault.id).length })));
    if (path === "/api/v1/vaults" && method === "POST" && this.vaultLimitedKey) return fail(401);
    if (path === "/api/v1/vaults" && method === "POST" && [...this.vaults.values()].some((vault) => vault.name === body.name)) {
      return fail(400);
    }
    if (path === "/api/v1/vaults" && method === "POST") return ok(this.vaults.get(this.addVault(body.name, { description: body.description })));
    if (path.startsWith("/api/v1/vaults/")) {
      const vault = this.vaults.get(path.split("/").at(-1) ?? "");
      return vault ? ok(vault) : fail(404);
    }
    if (path === "/api/v1/knowledge" && method === "POST") {
      if (!this.vaults.has(body.vaultId)) return fail(404);
      const same = [...this.items.values()].find((item) => item.filePath === body.filePath && item.vaultId === body.vaultId);
      // A second save with the same path changes nothing, unless the note was changed since: then the old text comes back.
      const item = same?.contentHash === body.contentHash && same ? same : { ...this.#stored(body), id: same?.id ?? randomUUID() };
      this.items.set(item.id, item);
      return ok({ id: item.id });
    }
    if (path === "/api/v1/knowledge" && method === "GET") {
      const vaultId = url.searchParams.get("vaultId");
      const vaults = vaultId ? this.#reach(vaultId, url.searchParams.get("includeDescendants") === "true") : new Set(this.vaults.keys());
      const path = url.searchParams.get("pathPrefix");
      const below = (item: StoredItem) => path === null || item.filePath === path || item.filePath?.startsWith(`${path}/`);
      const all = [...this.items.values()].filter((item) => vaults.has(item.vaultId) && below(item)).reverse();
      const size = Number(url.searchParams.get("pageSize"));
      const start = (Number(url.searchParams.get("pageNumber")) - 1) * size;
      return ok({ items: all.slice(start, start + size).map(({ content: _, ...rest }) => rest), totalCount: all.length });
    }
    if (path === "/api/v1/knowledge/search") {
      const hits = this.#search(url.searchParams.get("query") ?? "", url.searchParams.get("vaultId") ?? "", url.searchParams.get("includeChildren") === "true");
      return ok(hits.slice(0, Number(url.searchParams.get("limit"))));
    }
    if (path === "/api/v1/knowledge/query") {
      return ok({ answer: "unused", sources: this.#search(body.query, body.vaultId, body.includeDescendants).slice(0, body.maxResults) });
    }
    if (path === "/api/v1/mcp/tools/call") {
      if (this.vaultLimitedKey) return fail(401);
      const { query, vaultId, limit, includeChildVaults } = body.arguments;
      this.searched.push(query);
      const stale = [...this.staleIndex].filter(([, vault]) => vault === vaultId).map(([staleId]) => ({ id: staleId, content: "old" }));
      const indexed = this.#search(query, vaultId, includeChildVaults).filter(({ plan }) => !plan || plan.indexInAzureSearch);
      const items = this.vectorSearch ? [...stale, ...indexed].slice(0, limit) : [];
      const payload = { items, degraded: !this.vectorSearch || items.length === 0 };
      return { status: 200, body: { content: [{ type: "text", text: JSON.stringify(payload) }] } };
    }
    if (id) {
      const item = this.items.get(id);
      if (path.endsWith("/regenerate") && (this.vaultLimitedKey || limited)) return fail(401);
      if (!item) return fail(404);
      if (path.endsWith("/regenerate")) {
        this.runs.push({ id, plan: item.plan, body });
        return ok({ id, aiProcessingStatus: "Pending" });
      }
      if (path.endsWith("/linked-entities")) {
        const { waiting = [], people = [], places = [] } = this.names.get(id) ?? {};
        const linked = (list: string[]) => list.map((name) => ({ entityId: randomUUID(), name, state: "suggested" }));
        return ok({ knowledgeId: id, pendingPersonNames: waiting, people: linked(people), places: linked(places), events: linked(["Dinner"]) });
      }
      if (method === "DELETE") this.items.delete(id);
      if (method === "PUT") {
        for (const field of ["title", "content", "vaultId"] as const) if (body[field]) item[field] = body[field];
        if (body.content) item.contentHash = randomUUID();
        // Only the plan changes. Knowz does nothing with the note before its text changes or somebody asks.
        if (body.processingPlan ?? body.enrichment !== undefined) item.plan = body.processingPlan ?? body.enrichment;
        item.updatedAt = new Date().toISOString();
      }
      return ok(item);
    }
    return fail(404);
  }

  #stored(body: any): Omit<StoredItem, "id"> {
    // The real server also changes long dashes and repeated spaces.
    const content = String(body.content).replace(/\s*[\u2013\u2014]\s*/gu, " - ").replace(/ {3,}/gu, "  ").trim().slice(0, this.cutsText ? 10 : undefined);
    const { title, vaultId, filePath = null, contentHash, primaryDate, processingPlan, enrichment } = body;
    return { title, content, vaultId, filePath, contentHash, primaryDate, plan: processingPlan ?? enrichment, updatedAt: new Date().toISOString() };
  }

  /** The vault, and with `below` also the vaults under it. */
  #reach(vaultId: string, below: boolean): Set<string> {
    const reached = new Set([vaultId]);
    if (below) for (const { id, parentVaultId } of [...this.vaults.values()]) if (reached.has(parentVaultId ?? "")) reached.add(id);
    return reached;
  }

  #search(query: string, vaultId: string, below: boolean): StoredItem[] {
    const vaults = this.#reach(vaultId, below);
    const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const score = (item: StoredItem) =>
      words.filter((word) => item.content.toLowerCase().includes(word)).length + (item.title === query ? 100 : 0);
    return [...this.items.values()]
      .filter((item) => vaults.has(item.vaultId) && score(item) > 0)
      .sort((left, right) => score(right) - score(left));
  }
}
