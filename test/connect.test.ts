import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { loadConfig, newAgent, saveConfig } from "../src/config.ts";
import { type Admission, connectAgents, disconnectAgents, type OpenBotAgent } from "../src/connect.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { callTool, startAdapter, testVault, texts } from "./helpers.ts";

/** Keeps what OpenBot 0.94.0 keeps, and tests a server with a real MCP connection, as OpenBot does. */
class FakeOpenBot {
  readonly agents = [
    { id: "agent-1", name: "Ada" },
    { id: "agent-2", name: "Bo" },
    { id: "agent-3", name: "Cy" },
  ];
  readonly memory = new Map<string, { memory: string; mcpServerId?: string }>();
  readonly servers = new Map<string, any>();
  readonly access = new Map<string, any>();
  #revision = 0;

  async call(method: string, ...args: any[]): Promise<any> {
    const [input] = args;
    assert.equal(args.at(-1), "local", method);
    switch (method) {
      case "agent.listAgents":
        return this.agents;
      case "agent.listMemories":
        return input === "agent-1" ? [{}, {}] : [];
      case "agent.listMcpServers":
        return [...this.servers.values()];
      case "agent.getAgentMemorySource": {
        const choice = this.memory.get(input) ?? { memory: "openbot" };
        const server = this.servers.get(choice.mcpServerId ?? "");
        return { memory: choice.memory, account: server ? { mcpServerId: server.id, url: server.url.split("#")[0] } : null };
      }
      case "agent.testMcpServer":
        return callTool(input.config.url.split("#")[0], this.keyOf(input.config), "recall", { query: "x" }).then(
          () => ({ error: null }),
          (error: Error) => ({ error: error.message }),
        );
      case "agent.saveMcpServer": {
        const id = input.config.id || `server-${crypto.randomUUID()}`;
        this.servers.set(id, { ...input.config, id });
        return [...this.servers.values()];
      }
      case "agent.removeMcpServer":
        return this.servers.delete(input.mcpServerId);
      case "agent.getMcpAccess":
        return { revision: this.#revision };
      case "agent.setMcpAccess":
        assert.equal(input.revision, this.#revision);
        assert.equal(this.servers.get(input.mcpServerId).enabled, false, "a server is limited before it is on");
        this.#revision += 1;
        return this.access.set(input.mcpServerId, input.access);
      case "agent.setMcpServerEnabled":
        return Object.assign(this.servers.get(input.mcpServerId), { enabled: input.enabled });
      case "agent.updateAgentMemorySource": {
        const before = this.memory.get(input.agentId)?.mcpServerId;
        if (input.memory === "hindsight") assert.equal(input.mcpServerId, `memory-hindsight-${input.agentId}`);
        else if (before) this.servers.delete(before);
        this.memory.set(input.agentId, input);
        return;
      }
      default:
        throw new Error(`OpenBot has no ${method}`);
    }
  }

  keyOf(server: any): string {
    return server.headers[0].value.replace("Bearer ", "");
  }

  /** What an agent does when it calls `remember` or `search_memories`. */
  use(agentId: string, tool: string, args: Record<string, unknown>) {
    const server = this.servers.get(this.memory.get(agentId)!.mcpServerId!);
    return callTool(server.url.split("#")[0], this.keyOf(server), tool, { ...args, bank_id: `memory-${agentId}` });
  }
}

async function setUp(t: TestContext) {
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  t.after(() => knowz.stop());
  const vaults = { alpha: knowz.addVault("a"), beta: knowz.addVault("b"), team: knowz.addVault("t") };
  const adapter = await startAdapter(t, { vaults, signIn: () => ({ apiUrl, key: knowz.key }) });
  const ids = { shared: knowz.addVault("OpenBot memory"), secret: knowz.addVault("Secret") };
  adapter.config.agents = [];
  adapter.config.vaults = [testVault("shared", ids.shared), testVault("secret", ids.secret)];
  adapter.save();
  /** Cy has a vault of its own, and the others share one. */
  const admit = async ({ id, name }: OpenBotAgent): Promise<Admission> => {
    const before = loadConfig();
    const { agent, key } = newAgent(name, name === "Cy" ? "secret" : "shared", id);
    saveConfig({ ...before, agents: [...before.agents.filter((entry) => entry.openbotId !== id), agent] });
    return { key, vault: agent.main, undo: () => saveConfig(before) };
  };
  return { knowz, adapter, ids, admit, openbot: new FakeOpenBot() };
}

const names = (result: { connected: { name: string }[] }) => result.connected.map((agent) => agent.name);

test("every agent gets its own key, and remembers in its own vaults", async (t) => {
  const { knowz, adapter, ids, admit, openbot } = await setUp(t);
  const result = await connectAgents(openbot, adapter.address, admit);
  assert.deepEqual(result.connected, [{ name: "Ada", vault: "shared" }, { name: "Bo", vault: "shared" }, { name: "Cy", vault: "secret" }]);
  assert.deepEqual([result.left, result.failed, result.olderMemories], [[], [], 2]);
  const keys = [...openbot.servers.values()].map((server) => openbot.keyOf(server));
  assert.equal(new Set(keys).size, 3);

  await openbot.use("agent-1", "retain", { content: "The office door code changes in May." });
  assert.deepEqual(texts(await openbot.use("agent-2", "recall", { query: "office door" })), ["The office door code changes in May."]);
  assert.deepEqual((await openbot.use("agent-3", "recall", { query: "office door" })).json.memories, []);
  await openbot.use("agent-3", "retain", { content: "The surprise party is on Sunday." });
  assert.deepEqual(knowz.textsIn(ids.secret), ["The surprise party is on Sunday."]);
  assert.deepEqual((await openbot.use("agent-1", "recall", { query: "surprise party" })).json.memories.map((memory: { text: string }) => memory.text), []);
});

test("the tools of an agent are open to that agent only", async (t) => {
  const { adapter, admit, openbot } = await setUp(t);
  await connectAgents(openbot, adapter.address, admit);
  for (const { id, name } of openbot.agents) {
    const server = [...openbot.servers.values()].find((entry) => entry.url === `${adapter.address}/tools/${id}`);
    assert.equal(server.name, `knowz-${name.toLowerCase()}`);
    assert.equal(server.enabled, true);
    assert.deepEqual(openbot.access.get(server.id), { agents: [id], everyone: "use", roles: {} });
    assert.equal((await callTool(server.url, openbot.keyOf(server), "knowz_memory_status", {})).json.agent, name);
  }
});

test("equal saves of two agents at the same time make one memory", async (t) => {
  const { knowz, adapter, ids, admit, openbot } = await setUp(t);
  await connectAgents(openbot, adapter.address, admit);
  await Promise.all(["agent-1", "agent-2"].map((id) => openbot.use(id, "retain", { content: "Lunch is at noon." })));
  assert.deepEqual(knowz.textsIn(ids.shared), ["Lunch is at noon."]);
});

test("connecting again adds a new agent, and leaves no old tools server", async (t) => {
  const { adapter, admit, openbot } = await setUp(t);
  // Version 0.2 had one tools server for all agents.
  openbot.servers.set("old", { id: "old", name: "knowz-memory", url: `${adapter.address}/tools`, enabled: true });
  await connectAgents(openbot, adapter.address, admit);
  openbot.agents.push({ id: "agent-4", name: "Ada" });
  const again = await connectAgents(openbot, adapter.address, async (agent) => admit(agent.id === "agent-4" ? { ...agent, name: "Ada 2" } : agent));
  assert.deepEqual(names(again), ["Ada", "Bo", "Cy", "Ada"]);
  assert.equal(openbot.servers.size, 8);
  assert.equal(new Set([...openbot.servers.values()].filter((server) => server.url.includes("/tools/")).map((server) => server.name)).size, 4);
});

test("an agent with memory off or with another service keeps its choice", async (t) => {
  const { adapter, admit, openbot } = await setUp(t);
  openbot.memory.set("agent-1", { memory: "off" });
  openbot.memory.set("agent-2", { memory: "mem0" });
  const result = await connectAgents(openbot, adapter.address, admit);
  assert.deepEqual(names(result), ["Cy"]);
  assert.deepEqual(result.left, [{ name: "Ada", memory: "off" }, { name: "Bo", memory: "mem0" }]);
  assert.deepEqual(await disconnectAgents(openbot, adapter.address), ["Cy"]);
  assert.equal(openbot.memory.get("agent-2")?.memory, "mem0");
});

test("an agent that cannot connect keeps its old key, and the others go on", async (t) => {
  const { adapter, admit, openbot } = await setUp(t);
  await connectAgents(openbot, adapter.address, admit);
  const result = await connectAgents(openbot, adapter.address, async (agent) => {
    const admission = await admit(agent);
    return agent.name === "Bo" ? { ...admission, key: "kob_wrong" } : admission;
  });
  assert.deepEqual(names(result), ["Ada", "Cy"]);
  assert.match(result.failed[0]!.reason, /not valid/u);
  assert.equal((await openbot.use("agent-2", "recall", { query: "x" })).isError, false);
  const tools = [...openbot.servers.values()].find((server) => server.url === `${adapter.address}/tools/agent-2`);
  assert.equal((await callTool(tools.url, openbot.keyOf(tools), "knowz_memory_status", {})).json.agent, "Bo");
});

test("an agent keeps a key that works, no matter where OpenBot fails", async (t) => {
  const { adapter, admit, openbot } = await setUp(t);
  await connectAgents(openbot, adapter.address, admit);
  for (const method of ["agent.testMcpServer", "agent.saveMcpServer", "agent.updateAgentMemorySource"]) {
    const call = async (name: string, ...args: any[]) => {
      if (name === method && JSON.stringify(args).includes("agent-2")) throw new Error("OpenBot is closing.");
      return openbot.call(name, ...args);
    };
    const result = await connectAgents({ call } as any, adapter.address, admit);
    assert.deepEqual([names(result), result.failed], [["Ada", "Cy"], [{ name: "Bo", reason: "OpenBot is closing." }]], method);
    assert.equal((await openbot.use("agent-2", "recall", { query: "x" })).isError, false, method);
  }
  assert.equal(openbot.servers.get("memory-hindsight-agent-2").name, "Knowz memory of Bo");
});

test("disconnect gives every agent its OpenBot memory back and removes what connect added", async (t) => {
  const { knowz, adapter, ids, admit, openbot } = await setUp(t);
  await connectAgents(openbot, adapter.address, admit);
  await openbot.use("agent-1", "retain", { content: "Stays in Knowz." });
  assert.deepEqual(await disconnectAgents(openbot, adapter.address), ["Ada", "Bo", "Cy"]);
  assert.equal(openbot.servers.size, 0);
  assert.deepEqual([...openbot.memory.values()].map((entry) => entry.memory), ["openbot", "openbot", "openbot"]);
  assert.deepEqual(knowz.textsIn(ids.shared), ["Stays in Knowz."]);
});
