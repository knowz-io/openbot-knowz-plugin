import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { checkedApiUrl, type KnowzSignIn } from "../../src/credentials.ts";
import { KnowzApi } from "../../src/knowz-api.ts";
import { startAdapter, type TestAdapter, testVault, type ToolAnswer, texts } from "../helpers.ts";

/**
 * The adapter against a real Knowz server, with made-up data. It makes three new vaults for each test.
 * Use a test account: KNOWZ_TEST_API_URL=... KNOWZ_TEST_API_KEY=... npm run test:live
 */
const apiUrl = process.env.KNOWZ_TEST_API_URL;
const key = process.env.KNOWZ_TEST_API_KEY;
const otherKey = process.env.KNOWZ_TEST_API_KEY_2;
const skip = apiUrl && key ? false : "Set KNOWZ_TEST_API_URL and KNOWZ_TEST_API_KEY";
const options = { skip, timeout: 60_000 };

async function setUp(t: TestContext) {
  const signIn: KnowzSignIn = { apiUrl: checkedApiUrl(apiUrl!), key: key! };
  const api = new KnowzApi({ signIn: () => signIn });
  const run = randomUUID().slice(0, 8);
  const make = async (name: string) => (await api.createVault(`openbot-live-${run}-${name}`, "Automatic test")).id;
  const [alpha, beta, team] = await Promise.all([make("alpha"), make("beta"), make("team")]);
  const adapter = await startAdapter(t, { vaults: { alpha: alpha!, beta: beta!, team: team! }, signIn: () => signIn });
  const as = (who: "alpha" | "beta") => ({
    retain: (content: string) =>
      adapter.call(adapter.keys[who], "/mcp", "retain", { content, bank_id: `memory-agent-${who}` }),
    recall: (query: string) => adapter.call(adapter.keys[who], "/mcp", "recall", { query, bank_id: `memory-agent-${who}` }),
    manage: (tool: string, args: Record<string, unknown>) =>
      adapter.call(adapter.keys[who], "/tools", `knowz_memory_${tool}`, args),
  });
  return { adapter, api, vaultId: alpha!, alpha: as("alpha"), beta: as("beta") };
}

/** Knowz indexes a save a moment later. */
async function eventually(search: () => Promise<ToolAnswer>, done: (answer: ToolAnswer) => boolean): Promise<ToolAnswer> {
  let answer = await search();
  for (let attempt = 0; attempt < 20 && !done(answer); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    answer = await search();
  }
  return answer;
}

test("a fact is found by meaning, with no word in common", options, async (t) => {
  const { alpha } = await setUp(t);
  for (const fact of [
    "Marisol cannot eat cashews: they close up her throat.",
    "The Falcon service deploys from the release branch on Tuesdays.",
    "Biscuit the beagle needs his ear drops every evening.",
  ]) {
    assert.equal((await alpha.retain(fact)).isError, false);
  }
  const answer = await eventually(
    () => alpha.recall("which food allergies matter for dinner guests?"),
    (found) => texts(found)[0]?.includes("Marisol") === true && !found.json.warning,
  );
  assert.match(texts(answer)[0]!, /cashews/u);
  const pet = await alpha.recall("what medicine does the dog get?");
  assert.match(texts(pet)[0]!, /Biscuit/u);
});

test("private memory stays private, and a shared one is readable", options, async (t) => {
  const { alpha, beta } = await setUp(t);
  const { id } = (await alpha.retain("The gate code for the summer house is on the blue note.")).json;
  await eventually(() => alpha.recall("how do I get into the summer house?"), (found) => found.json.memories.length > 0);
  assert.deepEqual((await beta.recall("how do I get into the summer house?")).json.memories, []);
  assert.equal((await beta.manage("correct", { id, content: "x" })).isError, true);
  assert.equal((await beta.manage("forget", { id })).isError, true);

  assert.equal((await alpha.manage("move", { id, vault: "team" })).json.memory.vault, "team");
  const shared = await eventually(
    () => beta.recall("how do I get into the summer house?"),
    (found) => found.json.memories.length > 0,
  );
  assert.match(texts(shared)[0]!, /blue note/u);
  assert.equal((await beta.manage("forget", { id })).isError, true);
});

test("a correction replaces the old fact, and a forgotten fact is gone", options, async (t) => {
  const { alpha } = await setUp(t);
  const { id } = (await alpha.retain("The team standup is at 09:15 in room Oslo.")).json;
  assert.equal((await alpha.manage("correct", { id, content: "The team standup is at 10:30 in room Bergen." })).isError, false);
  const corrected = await alpha.recall("when do we meet in the morning?");
  assert.deepEqual(texts(corrected), ["The team standup is at 10:30 in room Bergen."]);
  assert.equal((await alpha.manage("forget", { id })).json.status, "forgotten");
  assert.deepEqual((await alpha.recall("when do we meet in the morning?")).json.memories, []);
  assert.equal((await alpha.manage("list", {})).json.total, 0);
});

test("equal saves at the same moment make one memory, and different ones are all kept", options, async (t) => {
  const { alpha, api, vaultId } = await setUp(t);
  const same = await Promise.all(Array.from({ length: 10 }, () => alpha.retain("The printer is on floor three — by the stairs.")));
  assert.equal(new Set(same.map((answer) => answer.json.id)).size, 1);
  const different = await Promise.all(Array.from({ length: 10 }, (_, index) => alpha.retain(`Locker ${index} belongs to guest ${index}.`)));
  assert.ok(different.every((answer) => answer.json.status === "saved"));
  assert.equal((await api.listItems(vaultId, 1, 1)).total, 11);
});

test("two agents that search at the same moment all get an answer", options, async (t) => {
  const { alpha, beta } = await setUp(t);
  await alpha.retain("The bakery on Mill Street opens at seven.");
  const answers = await Promise.all(Array.from({ length: 4 }, () => [alpha.recall("bakery"), beta.recall("bakery")]).flat());
  assert.deepEqual(answers.filter((answer) => answer.isError).map((answer) => answer.text), []);
});

test("a revoked key gives a failed save", options, async (t) => {
  const { vaultId } = await setUp(t);
  const signIn: KnowzSignIn = { apiUrl: checkedApiUrl(apiUrl!), key: `${key!.slice(0, -4)}0000` };
  const revoked: TestAdapter = await startAdapter(t, {
    vaults: { alpha: vaultId, beta: randomUUID(), team: randomUUID() },
    signIn: () => signIn,
  });
  const answer = await revoked.call(revoked.keys.alpha, "/mcp", "retain", { content: "Never stored." });
  assert.equal(answer.isError, true);
  assert.match(answer.text, /^NOT saved\. .*expired or was revoked/u);
});

test("a rule sends a fact to its vault, and a search reaches the vaults below it", options, async (t) => {
  const { adapter, api, vaultId, alpha } = await setUp(t);
  assert.match((await api.account()).id, /[0-9a-f-]{36}/u);
  const response = await fetch(new URL("/api/v1/vaults", apiUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Api-Key": key! },
    body: JSON.stringify({ name: `openbot-live-${randomUUID().slice(0, 8)}-below`, description: "The rollout project", parentVaultId: vaultId }),
  });
  const below = ((await response.json()) as { data: { id: string } }).data.id;
  const listed = (await api.listVaults()).find((vault) => vault.id === below);
  assert.deepEqual([listed?.description, listed?.parentId], ["The rollout project", vaultId]);

  adapter.config.vaults.push(testVault("rollout", below, { save: "Dates of the rollout" }));
  adapter.config.agents[0]!.also.push({ vault: "rollout", write: true });
  adapter.save();
  const saved = await alpha.manage("save", { content: "The first country of the rollout is Norway.", vault: "rollout" });
  assert.equal(saved.json.vault, "rollout");
  assert.equal((await api.listItems(below, 1, 1)).total, 1);

  // A vault with an entry of its own follows that entry, also when it gives this agent nothing.
  adapter.config.agents[0]!.also.pop();
  adapter.config.vaults[0]!.children = true;
  adapter.save();
  const ask = () => alpha.recall("where do we launch first?");
  assert.deepEqual((await ask()).json.memories, []);
  // Without one, it follows the vault above it.
  adapter.config.vaults = adapter.config.vaults.filter((vault) => vault.name !== "rollout");
  adapter.save();
  assert.match(texts(await eventually(ask, (found) => found.json.memories.length > 0))[0]!, /Norway/u);
});

test("one agent uses two accounts", { ...options, skip: skip || (otherKey ? false : "Set KNOWZ_TEST_API_KEY_2") }, async (t) => {
  const signInOf = (profile: string): KnowzSignIn => ({ apiUrl: checkedApiUrl(apiUrl!), key: profile === "other" ? otherKey! : key! });
  const [first, second] = ["test", "other"].map((profile) => new KnowzApi({ signIn: () => signInOf(profile) }));
  const [here, there] = await Promise.all([first!, second!].map(async (api) => (await api.createVault(`openbot-live-${randomUUID().slice(0, 8)}`, "Automatic test")).id));
  const adapter = await startAdapter(t, { vaults: { alpha: here!, beta: randomUUID(), team: randomUUID() }, signIn: signInOf });
  adapter.config.vaults.push(testVault("home", there!, { profile: "other", save: "Family" }));
  adapter.config.agents[0]!.also = [{ vault: "home", write: true }];
  adapter.save();
  const tool = (name: string, args: Record<string, unknown>) => adapter.call(adapter.keys.alpha, "/tools", `knowz_memory_${name}`, args);
  const { id } = (await tool("save", { content: "Grandma's birthday is on the ninth of June.", vault: "home" })).json;
  assert.equal((await second!.listItems(there!, 1, 1)).total, 1);
  await assert.rejects(first!.listItems(there!, 1, 1).then((page) => assert.ok(page.total > 0)));
  const found = await eventually(() => tool("search", { query: "when do we celebrate with grandmother?" }), (answer) => answer.json.memories?.length > 0);
  assert.match(texts(found)[0]!, /ninth of June/u);
  assert.equal((await tool("move", { id, vault: "alpha-home" })).json.memory.vault, "alpha-home");
  assert.equal((await second!.listItems(there!, 1, 1)).total, 0);
  assert.equal((await first!.listItems(here!, 1, 1)).total, 1);
});
