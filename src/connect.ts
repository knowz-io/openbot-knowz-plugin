import type { OpenBotApp } from "./openbot-app.ts";

/** What this module needs from OpenBot. The tests have a stand-in for it. */
export type OpenBotCalls = Pick<OpenBotApp, "call">;

interface OpenBotAgent {
  id: string;
  name: string;
}

interface MemoryChoice {
  memory: string;
  account: { mcpServerId: string; url?: string } | null;
}

export interface ConnectResult {
  connected: string[];
  /** Agents that keep their choice: memory is off, or it is another service. */
  left: { name: string; memory: string }[];
  failed: { name: string; reason: string }[];
  /** Memories that OpenBot saved before. They stay there and are not moved. */
  olderMemories: number;
}

const TOOLS_SERVER = "knowz-memory";
const LOCAL = "local";

/** Does for every agent what a person does under Memory > Hindsight > Local server, with one key. */
export async function connectEveryAgent(openbot: OpenBotCalls, address: string, key: string): Promise<ConnectResult> {
  const result: ConnectResult = { connected: [], left: [], failed: [], olderMemories: 0 };
  for (const agent of await agents(openbot)) {
    const now = await memoryOf(openbot, agent);
    if (now.memory !== "openbot" && !isOurs(now, address)) {
      result.left.push({ name: agent.name, memory: now.memory });
      continue;
    }
    try {
      const id = `memory-hindsight-${agent.id}`;
      const config = server(id, `Hindsight ${agent.name}`, `${address}/mcp#account-memory-${agent.id}`, key);
      const { error } = await openbot.call("agent.testMcpServer", { config }, LOCAL);
      if (error) throw new Error(error);
      await openbot.call("agent.saveMcpServer", { config }, LOCAL);
      await openbot.call("agent.updateAgentMemorySource", { agentId: agent.id, memory: "hindsight", mcpServerId: id }, LOCAL);
      if (!isOurs(await memoryOf(openbot, agent), address)) throw new Error("OpenBot did not keep the setting.");
      result.connected.push(agent.name);
      result.olderMemories += (await openbot.call("agent.listMemories", agent.id, LOCAL)).length;
    } catch (error) {
      result.failed.push({ name: agent.name, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  if (result.connected.length > 0) {
    const old = await toolsServer(openbot, address);
    await openbot.call("agent.saveMcpServer", { config: server(old?.id ?? "", TOOLS_SERVER, `${address}/tools`, key) }, LOCAL);
  }
  return result;
}

/** Gives every connected agent its OpenBot memory back. */
export async function disconnectEveryAgent(openbot: OpenBotCalls, address: string): Promise<string[]> {
  const changed: string[] = [];
  for (const agent of await agents(openbot)) {
    if (!isOurs(await memoryOf(openbot, agent), address)) continue;
    await openbot.call("agent.updateAgentMemorySource", { agentId: agent.id, memory: "openbot" }, LOCAL);
    changed.push(agent.name);
  }
  const tools = await toolsServer(openbot, address);
  if (tools) await openbot.call("agent.removeMcpServer", { mcpServerId: tools.id }, LOCAL);
  return changed;
}

function agents(openbot: OpenBotCalls): Promise<OpenBotAgent[]> {
  return openbot.call("agent.listAgents", LOCAL);
}

function memoryOf(openbot: OpenBotCalls, agent: OpenBotAgent): Promise<MemoryChoice> {
  return openbot.call("agent.getAgentMemorySource", agent.id, LOCAL);
}

function isOurs(choice: MemoryChoice, address: string): boolean {
  return choice.memory === "hindsight" && choice.account?.url === `${address}/mcp`;
}

async function toolsServer(openbot: OpenBotCalls, address: string): Promise<{ id: string } | undefined> {
  const servers = (await openbot.call("agent.listMcpServers", LOCAL)) as { id: string; name: string; url: string }[];
  return servers.find((entry) => entry.name === TOOLS_SERVER && entry.url === `${address}/tools`);
}

function server(id: string, name: string, url: string, key: string) {
  const unused = { command: "", args: [], env: [], envPassthrough: [], workingDirectory: "" };
  return { id, name, transport: "http", enabled: true, ...unused, url, headers: [{ key: "Authorization", value: `Bearer ${key}` }] };
}
