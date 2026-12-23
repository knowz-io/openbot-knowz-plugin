import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { type AdapterConfig, agentForKey } from "./config.ts";
import { toMemoryError } from "./errors.ts";
import type { MemoryService } from "./memory.ts";
import { accessOf } from "./scopes.ts";
import { addManagementTools, addMemoryTools, type AgentSession, SERVER_NAME, VERSION } from "./tools.ts";

const MAX_BODY_BYTES = 256 * 1024;
const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"];

export interface AdapterServerOptions {
  readConfig: () => AdapterConfig;
  memory: MemoryService;
  log: (line: string) => void;
}

/**
 * Two MCP endpoints on one loopback port:
 * `/mcp` (and `/mcp/<bank>`) has retain and recall, the pair that OpenBot calls for its own memory tools.
 * `/tools` has what OpenBot does not route: correct, forget, list, share and status.
 */
export function createAdapterServer(options: AdapterServerOptions): Server {
  const server = createServer((request, response) => {
    handle(options, request, response).catch((error: unknown) => {
      options.log(`request failed: ${toMemoryError(error).kind}`);
      if (!response.headersSent) sendError(response, 500, "The Knowz memory adapter had an internal error.");
      else response.destroy();
    });
  });
  server.requestTimeout = 30_000;
  return server;
}

export function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

async function handle(options: AdapterServerOptions, request: IncomingMessage, response: ServerResponse): Promise<void> {
  let config: AdapterConfig;
  try {
    config = options.readConfig();
  } catch (error) {
    return sendError(response, 503, toMemoryError(error).message);
  }
  // A web page can send requests to this computer. It cannot choose the Host name, and it always sends an Origin.
  if (!hostAllowed(request.headers.host, config) || request.headers.origin !== undefined) {
    return sendError(response, 403, "This address accepts local programs only.");
  }
  const path = new URL(request.url ?? "/", "http://localhost").pathname.replace(/\/+$/u, "");
  if (path === "/health") return sendJson(response, 200, { name: SERVER_NAME, version: VERSION });

  const route = /^\/(?:(tools)|mcp(?:\/([^/]+))?)$/u.exec(path);
  if (!route) return sendError(response, 404, "Use /mcp for memory or /tools for the management tools.");
  const key = /^Bearer\s+(\S+)$/iu.exec(request.headers.authorization ?? "")?.[1];
  const agent = key ? agentForKey(config, key) : null;
  if (!agent) {
    return sendError(response, 401, "The Knowz memory key is missing or not valid. Make one with: knowz-openbot agent add");
  }
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return sendError(response, 405, "This server has no event stream. Use POST.");
  }
  const body = await readBody(request);
  if (body === null) return sendError(response, 413, "The request is too large or is not JSON.");

  const session: AgentSession = {
    config,
    access: accessOf(config, agent),
    memory: options.memory,
    pathBank: route[2] === undefined ? undefined : decodeBank(route[2]),
    log: options.log,
  };
  const mcp = new McpServer({ name: SERVER_NAME, title: "Knowz", version: VERSION, websiteUrl: "https://knowz.io" });
  if (route[1]) addManagementTools(mcp, session);
  else addMemoryTools(mcp, session);
  // OpenBot connects again for each call, so the server keeps no session.
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  response.on("close", () => {
    void transport.close();
    void mcp.close();
  });
  await mcp.connect(transport);
  await transport.handleRequest(request, response, body);
}

function hostAllowed(host: string | undefined, config: AdapterConfig): boolean {
  const name = (host ?? "").toLowerCase().replace(/:\d+$/u, "");
  return LOOPBACK_NAMES.includes(name) || config.allowedHosts.some((allowed) => allowed.toLowerCase() === name);
}

function decodeBank(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function sendError(response: ServerResponse, status: number, message: string): void {
  sendJson(response, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null });
}
