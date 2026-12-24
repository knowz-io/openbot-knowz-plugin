import { freeName, slugOf } from "./config.ts";
import type { OpenBotApp } from "./openbot-app.ts";

/** What this module needs from OpenBot. The tests have a stand-in for it. */
export type OpenBotCalls = Pick<OpenBotApp, "call">;

export interface OpenBotAgent {
  id: string;
  name: string;
}

/** A memory in OpenBot's own database. */
export interface OldMemory {
  id: string;
  agentId: string;
  text: string;
  /** The last change in OpenBot. */
  writtenAt: string;
}

interface MemoryChoice {
  memory: string;
  account: { mcpServerId: string; url?: string } | null;
}

export interface Admission {
  key: string;
  /** The name of the main vault. */
  vault: string;
  /** Puts the old key back. */
  undo: () => void;
}

export interface ConnectResult {
  connected: { name: string; vault: string }[];
  /** Agents that keep their choice: memory is off, or it is another service. */
  left: { name: string; memory: string }[];
  failed: { name: string; reason: string }[];
  /** Memories that OpenBot saved before. They stay there and are not moved. */
  olderMemories: number;
  /** The IDs of all agents in OpenBot. */
  agents: string[];
}

const LOCAL = "local";

/**
 * Does for every agent what a person does under Memory > Hindsight > Local server. Each agent gets its own
 * key, because the key decides which vaults a call can use. `admit` makes it.
 */
export async function connectAgents(
  openbot: OpenBotCalls,
  address: string,
  admit: (agent: OpenBotAgent) => Promise<Admission>,
): Promise<ConnectResult> {
  const all = await agents(openbot);
  const result: ConnectResult = { connected: [], left: [], failed: [], olderMemories: 0, agents: all.map((agent) => agent.id) };
  const keys = new Map<OpenBotAgent, string>();
  const keepsOldKey: string[] = [];
  for (const agent of all) {
    const now = await memoryOf(openbot, agent);
    if (now.memory !== "openbot" && !isOurs(now, address)) {
      result.left.push({ name: agent.name, memory: now.memory });
      continue;
    }
    let undo: (() => void) | null = null;
    try {
      const admission = await admit(agent);
      const { key, vault } = admission;
      undo = admission.undo;
      const id = `memory-hindsight-${agent.id}`;
      // The name shows in the lists of OpenBot, where somebody could take an unknown one for unused and remove it.
      const config = server(id, `Knowz memory of ${agent.name}`, `${address}/mcp#account-memory-${agent.id}`, key);
      const { error } = await openbot.call("agent.testMcpServer", { config }, LOCAL);
      if (error) throw new Error(error);
      await openbot.call("agent.saveMcpServer", { config }, LOCAL);
      // From here on, OpenBot has the new key.
      undo = null;
      await openbot.call("agent.updateAgentMemorySource", { agentId: agent.id, memory: "hindsight", mcpServerId: id }, LOCAL);
      if (!isOurs(await memoryOf(openbot, agent), address)) throw new Error("OpenBot did not keep the setting.");
      keys.set(agent, key);
      result.connected.push({ name: agent.name, vault });
      result.olderMemories += (await openbot.call("agent.listMemories", agent.id, LOCAL)).length;
    } catch (error) {
      if (undo) {
        undo();
        keepsOldKey.push(agent.id);
      }
      result.failed.push({ name: agent.name, reason: reasonOf(error) });
    }
  }
  // The other old servers have keys that do not work now.
  if (keys.size > 0) await removeTools(openbot, address, keepsOldKey);
  const names: string[] = [];
  for (const [agent, key] of keys) {
    try {
      const name = freeName(`knowz-${slugOf(agent.name, 24) || "agent"}`, names);
      names.push(name);
      await addTools(openbot, agent, name, `${address}/tools/${agent.id}`, key);
    } catch (error) {
      result.failed.push({ name: agent.name, reason: `It remembers, but it has no tools to correct, forget or choose a vault. ${reasonOf(error)}` });
    }
  }
  return result;
}

/** Gives every connected agent its OpenBot memory back. */
export async function disconnectAgents(openbot: OpenBotCalls, address: string): Promise<string[]> {
  const changed: string[] = [];
  for (const agent of await agents(openbot)) {
    if (!isOurs(await memoryOf(openbot, agent), address)) continue;
    await openbot.call("agent.updateAgentMemorySource", { agentId: agent.id, memory: "openbot" }, LOCAL);
    changed.push(agent.name);
  }
  await removeTools(openbot, address);
  return changed;
}

/** What OpenBot saved itself for the agents that remember in Knowz now. OpenBot keeps it, and does not show it to them. */
export async function oldMemories(openbot: OpenBotCalls, address: string): Promise<OldMemory[]> {
  const found: OldMemory[] = [];
  for (const agent of await agents(openbot)) {
    if (!isOurs(await memoryOf(openbot, agent), address)) continue;
    const list: { id: string; text: string; updatedAt: string }[] = await openbot.call("agent.listMemories", agent.id, LOCAL);
    found.push(...list.map(({ id, text, updatedAt }) => ({ id, agentId: agent.id, text, writtenAt: updatedAt })));
  }
  return found;
}

/** OpenBot opens a new server to every agent, so it stays off until it is limited to the one that owns the key. */
async function addTools(openbot: OpenBotCalls, agent: OpenBotAgent, name: string, url: string, key: string): Promise<void> {
  await openbot.call("agent.saveMcpServer", { config: { ...server("", name, url, key), enabled: false } }, LOCAL);
  const mcpServerId = (await servers(openbot)).find((entry) => entry.url === url)?.id;
  if (!mcpServerId) throw new Error("OpenBot did not keep the server.");
  const { revision } = await openbot.call("agent.getMcpAccess", LOCAL);
  const access = { agents: [agent.id], everyone: "use", roles: {} };
  await openbot.call("agent.setMcpAccess", { revision, mcpServerId, access }, LOCAL);
  await openbot.call("agent.setMcpServerEnabled", { mcpServerId, enabled: true }, LOCAL);
}

async function removeTools(openbot: OpenBotCalls, address: string, except: string[] = []): Promise<void> {
  const kept = except.map((agentId) => `${address}/tools/${agentId}`);
  for (const { id, url = "" } of await servers(openbot)) {
    const ours = url === `${address}/tools` || url.startsWith(`${address}/tools/`);
    if (ours && !kept.includes(url)) await openbot.call("agent.removeMcpServer", { mcpServerId: id }, LOCAL);
  }
}

function agents(openbot: OpenBotCalls): Promise<OpenBotAgent[]> {
  return openbot.call("agent.listAgents", LOCAL);
}

function servers(openbot: OpenBotCalls): Promise<{ id: string; url?: string }[]> {
  return openbot.call("agent.listMcpServers", LOCAL);
}

function memoryOf(openbot: OpenBotCalls, agent: OpenBotAgent): Promise<MemoryChoice> {
  return openbot.call("agent.getAgentMemorySource", agent.id, LOCAL);
}

function isOurs(choice: MemoryChoice, address: string): boolean {
  return choice.memory === "hindsight" && choice.account?.url === `${address}/mcp`;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function server(id: string, name: string, url: string, key: string) {
  const unused = { command: "", args: [], env: [], envPassthrough: [], workingDirectory: "" };
  return { id, name, transport: "http", enabled: true, ...unused, url, headers: [{ key: "Authorization", value: `Bearer ${key}` }] };
}
