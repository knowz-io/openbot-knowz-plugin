import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { type Processing, USUAL } from "../../src/config.ts";
import { checkedApiUrl, type KnowzSignIn } from "../../src/credentials.ts";
import { KnowzApi } from "../../src/knowz-api.ts";
import { processNotes } from "../../src/process.ts";
import { startAdapter } from "../helpers.ts";

/** What Knowz makes from a memory, on a real server. The account needs a Knowz plan with AI. See docs/testing.md. */
const { KNOWZ_TEST_API_URL: apiUrl, KNOWZ_TEST_API_KEY: key } = process.env;
const options = { skip: apiUrl && key ? false : "Set KNOWZ_TEST_API_URL and KNOWZ_TEST_API_KEY", timeout: 120_000 };

const ALL: Processing = { index: true, summary: true, graph: true };
const NONE: Processing = { index: false, summary: false, graph: false };
const FACT = "Ingrid Halvorsen of Nordlys Shipping said that the harbour crane in Bergen is repaired. Tomasz Zielinski pays the invoice of 4200 euro this month.";

function connect() {
  const signIn: KnowzSignIn = { apiUrl: checkedApiUrl(apiUrl!), key: key! };
  const api = new KnowzApi({ signIn: () => signIn });
  const read = async (path: string) => ((await (await fetch(new URL(`/api/v1/knowledge/${path}`, apiUrl), { headers: { "X-Api-Key": key! } })).json()) as { data: any }).data;
  /** What a note has, after Knowz worked on it. */
  const made = async (id: string): Promise<Processing> => {
    const [note, found] = await Promise.all([read(id), read(`${id}/entities`)]);
    return { index: note.isIndexed === true, summary: Boolean(note.aiSummary), graph: found.persons.length + found.locations.length + found.customEntities.length > 0 };
  };
  /** Waits until a note has what is asked for. Without that, it returns what the note has after some time. */
  const settledAs = async (id: string, wanted: Processing): Promise<Processing> => {
    let now = await made(id);
    for (let attempt = 0; attempt < 50 && JSON.stringify(now) !== JSON.stringify(wanted); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      now = await made(id);
    }
    return now;
  };
  const vault = async (name: string) => (await api.createVault(`openbot-live-${randomUUID().slice(0, 8)}-${name}`, "Automatic test")).id;
  return { api, signIn, read, made, settledAs, vault };
}

test("Knowz makes from a new memory what its vault asks for, and nothing else", options, async (t) => {
  const { signIn, read, made, settledAs, vault } = connect();
  const [alpha, beta, team] = await Promise.all([vault("usual"), vault("none"), vault("all")]);
  const adapter = await startAdapter(t, { vaults: { alpha: alpha!, beta: beta!, team: team! }, signIn: () => signIn });
  adapter.config.vaults[1]!.processing = { ...NONE };
  adapter.config.vaults[2]!.processing = { ...ALL };
  adapter.save();
  const tool = (who: "alpha" | "beta", name: string, args: Record<string, unknown>) => adapter.call(adapter.keys[who], "/tools", `knowz_memory_${name}`, args);
  const save = async (who: "alpha" | "beta", vault: string) => (await tool(who, "save", { content: FACT, vault })).json.id as string;
  const [usual, none, all] = await Promise.all([save("alpha", "alpha-home"), save("beta", "beta-home"), save("alpha", "team")]);
  const title = (await read(all!)).title;
  assert.deepEqual(await settledAs(all!, ALL), ALL);
  assert.deepEqual(await settledAs(usual!, USUAL), USUAL);
  assert.deepEqual(await made(none!), NONE);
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
  assert.deepEqual(await settledAs(usual!, ALL), ALL);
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
  assert.deepEqual(await Promise.all(ids.map((id) => settledAs(id, ALL))), [ALL, ALL]);
  assert.equal((await made(person)).summary, false);
});
