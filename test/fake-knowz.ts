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
  readonly requests: { method: string; path: string; key: string | undefined }[] = [];
  key = "ukz_test";
  readonly account = { tenant: { tenantId: randomUUID(), name: "Test workspace" }, user: { userId: randomUUID(), email: "bot@example.com" } };
  faults: Fault[] = [];
  /** False imitates a Knowz server whose vector index does not answer. */
  vectorSearch = true;
  /** True imitates a sign-in that is limited to some vaults: the plain search route refuses it. */
  vaultLimitedKey = false;
  /** True imitates a server that keeps only the start of a text. */
  cutsText = false;
  /** Search still returns these although the item is changed or gone, like an index that is behind. */
  readonly staleIndex = new Map<string, string>();
  /** The sign-in of the Knowz command line in the browser. `approve` is what the person does on the page. */
  readonly signIns = new Map<string, { deviceCode: string; opened: boolean; approved: boolean }>();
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

  approve(userCode: string): void {
    this.signIns.get(userCode)!.approved = true;
  }

  textsIn(vaultId: string): string[] {
    return [...this.items.values()].filter((item) => item.vaultId === vaultId).map((item) => item.content);
  }

  #answer(method: string, url: URL, key: string | undefined, body: any): { status: number; body: unknown } {
    const ok = (data: unknown) => ({ status: 200, body: { success: true, data, errors: [], timestamp: new Date().toISOString() } });
    const fail = (status: number) => ({ status, body: { success: false, errors: ["secret internal detail"] } });
    const path = url.pathname;
    if (path === "/api/v1/auth/device/code") {
      const [userCode, deviceCode] = [`TEST-${String(1000 + this.signIns.size)}`, randomUUID()];
      this.signIns.set(userCode, { deviceCode, opened: false, approved: false });
      const page = `${this.address()}/link`;
      const answer = { device_code: deviceCode, user_code: userCode, verification_uri: page, verification_uri_complete: `${page}?user_code=${userCode}`, expires_in: 900, interval: 1 };
      return { status: 200, body: answer };
    }
    if (path === "/link") {
      const signIn = this.signIns.get(url.searchParams.get("user_code") ?? "");
      if (signIn) signIn.opened = true;
      return { status: signIn ? 200 : 404, body: "Approve a device" };
    }
    if (path === "/api/v1/auth/device/token") {
      const signIn = [...this.signIns.values()].find((entry) => entry.deviceCode === body.device_code);
      if (!signIn?.approved) return { status: 400, body: { error: signIn ? "authorization_pending" : "invalid_grant", interval: 1 } };
      return { status: 200, body: { credential: this.key, credentialIssued: true, account: { displayName: this.account.user.email } } };
    }
    if (path === "/api/v1/auth/validate-key") return body.apiKey === this.key ? ok({ isValid: true, ...this.account }) : fail(400);
    if (key !== this.key) return fail(401);
    const id = /^\/api\/v1\/knowledge\/([0-9a-f-]{36})$/u.exec(path)?.[1];

    if (path === "/api/v1/vaults" && method === "GET") return ok([...this.vaults.values()]);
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
      const item = same ?? { ...this.#stored(body), id: randomUUID() };
      this.items.set(item.id, item);
      return ok({ id: item.id });
    }
    if (path === "/api/v1/knowledge" && method === "GET") {
      const vaults = this.#reach(url.searchParams.get("vaultId") ?? "", url.searchParams.get("includeDescendants") === "true");
      const all = [...this.items.values()].filter((item) => vaults.has(item.vaultId)).reverse();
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
      if (this.vaultLimitedKey) return fail(403);
      const { query, vaultId, limit, includeChildVaults } = body.arguments;
      const stale = [...this.staleIndex].filter(([, vault]) => vault === vaultId).map(([staleId]) => ({ id: staleId, content: "old" }));
      const items = this.vectorSearch ? [...stale, ...this.#search(query, vaultId, includeChildVaults)].slice(0, limit) : [];
      const payload = { items, degraded: !this.vectorSearch || items.length === 0 };
      return { status: 200, body: { content: [{ type: "text", text: JSON.stringify(payload) }] } };
    }
    if (id) {
      const item = this.items.get(id);
      if (!item) return fail(404);
      if (method === "DELETE") this.items.delete(id);
      if (method === "PUT") {
        for (const field of ["title", "content", "vaultId"] as const) if (body[field]) item[field] = body[field];
        item.updatedAt = new Date().toISOString();
      }
      return ok(item);
    }
    return fail(404);
  }

  #stored(body: any): Omit<StoredItem, "id"> {
    // The real server also changes long dashes and repeated spaces.
    const content = String(body.content).replace(/\s*[\u2013\u2014]\s*/gu, " - ").replace(/ {3,}/gu, "  ").trim().slice(0, this.cutsText ? 10 : undefined);
    return { title: body.title, content, vaultId: body.vaultId, filePath: body.filePath ?? null, updatedAt: new Date().toISOString() };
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
