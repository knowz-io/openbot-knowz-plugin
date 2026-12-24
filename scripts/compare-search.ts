import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { checkedApiUrl } from "../src/credentials.ts";
import { KnowzApi } from "../src/knowz-api.ts";
import { type MemoryStore, storeFor } from "../src/store.ts";
import { begin } from "../src/store-local.ts";
import { VERSION } from "../src/tools.ts";
import { FACTS } from "../test/facts.ts";

/**
 * How well a way finds a memory. It saves made-up facts in a new vault, asks two questions about each, and looks
 * where the right fact is in the list that an agent gets. See docs/testing.md.
 */
const { values } = parseArgs({
  options: {
    name: { type: "string" },
    server: { type: "string", default: "" },
    /** The direct way, with the key in KNOWZ_TEST_API_KEY. */
    api: { type: "string" },
    /** An account of KNOWZ_OPENBOT_DIR. */
    account: { type: "string" },
    /** Without the two above, it is a new file on this computer, and these two add a model. */
    embeddings: { type: "string" },
    model: { type: "string" },
  },
});
if (!values.name) throw new Error("Give the run a --name, such as local-words.");
const INDEX_MS = 180_000;
const LIMIT = 5;
const PATIENT_MS = 60_000;

const folder = mkdtempSync(join(tmpdir(), "knowz-openbot-compare-"));
let store: MemoryStore;
if (values.api) {
  const signIn = { apiUrl: checkedApiUrl(values.api), key: process.env.KNOWZ_TEST_API_KEY! };
  store = new KnowzApi({ signIn: () => signIn, timeoutMs: PATIENT_MS });
} else if (values.account) {
  store = storeFor(values.account, { timeoutMs: PATIENT_MS });
} else {
  process.env.KNOWZ_OPENBOT_DIR = folder;
  const { done } = await begin(values.embeddings && values.model ? { embeddings: { url: values.embeddings, model: values.model } } : {});
  store = storeFor(await done);
}

const vault = await store.createVault(`openbot-compare-${Date.now().toString(36)}`, "Automatic test");
const ids: string[] = [];
const saves: number[] = [];
for (const [text] of FACTS) {
  const started = performance.now();
  ids.push(await store.createItem(vault.id, text, text));
  saves.push(performance.now() - started);
}
const ready = performance.now();
while (!(await store.semanticSearch(vault.id, FACTS.at(-1)![2], LIMIT)).complete && !store.lacks.includes("meaning") && performance.now() - ready < INDEX_MS) {
  await new Promise((resolve) => setTimeout(resolve, 2_000));
}
const indexed = performance.now() - ready;

const searches: number[] = [];
const kinds = { near: 1, far: 2 } as const;
const found: Record<string, { first: number; five: number }> = {};
for (const [kind, column] of Object.entries(kinds)) {
  const places: number[] = [];
  for (const [index, fact] of FACTS.entries()) {
    const started = performance.now();
    const [meaning, words] = await Promise.all([store.semanticSearch(vault.id, fact[column], LIMIT), store.wordSearch(vault.id, fact[column], LIMIT)]);
    searches.push(performance.now() - started);
    places.push([...new Set([...meaning.hits, ...words].map(({ id }) => id))].indexOf(ids[index]!));
  }
  found[kind] = { first: places.filter((place) => place === 0).length, five: places.filter((place) => place >= 0 && place < LIMIT).length };
}
if (!store.lacks.includes("forget")) for (const id of ids) await store.deleteItem(id);
rmSync(folder, { recursive: true, force: true });

const middle = (times: number[]) => Math.round([...times].sort((one, other) => one - other)[Math.floor(times.length / 2)]!);
const result = { name: values.name, server: values.server, plugin: VERSION, node: process.version, date: new Date().toISOString(), facts: FACTS.length, ...found, saveMs: middle(saves), readyMs: Math.round(indexed), searchMs: middle(searches) };
writeFileSync(new URL(`../docs/route-results/search-${values.name}.json`, import.meta.url), `${JSON.stringify(result, null, 2)}\n`);
console.log(result);
