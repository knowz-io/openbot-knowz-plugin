import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type AdapterConfig, configReader, newAgent, newConfig, saveConfig } from "../src/config.ts";
import type { KnowzSignIn } from "../src/credentials.ts";
import { KnowzApi } from "../src/knowz-api.ts";
import { MemoryService } from "../src/memory.ts";
import { createAdapterServer, listen } from "../src/server.ts";

export interface TestAdapter {
  address: string;
  config: AdapterConfig;
  keys: { alpha: string; beta: string };
  log: string[];
  save(): void;
  call(key: string, path: string, tool: string, args: Record<string, unknown>): Promise<ToolAnswer>;
}

export interface ToolAnswer {
  isError: boolean;
  text: string;
  json: any;
}

export interface TestVaults {
  alpha: string;
  beta: string;
  team: string;
}

/** Runs the real adapter on a free port: alpha can write to the shared memory "team", beta can read it. */
export async function startAdapter(
  t: TestContext,
  options: { vaults: TestVaults; signIn: () => KnowzSignIn; timeoutMs?: number },
): Promise<TestAdapter> {
  const directory = mkdtempSync(join(tmpdir(), "knowz-openbot-test-"));
  process.env.KNOWZ_OPENBOT_DIR = directory;
  const alpha = newAgent("alpha", options.vaults.alpha);
  const beta = newAgent("beta", options.vaults.beta);
  const config = newConfig("test");
  config.agents.push(alpha.agent, beta.agent);
  config.shared.push({
    name: "team",
    vaultId: options.vaults.team,
    grants: [
      { agentId: alpha.agent.id, write: true },
      { agentId: beta.agent.id, write: false },
    ],
  });
  saveConfig(config);
  const log: string[] = [];
  const memory = new MemoryService(new KnowzApi({ signIn: options.signIn, timeoutMs: options.timeoutMs }));
  const server = createAdapterServer({ readConfig: configReader(), memory, log: (line) => log.push(line) });
  const address = `http://127.0.0.1:${await listen(server, 0)}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    address,
    config,
    keys: { alpha: alpha.key, beta: beta.key },
    log,
    save: () => saveConfig(config),
    call: (key, path, tool, args) => callTool(address + path, key, tool, args),
  };
}

/** Connects again for every call, as OpenBot does. */
export async function callTool(url: string, key: string, tool: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const client = new Client({ name: "openbot", version: "1" });
  const headers = { Authorization: `Bearer ${key}` };
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  try {
    const result = await client.callTool({ name: tool, arguments: args });
    const text = (result.content as { text: string }[]).map((part) => part.text).join("\n");
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // A failure is plain text.
    }
    return { isError: result.isError === true, text, json };
  } finally {
    await client.close();
  }
}

export const texts = (answer: ToolAnswer): string[] => answer.json.memories.map((memory: { text: string }) => memory.text);
