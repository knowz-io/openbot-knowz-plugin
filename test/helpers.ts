import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type AdapterConfig, configReader, newAgent, newConfig, saveConfig, USUAL, type VaultConfig } from "../src/config.ts";
import type { KnowzSignIn } from "../src/credentials.ts";
import { KnowzApi } from "../src/knowz-api.ts";
import { MemoryService } from "../src/memory.ts";
import { type OpenBotControl, OpenBotWork } from "../src/openbot-work.ts";
import { createAdapterServer, listen } from "../src/server.ts";
import type { MemoryStore } from "../src/store.ts";
import { Sync } from "../src/sync.ts";

export interface TestAdapter {
  address: string;
  config: AdapterConfig;
  memory: MemoryService;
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

/** Runs the real adapter on a free port. Each agent has its own main vault. Alpha can write to "team", beta can read it. */
export async function startAdapter(
  t: TestContext,
  options: {
    vaults: TestVaults;
    /** The key of each account at Knowz. A test of another route gives `open` in place of it. */
    signIn?: (profile: string) => KnowzSignIn | Promise<KnowzSignIn>;
    open?: (profile: string) => MemoryStore;
    timeoutMs?: number;
    openbot?: OpenBotControl;
    openLink?: (link: string) => void;
  },
): Promise<TestAdapter> {
  const directory = mkdtempSync(join(tmpdir(), "knowz-openbot-test-"));
  process.env.KNOWZ_OPENBOT_DIR = directory;
  const config = newConfig("test");
  const { alpha: alphaVault, beta: betaVault, team } = options.vaults;
  config.vaults.push(
    testVault("alpha-home", alphaVault),
    testVault("beta-home", betaVault),
    testVault("team", team, { save: "What the whole team must know", search: "Office, wifi and release questions" }),
  );
  const alpha = newAgent("alpha", "alpha-home");
  const beta = newAgent("beta", "beta-home");
  alpha.agent.also.push({ vault: "team", write: true });
  beta.agent.also.push({ vault: "team", write: false });
  config.agents.push(alpha.agent, beta.agent);
  saveConfig(config);
  const log: string[] = [];
  const open = options.open ?? ((profile) => new KnowzApi({ signIn: () => options.signIn!(profile), timeoutMs: options.timeoutMs }));
  const memory = new MemoryService(open);
  const { openLink } = options;
  const work = options.openbot && new OpenBotWork(options.openbot, memory, new Sync(memory, { restMs: 0, limitWaitMs: 5 }));
  const server = createAdapterServer({ readConfig: configReader(), memory, log: (line) => log.push(line), ...(work && { work }), ...(openLink && { openLink }) });
  const address = `http://127.0.0.1:${await listen(server, 0)}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    address,
    config,
    memory,
    keys: { alpha: alpha.key, beta: beta.key },
    log,
    save: () => saveConfig(config),
    call: (key, path, tool, args) => callTool(address + path, key, tool, args),
  };
}

export function testVault(name: string, vaultId: string, more: Partial<VaultConfig> = {}): VaultConfig {
  return { name, profile: "test", vaultId, children: false, protected: false, processing: { ...USUAL }, save: "", search: "", ...more };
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
