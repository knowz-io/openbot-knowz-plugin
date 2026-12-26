import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { type Processing, type Steps, stepsFor, USUAL } from "../../src/config.ts";
import { checkedApiUrl, type KnowzSignIn } from "../../src/credentials.ts";
import { KnowzApi } from "../../src/knowz-api.ts";
import { settled } from "../../src/memory.ts";
import { processNotes } from "../../src/process.ts";
import { startAdapter } from "../helpers.ts";

/** What Knowz makes from a memory, on a real server. The account needs a Knowz plan with AI. See docs/testing.md. */
const { KNOWZ_TEST_API_URL: apiUrl, KNOWZ_TEST_API_KEY: key } = process.env;
const options = { skip: apiUrl && key ? false : "Set KNOWZ_TEST_API_URL and KNOWZ_TEST_API_KEY", timeout: 120_000 };

const ALL: Processing = { index: true, summary: true, summaryFrom: 0, graph: true };
const NONE: Processing = { ...USUAL, index: false };
const stepsOf = ({ index, summary, graph }: Processing): Steps => ({ index, summary, graph });
const FACT = "Ingrid Halvorsen of Nordlys Shipping said that the harbour crane in Bergen is repaired. Tomasz Zielinski pays the invoice of 4200 euro this month.";

function connect() {
  const signIn: KnowzSignIn = { apiUrl: checkedApiUrl(apiUrl!), key: key! };
  const api = new KnowzApi({ signIn: () => signIn });
  const read = async (path: string) => ((await (await fetch(new URL(`/api/v1/knowledge/${path}`, apiUrl), { headers: { "X-Api-Key": key! } })).json()) as { data: any }).data;
  /** What a note has, after Knowz worked on it. */
  const made = async (id: string): Promise<Steps> => {
    const [note, found] = await Promise.all([read(id), read(`${id}/entities`)]);
    return { index: note.isIndexed === true, summary: Boolean(note.aiSummary), graph: found.persons.length + found.locations.length + found.customEntities.length > 0 };
  };
  /** Waits until a note has what is asked for. Without that, it returns what the note has after some time. */
  const settledAs = async (id: string, wanted: Steps): Promise<Steps> => {
    let now = await made(id);
    for (let attempt = 0; attempt < 110 && JSON.stringify(now) !== JSON.stringify(wanted); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      now = await made(id);
    }
    return now;
  };
  const vault = async (name: string) => (await api.createVault(`openbot-live-${randomUUID().slice(0, 8)}-${name}`, "Automatic test")).id;
  return { api, signIn, read, made, settledAs, vault };
}

test("Knowz makes from a new memory what its vault asks for, and nothing else", options, async (t) => {
  const { api, signIn, read, made, settledAs, vault } = connect();
  const [alpha, beta, team] = await Promise.all([vault("usual"), vault("none"), vault("all")]);
  const adapter = await startAdapter(t, { vaults: { alpha: alpha!, beta: beta!, team: team! }, signIn: () => signIn });
  adapter.config.vaults[1]!.processing = { ...NONE };
  adapter.config.vaults[2]!.processing = { ...ALL };
  adapter.save();
  const tool = (who: "alpha" | "beta", name: string, args: Record<string, unknown>) => adapter.call(adapter.keys[who], "/tools", `knowz_memory_${name}`, args);
  const save = async (who: "alpha" | "beta", vault: string) => (await tool(who, "save", { content: FACT, vault })).json.id as string;
  const [usual, none, all] = await Promise.all([save("alpha", "alpha-home"), save("beta", "beta-home"), save("alpha", "team")]);
  const title = (await read(all!)).title;
  assert.deepEqual(await settledAs(all!, stepsOf(ALL)), stepsOf(ALL));
  // The names that a search follows. Knowz links a person only when it is sure who that is, and still says the name.
  assert.deepEqual((await api.namesIn(all!)).filter((name) => /^(Ingrid Halvorsen|Tomasz Zielinski|Bergen)$/u.test(name)).sort(), ["Bergen", "Ingrid Halvorsen", "Tomasz Zielinski"]);
  assert.deepEqual(await settledAs(usual!, stepsOf(USUAL)), stepsOf(USUAL));
  assert.deepEqual(await made(none!), stepsOf(NONE));
  // Knowz keeps the title of the plugin, which finds equal memories by it.
  assert.equal((await read(all!)).title, title);
  // Without the index, the words still find it.
  const found = await tool("beta", "search", { query: "harbour crane Bergen" });
  assert.equal(found.json.memories[0]?.id, none);

  // A correction keeps the steps, and a move to a vault with more steps adds them.
  assert.equal((await tool("alpha", "correct", { id: all, old: "4200 euro", content: "4900 euro" })).isError, false);
  for (let attempt = 0; attempt < 40 && !/4[.,]?900/u.test((await read(all!)).aiSummary ?? ""); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 1_000));
  assert.match((await read(all!)).aiSummary, /4[.,]?900/u);
  assert.equal((await tool("alpha", "forget", { id: all })).isError, false);
  assert.equal((await tool("alpha", "move", { id: usual, vault: "team" })).isError, false);
  assert.deepEqual(await settledAs(usual!, stepsOf(ALL)), stepsOf(ALL));
});

test("memories that are there already get the same, and a note of a person does not", options, async () => {
  const { api, made, settledAs, vault } = connect();
  const vaultId = await vault("process");
  const ids = await Promise.all([api.createItem(vaultId, "The crane", FACT), api.createItem(vaultId, "The crane, again", FACT, undefined, NONE)]);
  const reply = await fetch(new URL("/api/v1/knowledge", apiUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Api-Key": key! },
    body: JSON.stringify({ title: "Of a person", content: FACT, vaultId, type: "Note", enrichment: false }),
  });
  const person = ((await reply.json()) as { data: { id: string } }).data.id;
  assert.deepEqual((await api.listOwn(vaultId)).sort(), [...ids].sort());
  assert.deepEqual([(await api.getItem(ids[0]!))?.own, (await api.getItem(person))?.own], [true, false]);
  const result = await processNotes(api, await api.listOwn(vaultId), ALL, () => undefined);
  assert.deepEqual(result, { done: 2, failed: [] });
  assert.deepEqual(await Promise.all(ids.map((id) => settledAs(id, stepsOf(ALL)))), [stepsOf(ALL), stepsOf(ALL)]);
  assert.equal((await made(person)).summary, false);
});

test("a memory below the length of its vault gets no summary, and one above it does", options, async () => {
  const { api, settledAs, vault } = connect();
  const vaultId = await vault("length");
  const from: Processing = { ...ALL, summaryFrom: FACT.length + 1 };
  const long = `${FACT} The crane works again since Monday.`;
  const [short, enough] = await Promise.all([FACT, long].map((text) => api.createItem(vaultId, text, text, undefined, stepsFor(from, text))));
  assert.deepEqual(await settledAs(enough!, stepsOf(ALL)), stepsOf(ALL));
  assert.deepEqual(await settledAs(short!, { ...stepsOf(ALL), summary: false }), { index: true, summary: false, graph: true });
  // It grows over the length, so it gets the summary with the new text.
  await settled(() => api.updateItem(short!, { content: `${long} It lifts nine tons.`, changeReason: "Test" }, stepsFor(from, long), true));
  assert.deepEqual(await settledAs(short!, stepsOf(ALL)), stepsOf(ALL));
});
