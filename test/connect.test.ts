import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { newAgent } from "../src/config.ts";
import { connectEveryAgent, disconnectEveryAgent } from "../src/connect.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { callTool, startAdapter, texts } from "./helpers.ts";

/** Keeps what OpenBot 0.94.0 keeps, and tests a server with a real MCP connection, as OpenBot does. */
class FakeOpenBot {
  readonly agents = [
    { id: "agent-1", name: "Ada" },
    { id: "agent-2", name: "Bo" },
    { id: "agent-3", name: "Cy" },
  ];
  readonly memory = new Map<string, { memory: string; mcpServerId?: string }>();
  readonly servers = new Map<string, any>();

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
        const id = input.config.id || `server-${this.servers.size}`;
        this.servers.set(id, { ...input.config, id });
        return [...this.servers.values()];
      }
      case "agent.removeMcpServer":
        return this.servers.delete(input.mcpServerId);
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
  const vault = knowz.addVault("OpenBot memory");
  const { agent, key } = newAgent("all-agents", vault, true);
  adapter.config.agents.push(agent);
  adapter.save();
  return { knowz, adapter, vault, key, openbot: new FakeOpenBot() };
}

test("one connection gives every agent the same memory", async (t) => {
  const { knowz, adapter, vault, key, openbot } = await setUp(t);
  const result = await connectEveryAgent(openbot, adapter.address, key);
  assert.deepEqual(result, { connected: ["Ada", "Bo", "Cy"], left: [], failed: [], olderMemories: 2 });

  const saved = await openbot.use("agent-1", "retain", { content: "The office door code changes in May." });
  assert.equal(saved.json.memory, "all-agents");
  assert.deepEqual(texts(await openbot.use("agent-2", "recall", { query: "office door" })), ["The office door code changes in May."]);
  assert.deepEqual(knowz.textsIn(vault), ["The office door code changes in May."]);

  const tools = [...openbot.servers.values()].filter((server) => server.url.endsWith("/tools"));
  assert.equal(tools.length, 1);
  for (const memory of ["private", "all-agents"]) {
    const listed = await callTool(tools[0].url, key, "knowz_memory_list", { memory });
    assert.deepEqual(texts(listed), ["The office door code changes in May."]);
  }
});

test("equal saves of two agents at the same time make one memory", async (t) => {
  const { knowz, adapter, vault, key, openbot } = await setUp(t);
  await connectEveryAgent(openbot, adapter.address, key);
  await Promise.all(["agent-1", "agent-2", "agent-3"].map((id) => openbot.use(id, "retain", { content: "Lunch is at noon." })));
  assert.deepEqual(knowz.textsIn(vault), ["Lunch is at noon."]);
});

test("the key for every agent opens no private memory, and no other bank", async (t) => {
  const { adapter, key } = await setUp(t);
  await adapter.call(adapter.keys.alpha, "/mcp", "retain", { content: "Alpha's secret project is Bluebird." });
  assert.deepEqual((await adapter.call(key, "/mcp", "recall", { query: "Bluebird" })).json.memories, []);
  for (const bank_id of ["alpha", "team", "anything"]) {
    assert.equal((await adapter.call(key, "/mcp", "recall", { query: "Bluebird", bank_id })).isError, true, bank_id);
  }
});

test("connecting again adds a new agent and makes no second tools server", async (t) => {
  const { adapter, key, openbot } = await setUp(t);
  await connectEveryAgent(openbot, adapter.address, key);
  openbot.agents.push({ id: "agent-4", name: "Di" });
  const again = await connectEveryAgent(openbot, adapter.address, key);
  assert.deepEqual(again.connected, ["Ada", "Bo", "Cy", "Di"]);
  assert.equal(openbot.servers.size, 5);
});

test("an agent with memory off or with another service keeps its choice", async (t) => {
  const { adapter, key, openbot } = await setUp(t);
  openbot.memory.set("agent-1", { memory: "off" });
  openbot.memory.set("agent-2", { memory: "mem0" });
  const result = await connectEveryAgent(openbot, adapter.address, key);
  assert.deepEqual(result.connected, ["Cy"]);
  assert.deepEqual(result.left, [{ name: "Ada", memory: "off" }, { name: "Bo", memory: "mem0" }]);
  assert.deepEqual(await disconnectEveryAgent(openbot, adapter.address), ["Cy"]);
  assert.equal(openbot.memory.get("agent-2")?.memory, "mem0");
});

test("a key that does not work changes no agent and is reported", async (t) => {
  const { adapter, openbot } = await setUp(t);
  const result = await connectEveryAgent(openbot, adapter.address, "kob_wrong");
  assert.deepEqual(result.connected, []);
  assert.match(result.failed[0]!.reason, /not valid/u);
  assert.equal(openbot.memory.size, 0);
  assert.equal(openbot.servers.size, 0);
});

test("disconnect gives every agent its OpenBot memory back and removes what connect added", async (t) => {
  const { knowz, adapter, vault, key, openbot } = await setUp(t);
  await connectEveryAgent(openbot, adapter.address, key);
  await openbot.use("agent-1", "retain", { content: "Stays in Knowz." });
  assert.deepEqual(await disconnectEveryAgent(openbot, adapter.address), ["Ada", "Bo", "Cy"]);
  assert.equal(openbot.servers.size, 0);
  assert.deepEqual([...openbot.memory.values()].map((entry) => entry.memory), ["openbot", "openbot", "openbot"]);
  assert.deepEqual(knowz.textsIn(vault), ["Stays in Knowz."]);
});
