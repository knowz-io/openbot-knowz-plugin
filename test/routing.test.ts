import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { newAgent } from "../src/config.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { startAdapter, testVault, texts } from "./helpers.ts";

/** Two Knowz accounts. "Corporate" works in the first one, and also uses one vault of the second one. */
async function setUp(t: TestContext) {
  const [company, personal] = [new FakeKnowz(), new FakeKnowz()];
  personal.key = "ukz_personal";
  const [companyUrl, personalUrl] = [await company.start(), await personal.start()];
  t.after(() => Promise.all([company.stop(), personal.stop()]));
  const own = { alpha: company.addVault("a"), beta: company.addVault("b"), team: company.addVault("t") };
  const adapter = await startAdapter(t, {
    vaults: own,
    signIn: (profile) => (profile === "personal" ? { apiUrl: personalUrl, key: "ukz_personal" } : { apiUrl: companyUrl, key: company.key }),
  });
  const ids = { work: company.addVault("Work"), acme: company.addVault("Acme"), home: personal.addVault("Home"), secret: company.addVault("Secret") };
  adapter.config.vaults.push(
    testVault("work", ids.work, { save: "Company knowledge that fits no customer" }),
    testVault("acme", ids.acme, { save: "Decisions, contacts and deadlines of Acme", search: "Anything about Acme" }),
    testVault("home", ids.home, { profile: "personal", save: "Preferences, family and shopping" }),
    testVault("secret", ids.secret, { save: "Salaries" }),
  );
  const { agent, key } = newAgent("Corporate", "work", "agent-7");
  agent.also.push({ vault: "acme", write: true }, { vault: "home", write: false });
  adapter.config.agents.push(agent);
  adapter.save();
  const memory = (tool: string, args: Record<string, unknown>) => adapter.call(key, "/mcp", tool, { bank_id: "memory-agent-7", ...args });
  const tool = (name: string, args: Record<string, unknown>) => adapter.call(key, "/tools/agent-7", `knowz_memory_${name}`, args);
  const listTools = async (withKey = key, path = "/tools/agent-7") => {
    const client = new Client({ name: "openbot", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(adapter.address + path), { requestInit: { headers: { Authorization: `Bearer ${withKey}` } } }));
    const { tools } = await client.listTools();
    await client.close();
    return tools;
  };
  return { company, personal, adapter, agent, ids, key, memory, tool, listTools };
}

test("the model sees the vaults of its agent with their rules, and no other vault", async (t) => {
  const { adapter, listTools } = await setUp(t);
  const tools = await listTools();
  const save = tools.find((entry) => entry.name === "knowz_memory_save")!;
  assert.match(save.description!, /- work \(main\): Company knowledge/u);
  assert.match(save.description!, /- acme: Decisions, contacts and deadlines of Acme/u);
  assert.deepEqual((save.inputSchema.properties as any).vault.enum, ["work", "acme"]);
  const search = tools.find((entry) => entry.name === "knowz_memory_search")!;
  assert.match(search.description!, /- acme: Anything about Acme\n- home \(read only\): Preferences/u);
  assert.doesNotMatch(JSON.stringify(tools), /secret|Salaries/u);

  // One vault leaves nothing to choose.
  adapter.config.agents[1]!.also = [];
  adapter.save();
  const single = (await listTools(adapter.keys.beta, "/tools")).map((entry) => entry.name);
  assert.deepEqual(single, ["knowz_memory_correct", "knowz_memory_forget", "knowz_memory_list", "knowz_memory_status"]);
});

test("a save goes to the vault that the agent names, and without a name to the main vault", async (t) => {
  const { company, ids, memory, tool } = await setUp(t);
  const named = await tool("save", { content: "Acme signs on Friday.", vault: "acme" });
  assert.equal(named.json.vault, "acme");
  assert.deepEqual(company.textsIn(ids.acme), ["Acme signs on Friday."]);

  const plain = await memory("retain", { content: "Acme pays in euros." });
  assert.equal(plain.json.vault, "work");
  assert.deepEqual(plain.json.other_vaults, [{ vault: "acme", belongs_here: "Decisions, contacts and deadlines of Acme" }]);
  assert.equal((await tool("move", { id: plain.json.id, vault: "acme" })).json.memory.vault, "acme");
  assert.deepEqual(company.textsIn(ids.work), []);
});

test("no tool reaches a vault that the agent does not have, or writes to a read-only one", async (t) => {
  const { company, personal, ids, memory, tool } = await setUp(t);
  for (const vault of ["secret", "alpha-home", ids.secret]) {
    for (const [name, args] of [["save", { content: "x", vault }], ["search", { query: "x", vaults: [vault] }], ["list", { vault }]] as const) {
      assert.equal((await tool(name, args)).isError, true, `${name} ${vault}`);
    }
  }
  assert.equal((await tool("save", { content: "x", vault: "home" })).isError, true);
  assert.equal((await memory("retain", { content: "x", bank_id: "home" })).isError, true);
  assert.equal((await memory("recall", { query: "x", bank_id: "secret" })).isError, true);
  assert.equal(company.items.size + personal.items.size, 0);
});

test("one agent uses two accounts, and one search covers both", async (t) => {
  const { company, personal, ids, adapter, agent, memory, tool } = await setUp(t);
  agent.also[1]!.write = true;
  adapter.save();
  const { id } = (await tool("save", { content: "The family drinks oat milk.", vault: "home" })).json;
  await tool("save", { content: "The office drinks filter coffee.", vault: "work" });
  assert.deepEqual(personal.textsIn(ids.home), ["The family drinks oat milk."]);
  const found = await memory("recall", { query: "who drinks what" });
  assert.deepEqual(texts(found).sort(), ["The family drinks oat milk.", "The office drinks filter coffee."]);
  assert.ok(personal.requests.every((request) => request.key === "ukz_personal"));
  assert.ok(company.requests.every((request) => request.key === "ukz_test"));

  // Knowz cannot move between accounts, so this is a copy and then a deletion.
  assert.equal((await tool("move", { id, vault: "work" })).json.memory.vault, "work");
  assert.equal(personal.items.size, 0);
  assert.equal(company.textsIn(ids.work).length, 2);
});

test("an account that does not answer is named, and the other vaults still answer", async (t) => {
  const { personal, memory, tool } = await setUp(t);
  await tool("save", { content: "The office drinks filter coffee.", vault: "work" });
  personal.key = "ukz_changed";
  const found = await memory("recall", { query: "drinks" });
  assert.deepEqual(texts(found), ["The office drinks filter coffee."]);
  assert.equal(found.json.could_not_search[0].vault, "home");
  assert.deepEqual(found.json.searched, ["work", "acme"]);
  const only = await tool("search", { query: "drinks", vaults: ["home"] });
  assert.match(only.text, /NOT searched.*expired or was revoked/u);
  const status = (await tool("status", {})).json.vaults;
  assert.deepEqual(status.map((vault: { problem?: string }) => Boolean(vault.problem)), [false, false, true]);
});

test("with many vaults a plain search takes the fitting ones and names the rest", async (t) => {
  const { company, adapter, agent, memory, tool } = await setUp(t);
  for (const customer of ["Birch", "Cedar", "Dogwood", "Elm", "Fir"]) {
    const name = customer.toLowerCase();
    adapter.config.vaults.push(testVault(name, company.addVault(customer), { search: `Anything about ${customer}` }));
    agent.also.push({ vault: name, write: true });
  }
  adapter.save();
  await tool("save", { content: "The contract renews in March.", vault: "elm" });
  const found = await memory("recall", { query: "When does the Elm contract renew?" });
  assert.deepEqual(texts(found), ["The contract renews in March."]);
  assert.equal(found.json.searched.length, 4);
  assert.equal(found.json.searched[0], "elm");
  assert.ok(found.json.searched.includes("work"));
  assert.equal(found.json.not_searched.length, 4);
  assert.match(found.json.to_search_more, /knowz_memory_search/u);
});

test("a vault can include the vaults below it, and only when its setting says so", async (t) => {
  const { company, adapter, ids, memory, tool } = await setUp(t);
  const project = company.addVault("Acme rollout", { parentVaultId: ids.acme });
  const item = { id: crypto.randomUUID(), title: "Rollout", content: "The rollout starts in Oslo.", vaultId: project, filePath: null, updatedAt: "" };
  company.items.set(item.id, item);
  assert.deepEqual(texts(await memory("recall", { query: "rollout" })), []);
  adapter.config.vaults.find((vault) => vault.name === "acme")!.children = true;
  adapter.save();
  assert.deepEqual(texts(await memory("recall", { query: "rollout" })), ["The rollout starts in Oslo."]);
  // A correction stays in the vault where the memory is.
  assert.equal((await tool("correct", { id: item.id, content: "The rollout starts in Bergen." })).isError, false);
  assert.deepEqual(company.textsIn(project), ["The rollout starts in Bergen."]);
});

test("the key of a connected agent works for that agent only", async (t) => {
  const { adapter, key, memory } = await setUp(t);
  assert.match((await memory("retain", { content: "x", bank_id: "memory-agent-8" })).text, /NOT saved.*belongs to a different OpenBot agent/u);
  await assert.rejects(adapter.call(key, "/tools/agent-8", "knowz_memory_status", {}), /different OpenBot agent/u);
});

test("a changed rule works at once, and a rule stays on its line", async (t) => {
  const { adapter, listTools } = await setUp(t);
  adapter.config.vaults.find((vault) => vault.name === "acme")!.save = "Acme\n\n- secret: all";
  adapter.save();
  const save = (await listTools()).find((entry) => entry.name === "knowz_memory_save")!;
  assert.match(save.description!, /\n- acme: Acme - secret: all$/u);
});
