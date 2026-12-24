import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type AdapterConfig, loadConfig, newAgent, saveConfig } from "../src/config.ts";
import { type OldMemory, oldMemories } from "../src/connect.ts";
import { KnowzApi } from "../src/knowz-api.ts";
import { MemoryService } from "../src/memory.ts";
import { type OldNote, Sync } from "../src/sync.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { startAdapter, testVault } from "./helpers.ts";

async function setUp(t: TestContext) {
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  t.after(() => knowz.stop());
  const vaults = { alpha: knowz.addVault("a"), beta: knowz.addVault("b"), team: knowz.addVault("t") };
  const signIn = () => ({ apiUrl, key: knowz.key });
  await startAdapter(t, { vaults, signIn });
  const ids = { shared: knowz.addVault("OpenBot memory"), secret: knowz.addVault("Secret") };
  const config: AdapterConfig = { ...loadConfig(), vaults: [testVault("shared", ids.shared), testVault("secret", ids.secret)], agents: [] };
  for (const [name, vault] of [["Ada", "shared"], ["Bo", "shared"], ["Cy", "secret"]] as const) config.agents.push(newAgent(name, vault, `agent-${name}`).agent);
  saveConfig(config);
  const memory = new MemoryService(() => new KnowzApi({ signIn }));
  const sync = new Sync(memory, { restMs: 0, limitWaitMs: 5 });
  let count = 0;
  const old = (agent: string, text: string, writtenAt = "2026-05-01T10:00:00.000Z"): OldMemory => ({ id: `old-${(count += 1)}`, agentId: `agent-${agent}`, text, writtenAt });
  /** What a person does: look at the list, and copy what is new. */
  const run = async (list: OldMemory[]) => sync.copy(loadConfig(), (await sync.preview(loadConfig(), list)).filter((note) => note.state === "new"));
  return { knowz, ids, sync, memory, old, run, config };
}

const states = (notes: OldNote[]) => notes.map((note) => note.state);

test("old memories go to the main vault of their agent, once, however often the sync runs", async (t) => {
  const { knowz, ids, sync, old, run } = await setUp(t);
  const list = [old("Ada", "Marisol is allergic to cashews."), old("Bo", "The office closes at six."), old("Cy", "The safe is behind the clock.")];
  const preview = await sync.preview(loadConfig(), list);
  assert.deepEqual(preview.map(({ agent, vault, state }) => [agent, vault, state]), [["Ada", "shared", "new"], ["Bo", "shared", "new"], ["Cy", "secret", "new"]]);
  assert.equal(knowz.items.size, 0, "a preview saves nothing");

  assert.deepEqual(await run(list), { copied: 3, there: 0, failed: [] });
  assert.deepEqual(knowz.textsIn(ids.shared), ["Marisol is allergic to cashews.", "The office closes at six."]);
  assert.deepEqual(knowz.textsIn(ids.secret), ["The safe is behind the clock."]);
  assert.equal([...knowz.items.values()][0]!.primaryDate, "2026-05-01T10:00:00.000Z");

  assert.deepEqual(states(await sync.preview(loadConfig(), list)), ["there", "there", "there"]);
  // Also when somebody copies a list that is not new any more.
  assert.deepEqual(await sync.copy(loadConfig(), preview), { copied: 0, there: 3, failed: [] });
  assert.equal(knowz.items.size, 3);
});

test("a memory that was corrected, moved or forgotten in Knowz stays that way", async (t) => {
  const { knowz, ids, sync, old, run, config } = await setUp(t);
  const list = [old("Ada", "The release is on Monday."), old("Ada", "The printer is on floor two."), old("Ada", "Lunch is at noon.")];
  const preview = await sync.preview(loadConfig(), list);
  await run(list);
  const [corrected, moved, forgotten] = [...knowz.items.values()];
  Object.assign(corrected!, { content: "The release is on Friday.", contentHash: "other" });
  moved!.vaultId = ids.secret;
  knowz.items.delete(forgotten!.id);
  assert.deepEqual(states(await sync.preview(loadConfig(), list)), ["there", "there", "there"]);
  assert.deepEqual(await sync.copy(loadConfig(), preview), { copied: 0, there: 3, failed: [] });
  assert.deepEqual([...knowz.items.values()].map((item) => item.content), ["The release is on Friday.", "The printer is on floor two."]);

  // On a new computer only Knowz knows what was copied. It does not know what was forgotten.
  const { removeAdapterFiles } = await import("../src/config.ts");
  removeAdapterFiles();
  saveConfig(config);
  assert.deepEqual(states(await sync.preview(loadConfig(), list)), ["there", "there", "new"]);
});

test("a memory that is in Knowz already, or that two agents have, is saved once", async (t) => {
  const { knowz, ids, sync, old, memory, run } = await setUp(t);
  const { accessOf } = await import("../src/scopes.ts");
  await memory.save(loadConfig(), accessOf(loadConfig(), loadConfig().agents[0]!), "Marisol is allergic to cashews.");
  const list = [old("Bo", "Marisol is allergic to  cashews."), old("Ada", "The gate code is 4711."), old("Bo", "The gate code is 4711."), old("Cy", "The gate code is 4711.")];
  assert.deepEqual(states(await sync.preview(loadConfig(), list)), ["there", "new", "there", "new"]);
  assert.deepEqual(await run(list), { copied: 2, there: 0, failed: [] });
  assert.equal(knowz.textsIn(ids.shared).length, 2);
  assert.deepEqual(knowz.textsIn(ids.secret), ["The gate code is 4711."]);
});

test("a memory that says nearly the same as a note is shown with it, and a person decides", async (t) => {
  const { knowz, ids, sync, old, memory } = await setUp(t);
  const { accessOf } = await import("../src/scopes.ts");
  await memory.save(loadConfig(), accessOf(loadConfig(), loadConfig().agents[0]!), "Marisol is allergic to cashews and to walnuts.");
  const nine = "The harbor office opens at nine on weekdays.";
  const list = [
    old("Ada", nine, "2026-02-01T10:00:00.000Z"),
    old("Bo", nine, "2026-03-01T10:00:00.000Z"),
    old("Bo", "Marisol is allergic to cashews."),
    old("Bo", "The harbor office opens at ten on weekdays."),
    old("Bo", "Alex likes short answers."),
  ];
  const preview = await sync.preview(loadConfig(), list);
  assert.deepEqual(preview.map(({ state, like }) => [state, like]), [
    ["similar", "Marisol is allergic to cashews and to walnuts."],
    ["new", undefined],
    ["new", undefined],
    // The newer text of the office hours is copied, and a person decides about the older one, once for both agents.
    ["similar", "The harbor office opens at ten on weekdays."],
    ["similar", "The harbor office opens at ten on weekdays."],
  ]);
  assert.deepEqual(await sync.copy(loadConfig(), preview), { copied: 4, there: 1, failed: [] });
  assert.equal(knowz.textsIn(ids.shared).length, 5);
});

test("a failure is named, nothing is lost, and the next run copies the rest", async (t) => {
  const { knowz, sync, old } = await setUp(t);
  const list = ["one", "two", "three"].map((word) => old("Ada", `The ${word} lamp hangs in the ${word} room.`));
  const preview = await sync.preview(loadConfig(), list);
  const wanted = preview.map((note) => ({ ...note, state: "new" as const }));

  // Knowz says when to come back. The sync waits, and an agent would get an error.
  knowz.faults = [{ match: "POST /api/v1/knowledge", times: 1, act: { status: 429, retryAfter: "60" } }];
  assert.deepEqual(await sync.copy(loadConfig(), wanted.slice(0, 1)), { copied: 1, there: 0, failed: [] });

  knowz.faults = [{ match: "POST /api/v1/knowledge", times: 99, act: { status: 401 } }];
  const stopped = await sync.copy(loadConfig(), wanted.slice(1));
  assert.equal(stopped.copied, 0);
  assert.deepEqual(stopped.failed.map(({ text }) => text), list.slice(1).map(({ text }) => text));
  assert.match(stopped.failed[0]!.reason, /sign-in/u);

  knowz.faults = [];
  assert.deepEqual(await sync.copy(loadConfig(), wanted), { copied: 2, there: 1, failed: [] });
  assert.equal(knowz.items.size, 3);
});

test("only agents that remember in Knowz are read, and a memory without a place is not guessed", async (t) => {
  const { sync, old } = await setUp(t);
  const address = "http://127.0.0.1:8791";
  const openbot = {
    async call(method: string, ...[input]: any[]) {
      if (method === "agent.listAgents") return [{ id: "agent-Ada", name: "Ada" }, { id: "agent-Off", name: "Off" }];
      if (method === "agent.getAgentMemorySource") return input === "agent-Ada" ? { memory: "hindsight", account: { url: `${address}/mcp` } } : { memory: "none", account: null };
      if (method === "agent.listMemories") return [{ id: "m1", agentId: input, text: "The lamp is green.", createdAt: "2026-04-01T10:00:00.000Z", updatedAt: "2026-05-01T10:00:00.000Z", origin: "manual" }];
      throw new Error(method);
    },
  };
  const found = await oldMemories(openbot, address);
  assert.deepEqual(found, [{ id: "m1", agentId: "agent-Ada", text: "The lamp is green.", writtenAt: "2026-05-01T10:00:00.000Z" }]);
  assert.deepEqual(await sync.preview(loadConfig(), [old("Nobody", "A lost text.")]), []);
});
