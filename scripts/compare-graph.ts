import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newAgent, newConfig, USUAL } from "../src/config.ts";
import { checkedApiUrl } from "../src/credentials.ts";
import { MemoryError } from "../src/errors.ts";
import { pause } from "../src/helpers.ts";
import { KnowzApi } from "../src/knowz-api.ts";
import { MemoryService } from "../src/memory.ts";
import { accessOf } from "../src/scopes.ts";
import { VERSION } from "../src/tools.ts";
import { FACTS } from "../test/facts.ts";
import { PEOPLE, QUESTIONS } from "../test/people.ts";

/**
 * What the graph gives to a search. It saves made-up memories in a new vault with entity extraction, and asks questions
 * whose answer is one step away: the best match only names a person, and another memory about that person has the answer.
 * Each question goes through the recall of the plugin twice, without and with the graph. The key is in
 * KNOWZ_TEST_API_KEY, and the account needs a Knowz plan with AI. See docs/testing.md.
 */
const signIn = { apiUrl: checkedApiUrl(process.env.KNOWZ_TEST_API_URL!), key: process.env.KNOWZ_TEST_API_KEY! };
const READY_MS = 300_000;
process.env.KNOWZ_OPENBOT_DIR = mkdtempSync(join(tmpdir(), "knowz-openbot-graph-"));

/** The time of one call in ms. Knowz allows a number of requests in a minute, and then this waits and asks again. */
async function timed<T>(call: () => Promise<T>): Promise<[T, number]> {
  for (let attempt = 1; ; attempt += 1) {
    const started = performance.now();
    try {
      return [await call(), performance.now() - started];
    } catch (error) {
      if (!(error instanceof MemoryError) || error.kind !== "limit" || attempt === 12) throw error;
      await pause(10_000);
    }
  }
}

const store = new KnowzApi({ signIn: () => signIn, timeoutMs: 60_000 });
const [vault] = await timed(() => store.createVault(`openbot-graph-${Date.now().toString(36)}`, "Automatic test"));
const texts = [...PEOPLE, ...FACTS.map(([text]) => text)];
const ids: string[] = [];
const started = performance.now();
for (let at = 0; at < texts.length; at += 4) {
  ids.push(...(await Promise.all(texts.slice(at, at + 4).map(async (text) => (await timed(() => store.createItem(vault.id, text, text, undefined, { ...USUAL, graph: true })))[0]))));
}
// Knowz works on the notes in their order, more or less, and finds no name in some of them. So it is done when the
// names in the last notes about people stay the same.
const last = ids.slice(PEOPLE.length - 8, PEOPLE.length);
for (let before = 0, same = 0; same < 2; ) {
  if (performance.now() - started > READY_MS) throw new Error("Knowz found no names in five minutes. Does the account have a plan with AI?");
  await pause(6_000);
  const named = (await Promise.all(last.map(async (id) => (await timed(() => store.namesIn(id)))[0].length))).filter(Boolean).length;
  same = named > 0 && named === before ? same + 1 : 0;
  before = named;
}
const readyMs = Math.round(performance.now() - started);
// A search with too many requests before it leaves the names out, so each one gets its share of the limit.
const REST_MS = 3_500;
await pause(20_000);

const config = newConfig("test");
const { agent } = newAgent("alpha", "home");
config.agents.push(agent);
const memory = new MemoryService(() => store);
const middle = (times: number[]) => Math.round([...times].sort((one, other) => one - other)[Math.floor(times.length / 2)]!);
const results: Record<string, { answered: number; memories: number; searchMs: number }> = {};
for (const [name, graph] of [["without", false], ["with", true]] as const) {
  config.vaults = [{ name: "home", profile: "test", vaultId: vault.id, children: false, protected: false, processing: { ...USUAL, graph }, save: "", search: "" }];
  const access = accessOf(config, agent);
  const times: number[] = [];
  let [answered, memories] = [0, 0];
  for (const { query, answer } of QUESTIONS) {
    const [result, ms] = await timed(() => memory.recall(config, access, query));
    times.push(ms);
    await pause(REST_MS - ms);
    memories += result.memories.length;
    if (result.memories.some(({ text }) => text === answer)) answered += 1;
    else if (graph) console.log(`not found: ${query}`);
  }
  results[name] = { answered, memories: Number((memories / QUESTIONS.length).toFixed(1)), searchMs: middle(times) };
}
rmSync(process.env.KNOWZ_OPENBOT_DIR, { recursive: true, force: true });
const result = { server: process.argv[2] ?? "", plugin: VERSION, node: process.version, date: new Date().toISOString(), notes: texts.length, questions: QUESTIONS.length, readyMs, ...results };
writeFileSync(new URL("../docs/route-results/graph-api.json", import.meta.url), `${JSON.stringify(result, null, 2)}\n`);
console.log(result);
