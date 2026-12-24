import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Activity } from "./activity.ts";
import { type AdapterConfig, agentForKey } from "./config.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import type { MemoryService } from "./memory.ts";
import type { OpenBotWork } from "./openbot-work.ts";
import { accessOf } from "./scopes.ts";
import { newSettingsLink, SettingsPage } from "./settings.ts";
import { addManagementTools, addMemoryTools, type AgentSession, SERVER_NAME, VERSION } from "./tools.ts";

const MAX_BODY_BYTES = 256 * 1024;
const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"];

export interface AdapterServerOptions {
  readConfig: () => AdapterConfig;
  memory: MemoryService;
  log: (line: string) => void;
  /** Only where this program can restart the OpenBot app. */
  work?: OpenBotWork;
  /** Opens a link in the browser of the user. Only where this program can. */
  openLink?: (link: string) => void;
}

/** An agent in a loop must not fill the screen with windows. */
const SETTINGS_PAUSE_MS = 10_000;

/**
 * Two MCP endpoints and a page on one loopback port:
 * `/mcp` (and `/mcp/<bank>`) has retain and recall, the pair that OpenBot calls for its own memory tools.
 * `/tools` (and `/tools/<OpenBot agent>`) has what OpenBot does not route: choose a vault, correct, forget, list and status.
 * `/settings` is the page where the user edits vaults, rules and agents.
 */
export function createAdapterServer(options: AdapterServerOptions): Server {
  const activity = new Activity();
  const settings = new SettingsPage({ ...options, activity, version: VERSION, work: options.work ?? null });
  const { openLink } = options;
  let opened = 0;
  const showSettings = openLink && (() => {
    if (Date.now() - opened < SETTINGS_PAUSE_MS) throw new MemoryError("invalid", "The settings were opened just now.");
    opened = Date.now();
    openLink(newSettingsLink((server.address() as AddressInfo).port));
  });
  const server = createServer((request, response) => {
    handle(options, { settings, activity, showSettings: showSettings ?? null }, request, response).catch((error: unknown) => {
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

async function handle(
  options: AdapterServerOptions,
  { settings, activity, showSettings }: { settings: SettingsPage } & Pick<AgentSession, "activity" | "showSettings">,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  let config: AdapterConfig;
  try {
    config = options.readConfig();
  } catch (error) {
    return sendError(response, 503, toMemoryError(error).message);
  }
  const path = new URL(request.url ?? "/", "http://localhost").pathname.replace(/\/+$/u, "");
  const { host, origin } = request.headers;
  const forSettings = /^\/settings(?:\/|$)/u.test(path);
  // A web page can send requests to this computer. It cannot choose the Host name, and it always sends its Origin.
  // Only the settings page of this address may do that, and never under a name that came from the settings.
  const allowed = forSettings
    ? isLoopback(host) && (origin === undefined || origin === `http://${host}`)
    : (isLoopback(host) || config.allowedHosts.some((name) => name.toLowerCase() === nameOf(host))) && origin === undefined;
  if (!allowed) return sendError(response, 403, "This address accepts local programs only.");
  if (forSettings) {
    const body = request.method === "GET" ? undefined : await readBody(request);
    return settings.handle(request, response, path, body);
  }
  if (path === "/health") return sendJson(response, 200, { name: SERVER_NAME, version: VERSION });

  const route = /^\/(?:(tools)(?:\/([A-Za-z0-9_-]+))?|mcp(?:\/([^/]+))?)$/u.exec(path);
  if (!route) return sendError(response, 404, "Use /mcp for memory or /tools for the management tools.");
  const key = /^Bearer\s+(\S+)$/iu.exec(request.headers.authorization ?? "")?.[1];
  const agent = key ? agentForKey(config, key) : null;
  if (!agent) {
    return sendError(response, 401, "The Knowz memory key is missing or not valid. The user can repair this with: knowz-openbot connect");
  }
  if (route[2] !== undefined && route[2] !== agent.openbotId) {
    return sendError(response, 403, "This key belongs to a different OpenBot agent. The user can repair this with: knowz-openbot connect");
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
    pathBank: route[3] === undefined ? undefined : decodeBank(route[3]),
    log: options.log,
    activity,
    showSettings,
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

function nameOf(host: string | undefined): string {
  return (host ?? "").toLowerCase().replace(/:\d+$/u, "");
}

function isLoopback(host: string | undefined): boolean {
  return LOOPBACK_NAMES.includes(nameOf(host));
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
