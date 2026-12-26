import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { newAgent, protectVault } from "../src/config.ts";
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

  // One vault leaves nothing to choose. The two tools stay, for a model that does not find those of OpenBot.
  adapter.config.agents[1]!.also = [];
  adapter.save();
  const single = await listTools(adapter.keys.beta, "/tools");
  assert.deepEqual(single.map((entry) => entry.name), ["knowz_memory_save", "knowz_memory_search", "knowz_memory_correct", "knowz_memory_read", "knowz_memory_forget", "knowz_memory_list", "knowz_memory_status"]);
  assert.deepEqual(single.slice(0, 2).map((entry) => Object.keys(entry.inputSchema.properties!)), [["content"], ["query"]]);
  const saved = await adapter.call(adapter.keys.beta, "/tools", "knowz_memory_save", { content: "The harbor office closes at six." });
  assert.equal(saved.json.status, "saved");
  assert.match((await adapter.call(adapter.keys.beta, "/tools", "knowz_memory_search", { query: "harbor office" })).text, /closes at six/u);
});

test("a save goes to the vault that the agent names, and without a name to the main vault", async (t) => {
  const { company, ids, memory, tool } = await setUp(t);
  const named = await tool("save", { content: "Acme signs on Friday.", vault: "acme" });
  assert.equal(named.json.vault, "acme");
  assert.deepEqual(company.textsIn(ids.acme), ["Acme signs on Friday."]);

  const plain = await memory("retain", { content: "Acme pays in euros." });
  assert.equal(plain.json.vault, "work");
  assert.deepEqual(plain.json.other_vaults, [{ vault: "acme", belongs_here: "Decisions, contacts and deadlines of Acme" }]);
  // The words fit "acme", so the answer names the next step. A fact without such words gets the general advice.
  assert.match(plain.json.next_step, /belong in "acme".*knowz_memory_move/u);
  const other = await memory("retain", { content: "The printer is on the second floor." });
  assert.equal(other.json.next_step, undefined);
  assert.match(other.json.check, /If a rule below fits/u);
  assert.equal((await tool("move", { id: plain.json.id, vault: "acme" })).json.memory.vault, "acme");
  assert.deepEqual(company.textsIn(ids.work), ["The printer is on the second floor."]);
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

test("a vault with a line of its own follows that line, and one without follows the nearest line above it", async (t) => {
  const { company, adapter, agent, ids, memory, tool } = await setUp(t);
  const below = (name: string, parentVaultId: string) => company.addVault(name, { parentVaultId });
  const [pay, plans] = [below("Pay", ids.acme), below("Plans", ids.acme)];
  const [bonus, draft] = [below("Bonus", pay), below("Draft", plans)];
  const put = (vaultId: string, content: string) => {
    const item = { id: crypto.randomUUID(), title: content, content, vaultId, filePath: null, updatedAt: "" };
    company.items.set(item.id, item);
    return item.id;
  };
  const notes = { pay: put(pay, "Lamp pay."), bonus: put(bonus, "Lamp bonus."), plans: put(plans, "Lamp plans."), draft: put(draft, "Lamp draft.") };
  adapter.config.vaults.find((vault) => vault.name === "acme")!.children = true;
  adapter.config.vaults.push(testVault("pay", pay, { children: true }), testVault("plans", plans, { children: true }));
  agent.also.push({ vault: "plans", write: false });
  adapter.save();

  // The agent has no access to "pay", so also not to "Bonus" below it. A search through "acme" does not show them.
  const found = await memory("recall", { query: "lamp" });
  assert.deepEqual(texts(found).sort(), ["Lamp draft.", "Lamp plans."]);
  assert.ok(found.json.memories.every((entry: { vault: string }) => entry.vault === "plans"));
  assert.deepEqual(texts(await tool("list", { vault: "acme" })).sort(), ["Lamp draft.", "Lamp plans."]);
  for (const id of [notes.pay, notes.bonus]) assert.match((await tool("read", { id })).text, /no memory with this ID/u);
  // "Plans" is read only, and so is what is below it, although the agent can write to "acme".
  for (const id of [notes.plans, notes.draft]) assert.match((await tool("correct", { id, content: "x" })).text, /can read "plans" but cannot change it/u);

  adapter.config.vaults = adapter.config.vaults.filter((vault) => vault.name !== "pay");
  adapter.save();
  assert.equal((await tool("correct", { id: notes.bonus, content: "Lamp bonus of May." })).isError, false);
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

test("no agent can change a protected vault, also not through a vault above it", async (t) => {
  const { company, adapter, agent, ids, listTools, memory, tool } = await setUp(t);
  const rulings = company.addVault("Rulings", { parentVaultId: ids.acme });
  const notes = company.addVault("Below the rulings", { parentVaultId: rulings });
  const open = company.addVault("Open project", { parentVaultId: rulings });
  const put = (vaultId: string, content: string) => {
    const item = { id: crypto.randomUUID(), title: content, content, vaultId, filePath: null, updatedAt: "" };
    company.items.set(item.id, item);
    return item.id;
  };
  const [rule, below, project] = [put(rulings, "Releases need a yes."), put(notes, "Releases happen on Monday."), put(open, "Releases are blue.")];
  const plain = (await tool("save", { content: "Releases are fun.", vault: "work" })).json.id;
  const before = JSON.stringify([...company.items.values()]);

  // The agent does not have the protected vault. It can write to the one above it, which includes the ones below.
  adapter.config.vaults.find((vault) => vault.name === "acme")!.children = true;
  adapter.config.vaults.push(testVault("rulings", rulings, { protected: true, children: true }), testVault("project", open));
  agent.also.push({ vault: "project", write: true });
  adapter.save();
  for (const bound of [false, true]) {
    if (bound) agent.also.push({ vault: "rulings", write: false });
    adapter.save();
    for (const id of [rule, below]) {
      for (const [name, args] of [["correct", { id, content: "No." }], ["forget", { id }], ["move", { id, vault: "work" }]] as const) {
        // Without a line for the protected vault, the agent does not even see its notes.
        const refusal = bound ? /NOT confirmed.*protected.*read it but not change it/u : /NOT confirmed.*no memory with this ID/u;
        assert.match((await tool(name, args)).text, refusal, `${name} ${bound}`);
      }
    }
    assert.equal((await tool("save", { content: "x", vault: "rulings" })).isError, true);
    assert.equal((await tool("move", { id: plain, vault: "rulings" })).isError, true);
    assert.equal((await memory("retain", { content: "x", bank_id: "rulings" })).isError, true);
  }
  assert.equal(JSON.stringify([...company.items.values()]), before);

  assert.ok(texts(await tool("search", { query: "releases", vaults: ["rulings"] })).includes("Releases need a yes."));
  const tools = await listTools();
  assert.match(tools.find((entry) => entry.name === "knowz_memory_search")!.description!, /- rulings \(read only\)/u);
  assert.deepEqual((tools.find((entry) => entry.name === "knowz_memory_save")!.inputSchema.properties as any).vault.enum, ["work", "acme", "project"]);
  // A vault with a line of its own follows that line.
  assert.equal((await tool("correct", { id: project, content: "Releases are green." })).isError, false);
});

test("the settings refuse an agent that would write to a protected vault", async (t) => {
  const { adapter, agent } = await setUp(t);
  const vault = (name: string) => adapter.config.vaults.find((entry) => entry.name === name)!;
  vault("acme").protected = true;
  assert.throws(() => adapter.save(), /"acme" is protected, so it is read only for the agent "Corporate"/u);
  assert.deepEqual(protectVault(adapter.config, vault("acme")), ["Corporate"]);
  adapter.save();
  assert.equal(agent.also[0]!.write, false);
  vault("work").protected = true;
  assert.throws(() => adapter.save(), /"work" is the main vault of the agent "Corporate", so it cannot be protected/u);
  vault("work").protected = false;
  adapter.config.newAgents.main = "acme";
  assert.throws(() => adapter.save(), /"acme" is the main vault of new agents/u);
});

/** A note as people write them: long, and with a title of its own. */
const chapter = (name: string) => `## ${name}\n\n${`The ${name} team writes "short" reports about its work.\n`.repeat(60)}`;
const LONG = `${chapter("harbor")}\nThe boathouse key hangs behind the green lantern.\n\n${["garden", "kitchen", "archive"].map(chapter).join("\n")}`.trim();

test("a long note does not hide the others, shows the part that fits, and can be read in full", async (t) => {
  const { company, ids, memory, tool } = await setUp(t);
  const add = (title: string, content: string) => {
    const item = { id: crypto.randomUUID(), title, content, vaultId: ids.acme, filePath: null, updatedAt: "" };
    company.items.set(item.id, item);
    return item.id;
  };
  const long = add("Handbook of the summer house", LONG);
  for (let count = 1; count <= 6; count += 1) add(`Handbook ${count}`, `Where is the boathouse key? Not in place ${count}. ${LONG}`);
  add("Short", "A second boathouse key is with Marisol.");

  const found = await memory("recall", { query: "Where is the boathouse key?" });
  assert.ok(found.text.length < 16_000);
  assert.equal(found.json.memories.length, 8);
  assert.equal(found.json.omitted, undefined);
  const shown = found.json.memories.find((entry: { id: string }) => entry.id === long);
  assert.equal(shown.title, "Handbook of the summer house");
  assert.match(shown.text, /^….*The boathouse key hangs behind the green lantern\..*…$/su);
  assert.equal(shown.shortened, `part of ${LONG.length} characters`);
  assert.match(found.json.to_read_more, /knowz_memory_read/u);
  assert.ok(texts(found).includes("A second boathouse key is with Marisol."));
  assert.ok((await tool("list", { vault: "acme" })).json.memories.length === 8);

  let whole = "";
  for (let part = 1, parts = 1; part <= parts; part += 1) {
    const read = await tool("read", { id: long, part });
    assert.ok(read.text.length < 16_000);
    ({ parts } = read.json);
    whole += read.json.text;
  }
  assert.equal(whole, LONG);
  assert.match((await tool("read", { id: long, part: 9 })).text, /has 2 part/u);
  assert.equal((await tool("read", { id: crypto.randomUUID() })).isError, true);
});

test("a long note is changed one part at a time, and keeps its title and the rest", async (t) => {
  const { company, ids, tool } = await setUp(t);
  const item = { id: crypto.randomUUID(), title: "Handbook of the summer house", content: LONG, vaultId: ids.acme, filePath: null, updatedAt: "" };
  company.items.set(item.id, item);
  const { id } = item;
  const refused: [Record<string, string>, RegExp][] = [
    [{ content: "The key is gone." }, /change it in parts.*old_text/u],
    [{ content: "x", old_text: "The boathouse key is lost." }, /does not have this old_text/u],
    [{ content: "x", old_text: 'writes "short" reports' }, /has this old_text 240 times/u],
  ];
  for (const [args, message] of refused) assert.match((await tool("correct", { id, ...args })).text, message);
  assert.equal(company.items.get(id)!.content, LONG);

  const changed = await tool("correct", { id, old_text: "behind the green lantern", content: "in Marisol's $& drawer" });
  assert.match(changed.json.memory.text, /The boathouse key hangs in Marisol's \$& drawer\./u);
  assert.equal(company.items.get(id)!.content, LONG.replace("behind the green lantern", () => "in Marisol's $& drawer"));
  assert.equal(company.items.get(id)!.title, "Handbook of the summer house");

  // Two changes at the same moment both stay.
  await Promise.all([
    tool("correct", { id, old_text: "## garden", content: "## Garden" }),
    tool("correct", { id, old_text: "## kitchen", content: "## Kitchen" }),
  ]);
  assert.match(company.items.get(id)!.content, /## Garden[\s\S]*## Kitchen/u);

  // A memory of an agent has its first words as the title, so the title follows the text.
  const own = (await tool("save", { content: "The gate is red.", vault: "acme" })).json.id;
  await tool("correct", { id: own, content: "The gate is blue." });
  assert.equal(company.items.get(own)!.title, "The gate is blue.");
});

test("a move to another account keeps the title", async (t) => {
  const { company, personal, adapter, agent, ids, tool } = await setUp(t);
  agent.also[1]!.write = true;
  adapter.save();
  const item = { id: crypto.randomUUID(), title: "Oat milk", content: "The family drinks it.", vaultId: ids.acme, filePath: null, updatedAt: "" };
  company.items.set(item.id, item);
  assert.equal((await tool("move", { id: item.id, vault: "home" })).json.memory.title, "Oat milk");
  assert.deepEqual([...personal.items.values()].map(({ title, content }) => [title, content]), [["Oat milk", "The family drinks it."]]);
});
