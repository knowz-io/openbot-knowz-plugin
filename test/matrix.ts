import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { after, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { accessOf } from "../src/scopes.ts";
import type { Route } from "../src/credentials.ts";
import type { MemoryStore } from "../src/store.ts";
import { Sync } from "../src/sync.ts";
import { VERSION } from "../src/tools.ts";
import { startAdapter, type TestAdapter, testVault, type ToolAnswer, type TestVaults, texts } from "./helpers.ts";

/**
 * One list of tests for every way to a store. Each row goes through the tools that an agent calls. It ends as
 * "pass", as "cannot" when the store lacks it and the answer says so clearly, or as "not tested here".
 * With ROUTE_RESULTS=1, the results go to docs/route-results.
 */
export interface RouteUnderTest {
  route: Route;
  /** "stand-in" for a small server in the test, "live" for a real one. A file on this computer is always live. */
  level: "stand-in" | "live";
  /** Another file for one more run of the same route, such as "with-model". */
  variant?: string;
  server?: string;
  /** What proves search by meaning: a real model, a stand-in that only finds words, or nothing. */
  meaning: "real" | "stand-in" | "none";
  setUp(t: TestContext): Promise<{
    /** A new client of the account "test". The account "other" is a second account, for a move out. */
    open: (profile: "test" | "other") => MemoryStore;
    /** Four empty vaults of the account "test". */
    vaults: TestVaults & { rules: string };
    /** An empty vault of the account "other". */
    abroad: string;
    /** How many requests went out until now. */
    requests?: () => number;
    /** The next save is done, and its answer is lost. */
    loseNextAnswer?: () => void;
    /** From now on the store refuses the sign-in. */
    endSignIn?: () => void;
    /** From now on nothing answers. */
    cutNetwork?: () => void;
    /** A client whose sign-in is limited to `vaults.team` by the server. */
    openLimited?: () => MemoryStore;
  }>;
}

type Outcome = "pass" | "cannot" | "not tested here" | "fail";
interface Row {
  row: string;
  result: Outcome;
  ms: number;
  requests: number | null;
  note?: string;
}

export function testRoute(name: string, route: RouteUnderTest, skip: string | false = false): void {
  test(name, { skip, timeout: 300_000 }, async (t) => {
    const setup = await route.setUp(t);
    const { open, vaults, abroad } = setup;
    const store = open("test");
    const adapter = await startAdapter(t, { vaults, open: (profile) => open(profile as "test" | "other") });
    adapter.config.vaults.push(testVault("rules", vaults.rules, { protected: true }), testVault("abroad", abroad, { profile: "other" }));
    adapter.config.agents[0]!.also.push({ vault: "rules", write: false }, { vault: "abroad", write: true });
    adapter.save();
    const [alpha, beta] = [agent(adapter, "alpha"), agent(adapter, "beta")];
    const lacks = (ability: "meaning" | "forget" | "origins") => store.lacks.includes(ability);

    const rows: Row[] = [];
    const row = async (title: string, run: () => Promise<{ result?: Outcome; note?: string } | void>) => {
      await t.test(title, async () => {
        const [started, before] = [performance.now(), setup.requests?.() ?? 0];
        const add = (result: Outcome, note?: string) =>
          rows.push({ row: title, result, ms: Math.round(performance.now() - started), requests: setup.requests ? setup.requests() - before : null, ...(note && { note }) });
        try {
          const { result = "pass", note } = (await run()) ?? {};
          add(result, note);
        } catch (error) {
          add("fail", error instanceof Error ? error.message.split("\n")[0] : "");
          throw error;
        }
      });
    };
    const untested = (note: string) => ({ result: "not tested here" as const, note });
    after(() => write(route, rows));

    await row("Save, then find and read it", async () => {
      const saved = ok(await alpha.retain("Marisol keeps the spare key under the blue flowerpot."));
      assert.equal(saved.json.status, "saved");
      const found = await until(() => alpha.recall("spare key flowerpot"), (answer) => texts(answer).some((text) => text.includes("blue flowerpot")));
      assert.ok(found.json.memories.some((memory: { id: string }) => memory.id === saved.json.id));
      assert.match(ok(await alpha.manage("read", { id: saved.json.id })).text, /blue flowerpot/u);
    });

    await row("Save the same text again: one note", async () => {
      const text = "The printer on the second floor needs A3 paper.";
      const [first, second] = [ok(await alpha.retain(text)), ok(await alpha.retain(text))];
      assert.match(second.json.status, /already saved/u);
      assert.equal(second.json.id, first.json.id);
    });

    await row("Two agents save the same text at the same moment: one note", async () => {
      const text = "The team meets in the glass room on Mondays.";
      const answers = await Promise.all([1, 2, 3].map(() => alpha.manage("save", { content: text, vault: "team" })));
      assert.equal(new Set(answers.map((answer) => ok(answer).json.id)).size, 1);
    });

    await row("Search by a word that is only at the end of a long text", async () => {
      const text = `The workshop shelf holds, from left to right, ${"screws of all sizes, ".repeat(8)}and at the very end a quokka figurine.`;
      const { id } = ok(await alpha.retain(text)).json;
      const found = await until(() => alpha.recall("quokka"), (answer) => answer.json.memories.some((memory: { id: string }) => memory.id === id));
      assert.ok(found.json.memories.some((memory: { id: string }) => memory.id === id), "not found");
    });

    await row("Search by meaning, with other words", async () => {
      ok(await alpha.retain("The harbor ferry leaves at a quarter past nine."));
      const ask = () => alpha.recall("When does the boat depart?");
      const finds = (answer: ToolAnswer) => texts(answer).some((text) => text.includes("ferry"));
      if (route.meaning === "none") {
        const answer = ok(await ask());
        assert.ok(lacks("meaning"));
        assert.deepEqual(answer.json.by_words_only.includes("alpha-home"), true);
        assert.match(answer.json.hint, /other words/u);
        return { result: "cannot", note: "The answer says that the vault is searched by words only." };
      }
      if (route.meaning === "stand-in") {
        assert.equal(ok(await ask()).json.by_words_only, undefined);
        return untested("The stand-in only finds words.");
      }
      assert.ok(finds(await until(ask, finds)), "not found by meaning");
    });

    await row("Correct a short note, and one part of a long note", async () => {
      const { id } = ok(await alpha.retain("The gym opens at six.")).json;
      ok(await alpha.manage("correct", { id, content: "The gym opens at seven." }));
      assert.equal((await store.getItem(id))?.content, "The gym opens at seven.");
      const long = `# Handbook\n\n${"A line about the office.\n".repeat(120)}\nThe door code changes in March.\n`;
      const note = await store.createItem(vaults.team, "Handbook", long);
      ok(await alpha.manage("correct", { id: note, old_text: "changes in March", content: "changes in April" }));
      const item = await store.getItem(note);
      assert.equal(item?.title, "Handbook");
      assert.match(item.content, /The door code changes in April\./u);
      assert.equal(item.content.split("A line about the office.").length, 121);
    });

    await row("Forget, and it is gone", async () => {
      const { id } = ok(await alpha.retain("The old alarm code is written on the calendar.")).json;
      const answer = await alpha.manage("forget", { id });
      if (lacks("forget")) {
        refused(answer);
        assert.ok(await store.getItem(id));
        return { result: "cannot", note: "Refused, and the note is still there." };
      }
      ok(answer);
      assert.equal(await store.getItem(id), null);
      assert.ok(!texts(await alpha.recall("old alarm code calendar")).some((text) => text.includes("alarm code")));
    });

    await row("Move to another vault of the account", async () => {
      const { id } = ok(await alpha.retain("The release checklist has twelve points.")).json;
      const moved = ok(await alpha.manage("move", { id, vault: "team" }));
      assert.equal(moved.json.memory.vault, "team");
      assert.equal((await store.getItem(moved.json.memory.id))?.vaultId.toLowerCase(), vaults.team.toLowerCase());
    });

    await row("Move to a vault of another account, and back", async () => {
      const text = "The landlord answers only by letter.";
      const { id } = ok(await alpha.retain(text)).json;
      const out = await alpha.manage("move", { id, vault: "abroad" });
      const other = open("other");
      if (lacks("forget")) {
        refused(out);
        assert.ok(await store.getItem(id));
        assert.equal((await other.listItems(abroad, 1, 10)).total, 0);
        const foreign = ok(await alpha.manage("save", { content: "The bakery closes in August.", vault: "abroad" })).json.id;
        assert.equal(ok(await alpha.manage("move", { id: foreign, vault: "alpha-home" })).json.memory.vault, "alpha-home");
        assert.equal(await other.getItem(foreign), null);
        return { result: "cannot", note: "A move out is refused before anything is saved. A move in works." };
      }
      const there = ok(out).json.memory.id;
      assert.equal(await store.getItem(id), null);
      assert.equal((await other.getItem(there))?.content, text);
      const back = ok(await alpha.manage("move", { id: there, vault: "alpha-home" })).json.memory.id;
      assert.equal(await other.getItem(there), null);
      assert.equal((await store.getItem(back))?.content, text);
    });

    await row("List: the newest first, with the total", async () => {
      const facts = ["one", "two", "three"].map((word) => `Fact number ${word} about the garden.`);
      for (const fact of facts) {
        ok(await beta.retain(fact));
        await pause(route.level === "live" && route.route !== "local" ? 1_100 : 5);
      }
      const { json } = ok(await beta.manage("list", {}));
      assert.equal(json.total, 3);
      assert.deepEqual(texts(ok(await beta.manage("list", {}))), facts.toReversed());
    });

    await row("Protected vault: reading works, and every change is refused", async () => {
      const id = await store.createItem(vaults.rules, "House rule", "House rule: shoes stay at the door.");
      assert.match(ok(await alpha.manage("read", { id })).text, /shoes stay/u);
      for (const answer of [
        await alpha.manage("correct", { id, content: "House rule: none." }),
        await alpha.manage("forget", { id }),
        await alpha.manage("move", { id, vault: "team" }),
      ]) assert.equal(answer.isError, true);
      assert.equal((await store.getItem(id))?.content, "House rule: shoes stay at the door.");
    });

    await row("Private to one agent: another agent does not see it", async () => {
      const { id } = ok(await alpha.retain("The surprise party is on the ninth.")).json;
      await until(() => alpha.recall("surprise party"), (answer) => answer.json.memories.length > 0);
      assert.ok(!texts(await beta.recall("surprise party")).some((text) => text.includes("surprise")));
      for (const tool of ["read", "forget"]) assert.match((await beta.manage(tool, { id })).text, /no memory with this ID/u);
      assert.equal((await beta.manage("correct", { id, content: "x" })).isError, true);
    });

    await row("Bring old memories of OpenBot twice: no second copy", async () => {
      const scope = accessOf(adapter.config, adapter.config.agents[0]!).scopes[0];
      const origin = { id: `old-${Date.now()}`, writtenAt: "2026-02-03T10:00:00.000Z" };
      const copy = () => adapter.memory.copyIn(scope, "The violin teacher moved to Lisbon.", origin);
      if (lacks("origins")) {
        await assert.rejects(copy(), /Old memories cannot go to.*Nothing was changed/u);
        return { result: "cannot", note: "Refused before the first one." };
      }
      const first = await copy();
      assert.equal(first.created, true);
      // It stays one also after somebody corrected it.
      ok(await alpha.manage("correct", { id: first.memory.id, content: "The violin teacher moved to Porto." }));
      const again = await copy();
      assert.deepEqual([again.created, again.memory.id], [false, first.memory.id]);
      assert.ok((await new Sync(adapter.memory).preview(adapter.config, [])).length === 0);
    });

    await row("Sign-in limited to one vault: the server refuses the others", async () => {
      if (!setup.openLimited) return untested(route.route === "local" ? "There is no sign-in." : "This run has no such sign-in.");
      const limited = setup.openLimited();
      const id = await limited.createItem(vaults.team, "Limited", "Saved with a limited sign-in.");
      assert.equal((await limited.getItem(id))?.content, "Saved with a limited sign-in.");
      await assert.rejects(limited.createItem(vaults.alpha, "Outside", "Outside."), { name: "MemoryError" });
      await assert.rejects(limited.createVault("Outside", ""), /limited to some vaults/u);
    });

    await row("The answer to a save is lost: the same save again makes no second note", async () => {
      if (!setup.loseNextAnswer) return untested("This run cannot lose an answer.");
      const before = (await store.listItems(vaults.team, 1, 1)).total;
      setup.loseNextAnswer();
      const text = "The winter tires are at the garage on Mill Street.";
      const first = await alpha.manage("save", { content: text, vault: "team" });
      if (first.isError) assert.match(first.text, /^(?:NOT saved|The save is NOT confirmed)/u);
      ok(await alpha.manage("save", { content: text, vault: "team" }));
      assert.equal((await store.listItems(vaults.team, 1, 1)).total, before + 1);
    });

    await row("Without a network, a save fails and says so", async () => {
      if (!setup.cutNetwork) return untested(route.route === "local" ? "It needs no network." : "This run cannot cut the network.");
      setup.cutNetwork();
      assert.match((await alpha.retain("This must not be lost without a word.")).text, /^NOT saved/u);
      assert.equal((await alpha.recall("anything")).isError, true);
    });

    await row("The sign-in ended: the failure names the command", async () => {
      if (!setup.endSignIn) return untested(route.route === "local" ? "There is no sign-in." : "This run cannot end the sign-in.");
      setup.endSignIn();
      assert.match((await alpha.retain("This must not be lost without a word.")).text, /^NOT saved.*knowz-openbot account renew/u);
    });
  });
}

function agent({ keys, call }: TestAdapter, who: "alpha" | "beta") {
  const bank_id = `memory-agent-${who}`;
  return {
    retain: (content: string) => call(keys[who], "/mcp", "retain", { content, bank_id }),
    recall: (query: string) => call(keys[who], "/mcp", "recall", { query, bank_id }),
    manage: (tool: string, args: Record<string, unknown>) => call(keys[who], "/tools", `knowz_memory_${tool}`, args),
  };
}

function ok(answer: ToolAnswer): ToolAnswer {
  assert.equal(answer.isError, false, answer.text);
  return answer;
}

/** The store lacks it, so the answer must say what does not work, that nothing changed, and that a repeat does not help. */
function refused(answer: ToolAnswer): void {
  assert.equal(answer.isError, true);
  assert.match(answer.text, /Nothing was changed\..*Do not try again\./su);
}

/** A real server indexes a save a moment later. */
async function until(run: () => Promise<ToolAnswer>, done: (answer: ToolAnswer) => boolean): Promise<ToolAnswer> {
  let answer = ok(await run());
  for (let attempt = 0; attempt < 20 && !done(answer); attempt += 1) {
    await pause(1_000);
    answer = ok(await run());
  }
  return answer;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function write({ route, level, variant, server }: RouteUnderTest, rows: Row[]): void {
  if (process.env.ROUTE_RESULTS !== "1" || rows.length === 0) return;
  const folder = fileURLToPath(new URL("../docs/route-results/", import.meta.url));
  mkdirSync(folder, { recursive: true });
  const result = { route, level, ...(variant && { variant }), ...(server && { server }), plugin: VERSION, node: process.version, date: new Date().toISOString().slice(0, 10), rows };
  writeFileSync(`${folder}${[route, variant, level].filter(Boolean).join("-")}.json`, `${JSON.stringify(result, null, 2)}\n`);
}
