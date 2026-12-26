import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { Embeddings } from "../src/credentials.ts";
import { entryOf, forgetSignIn, routeOf } from "../src/credentials.ts";
import { piecesOf } from "../src/embeddings.ts";
import { KnowzApi } from "../src/knowz-api.ts";
import { newSettingsLink } from "../src/settings.ts";
import { storeFor } from "../src/store.ts";
import { begin, checkEmbeddings, localFile, LocalStore } from "../src/store-local.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { FakeModel } from "./fake-model.ts";
import { callTool, startAdapter, testVault, texts } from "./helpers.ts";
import { CLI, freePort, writeSignIn } from "./sign-in.ts";

function folder(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "knowz-openbot-local-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  Object.assign(process.env, { KNOWZ_CONFIG_DIR: directory, KNOWZ_OPENBOT_DIR: join(directory, "openbot-memory"), KNOWZ_FORCE_FILE_KEYSTORE: "1" });
  return directory;
}

/** A new account with one vault. */
async function setUp(t: TestContext, embeddings?: () => Embeddings | undefined, modelMs?: number) {
  folder(t);
  const file = localFile(await (await begin({})).done);
  const store = new LocalStore(file, embeddings, modelMs);
  const { id: vault } = await store.createVault("Home", "Everything at home");
  const save = (content: string, title = content.slice(0, 120)) => store.createItem(vault, title, content);
  const find = async (words: string, limit = 5) => (await store.wordSearch(vault, words, limit)).map((hit) => hit.start);
  const ask = async (query: string, limit = 3) => {
    const { hits, complete } = await store.semanticSearch(vault, query, limit);
    return { found: hits.map((hit) => hit.start), complete };
  };
  return { file, store, vault, save, find, ask };
}

async function withModel(t: TestContext, modelMs?: number) {
  const model = new FakeModel();
  const embeddings = { url: await model.start(), model: "one" };
  t.after(() => model.stop());
  return { model, embeddings, ...(await setUp(t, () => embeddings, modelMs)) };
}

/** Everything that is on the disk of an account: the database and the files next to it. */
function bytesOf(file: string): string {
  return readdirSync(dirname(file)).map((name) => readFileSync(join(dirname(file), name)).toString("latin1")).join("\n");
}

/** Asks SQLite itself if the tables and the word index still belong together. */
function assertWhole(file: string): void {
  const db = new DatabaseSync(file);
  try {
    assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
    db.exec("INSERT INTO words (words, rank) VALUES ('integrity-check', 1)");
  } finally {
    db.close();
  }
}

/** Runs a script with the store of this source in a process of its own, with a limit for the size of a file when `blocks` is there. */
function child(script: string, [file, vault, ...more]: string[], blocks?: number) {
  const source = `import { LocalStore } from ${JSON.stringify(new URL("../src/store-local.ts", import.meta.url).href)};\nconst [file, vault, ...more] = process.argv.slice(1);\nconst store = new LocalStore(file);\n${script}`;
  const limit = blocks === undefined ? "" : `ulimit -f ${blocks}; `;
  const started = spawn("/bin/sh", ["-c", `${limit}exec "$0" "$@"`, process.execPath, "--input-type=module", "-e", source, file!, vault!, ...more]);
  let out = "";
  started.stdout.on("data", (chunk) => (out += chunk));
  started.stderr.on("data", (chunk) => (out += chunk));
  const ended = new Promise<{ code: number | null; out: string }>((resolve) => started.on("close", (code) => resolve({ code, out })));
  return { process: started, ended };
}

// ---------------------------------------------------------------- The account and its file

test("an account is ready at once, and its file is readable only by its owner", async (t) => {
  folder(t);
  const signIn = await begin({});
  assert.deepEqual([signIn.page, signIn.code, await signIn.done], ["", "", "local"]);
  signIn.cancel();
  assert.equal(await (await begin({})).done, "local-2");
  assert.deepEqual([routeOf("local"), Object.keys(entryOf("local"))], ["local", ["made", "route"]]);
  const file = localFile("local");
  assert.equal(file, join(process.env.KNOWZ_OPENBOT_DIR!, "local", "local.db"));
  const store = storeFor("local");
  assert.deepEqual([store.route, store.lacks], ["local", ["processing", "meaning"]]);
  assert.deepEqual(await store.account(), { workspace: "This computer", email: "" });
  await storeFor("local-2").account();
  const { id } = await store.createVault("Home", "");
  await store.createItem(id, "a", "a");
  assert.deepEqual(readdirSync(dirname(file)).sort(), ["local-2.db", "local-2.db-shm", "local-2.db-wal", "local.db", "local.db-shm", "local.db-wal"]);
  for (const name of readdirSync(dirname(file))) assert.equal(statSync(join(dirname(file), name)).mode & 0o777, 0o600, name);
  assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
});

test("a name that the Knowz command line uses is left alone", async (t) => {
  const directory = folder(t);
  writeSignIn(directory, "local", "https://api.knowz.io", "ukz_test");
  assert.equal(await (await begin({})).done, "local-2");
  assert.equal(routeOf("local"), "api");
});

test("a removed account leaves its file, and the next one with that name has the memories again", async (t) => {
  const { file, save, vault } = await setUp(t);
  await save("The cellar key is in the drawer.");
  forgetSignIn("local");
  assert.throws(() => entryOf("local"), /no Knowz profile "local"/u);
  assert.equal(existsSync(file), true);
  assert.equal(await (await begin({})).done, "local");
  assert.deepEqual((await storeFor("local").wordSearch(vault, "cellar", 5)).map((hit) => hit.start), ["The cellar key is in the drawer."]);
});

test("vaults and notes", async (t) => {
  const { store, vault, save } = await setUp(t);
  assert.deepEqual(await store.getVault(vault.toUpperCase()), { id: vault, name: "Home", description: "Everything at home", parentId: null, canRead: true, canWrite: true, notes: 0 });
  await assert.rejects(store.createVault("HOME", ""), { kind: "invalid", message: /a vault "HOME" already/u });
  const { id: work } = await store.createVault("Work", "");
  assert.deepEqual((await store.listVaults()).map(({ name, notes }) => [name, notes]), [["Home", 0], ["Work", 0]]);

  const nowhere = "00000000-0000-4000-8000-000000000000";
  await assert.rejects(store.getVault(nowhere), { kind: "not-found" });
  await assert.rejects(store.createItem(nowhere, "a", "a"), { kind: "not-found", message: /no such vault/u });
  assert.equal(await store.getItem(nowhere), null);
  await assert.rejects(store.updateItem(nowhere, { content: "a", changeReason: "" }), { kind: "not-found" });

  const before = Date.now();
  const id = await save("Line one.\n\n  Line two, with \u201Cquotes\u201D and \u{1F511}.", "A title");
  const { updatedAt, ...item } = (await store.getItem(id.toUpperCase()))!;
  assert.deepEqual(item, { id, title: "A title", content: "Line one.\n\n  Line two, with \u201Cquotes\u201D and \u{1F511}.", vaultId: vault });
  assert.ok(Date.parse(updatedAt) >= before);
  await assert.rejects(store.updateItem(id, { vaultId: nowhere, changeReason: "" }), { kind: "not-found" });
  await store.updateItem(id, { vaultId: work.toUpperCase(), changeReason: "" });
  assert.deepEqual([(await store.getVault(vault)).notes, (await store.getVault(work)).notes], [0, 1]);
  assert.equal((await store.getItem(id))?.title, "A title");
  await store.deleteItem(id);
  await store.deleteItem(id);
  assert.equal(await store.getItem(id), null);

  for (const text of ["one", "two", "three"]) await save(text);
  const page = async (number: number) => (await store.listItems(vault, number, 2)).items.map((entry) => entry.title);
  assert.deepEqual([await page(1), await page(2), await page(3)], [["three", "two"], ["one"], []]);
  assert.equal((await store.listItems(vault, 3, 2)).total, 3);
});

test("a note keeps its origin, also after it was corrected and moved", async (t) => {
  const { store, vault, save } = await setUp(t);
  await save("Without an origin.");
  const origin = { id: "old-1", writtenAt: "2026-02-03T10:00:00.000Z" };
  const id = await store.createItem(vault, "Tea", "Green tea.", origin);
  assert.equal((await store.getItem(id))?.updatedAt, origin.writtenAt);
  const { id: work } = await store.createVault("Work", "");
  await store.updateItem(id, { content: "Black tea.", vaultId: work, changeReason: "" });
  assert.equal(await store.createItem(vault, "Tea", "Green tea.", origin), id);
  assert.equal((await store.getItem(id))?.content, "Black tea.");
  await store.createItem(vault, "b", "b", { ...origin, id: "old-2" });
  assert.deepEqual([...(await store.listOrigins()).keys()].sort(), ["old-1", "old-2"]);
  assert.deepEqual([...(await store.listOrigins("old-1"))], [["old-1", id]]);
  assert.equal((await store.listOrigins("old")).size, 0);
  await store.deleteItem(id);
  assert.equal((await store.listOrigins("old-1")).size, 0);
});

// ---------------------------------------------------------------- Search by words

test("word search: the same title first, then the notes with the most words", async (t) => {
  const { store, vault, save, find } = await setUp(t);
  for (const text of ["What the cat does when it is alone.", "The ferry to the island is white.", "The harbor ferry leaves at nine."]) await save(text);
  for (const what of ["door", "window", "roof", "gate"]) await save(`What the ${what} does when it rains.`);
  // One rare word says more than several small ones that many notes have.
  assert.deepEqual((await find("When does the harbor ferry leave?")).slice(0, 2), ["The harbor ferry leaves at nine.", "The ferry to the island is white."]);
  await save("A long text about something else.", "Ferry");
  assert.equal((await find("Ferry"))[0], "A long text about something else.");
  assert.deepEqual(await find("submarine"), []);
  assert.equal((await find("the", 2)).length, 2);

  await save("Das Caf\u00E9 in K\u00F6ln \u00F6ffnet um acht.");
  for (const words of ["CAFE", "cafe\u0301", "k\u00F6ln", "Koln", "KO\u0308LN"]) assert.match((await find(words))[0] ?? "", /^Das Caf/u, words);

  const { id: other } = await store.createVault("Other", "");
  await store.createItem(other, "secret", "The harbor ferry has a secret deck.");
  assert.ok(!(await find("secret deck harbor ferry")).some((text) => text.includes("secret")));
  assert.equal((await store.wordSearch(other, "harbor", 5)).length, 1);
  assert.deepEqual(await store.semanticSearch(vault, "submarine", 5), { hits: [], complete: false });
  assert.deepEqual((await store.semanticSearch(vault, "white ferry", 1)).hits.map((hit) => hit.start), ["The ferry to the island is white."]);
});

test("word search finds the new text after a correction, and not the old one", async (t) => {
  const { store, save, find } = await setUp(t);
  const id = await save("The meeting is on Tuesday.");
  await store.updateItem(id, { title: "The meeting is on Friday.", content: "The meeting is on Friday.", changeReason: "" });
  assert.deepEqual([await find("Tuesday"), await find("Friday")], [[], ["The meeting is on Friday."]]);
  await store.deleteItem(id);
  assert.deepEqual(await find("meeting Friday"), []);
});

test("no search text breaks the search or works as an operator", async (t) => {
  const { store, vault, save, find } = await setUp(t);
  await save("Plain apples.");
  await save("Plain pears, not apples.");
  assert.equal((await find("apples NOT pears")).length, 2);
  assert.equal((await find("title:apples")).length, 2);
  assert.equal((await find("pea*")).length, 0);
  const parts = ["\"", "'", "*", "(", ")", "^", ":", "-", "+", "{", "}", "AND", "OR", "NOT", "NEAR(", "\0", "\\", "%", "_", ";", "--", "\u0301", "\u{1F511}", "\uD83D", "\n", "apples", "content :", "\u65E5\u672C", ","];
  let seed = 7;
  const next = (limit: number) => (seed = (seed * 48_271) % 2_147_483_647) % limit;
  for (let round = 0; round < 400; round += 1) {
    const text = Array.from({ length: next(8) }, () => parts[next(parts.length)]).join(["", " "][next(2)]);
    await assert.doesNotReject(store.wordSearch(vault, text, 5), JSON.stringify(text));
  }
  assert.equal((await find("word ".repeat(3_000) + "apples")).length, 2);
});

// ---------------------------------------------------------------- More than one program, and accidents

test("two programs save at the same moment: nothing is lost, and an origin has one note", async (t) => {
  const { file, store, vault, find } = await setUp(t);
  const script = `
    while (Date.now() < Number(more[1])) {}
    const ids = [];
    for (let at = 0; at < 60; at += 1) {
      await store.createItem(vault, "", \`Note \${at} of \${more[0]}.\`);
      if (at < 25) ids.push(await store.createItem(vault, "", \`Old \${at}\`, { id: \`old-\${at}\`, writtenAt: "2026-02-03T10:00:00.000Z" }));
    }
    console.log(JSON.stringify(ids));`;
  const start = String(Date.now() + 1_500);
  const both = [child(script, [file, vault, "Anna", start]), child(script, [file, vault, "Bernd", start])].map(({ ended }) => ended);
  let searches = 0;
  const reading = setInterval(() => void find("note anna bernd").then(() => (searches += 1)), 5);
  const [anna, bernd] = await Promise.all(both);
  clearInterval(reading);
  assert.deepEqual([anna!.code, bernd!.code], [0, 0], anna!.out + bernd!.out);
  assert.ok(searches > 0);
  assert.deepEqual(JSON.parse(anna!.out), JSON.parse(bernd!.out), "both programs got the same note for each origin");
  assert.equal((await store.listItems(vault, 1, 1)).total, 2 * 60 + 25);
  assertWhole(file);
});

test("a program that is killed in the middle of a save leaves whole notes only", async (t) => {
  const { file, store, vault } = await setUp(t);
  // Long notes make a save take a while, so the kill comes in the middle of one.
  const script = `
    for (let at = 0; ; at += 1) {
      const id = await store.createItem(vault, "", Array.from({ length: 30_000 }, (_, word) => \`w\${at}x\${word % 977}\`).join(" ") + " end");
      process.stdout.write(id + "\\n");
    }`;
  let promised = 0;
  for (let round = 0; round < 5; round += 1) {
    const { process: program, ended } = child(script, [file, vault]);
    await new Promise((resolve) => program.stdout.once("data", resolve));
    await new Promise((resolve) => setTimeout(resolve, 20 + round * 23));
    program.kill("SIGKILL");
    const ids = (await ended).out.split("\n").filter((line) => /^[0-9a-f-]{36}$/u.test(line));
    promised += ids.length;
    for (const id of ids) assert.match((await store.getItem(id))?.content ?? "", / end$/u, "a save that was reported is there");
  }
  const { items, total } = await store.listItems(vault, 1, 1_000);
  assert.ok(total >= promised && total <= promised + 5, `${total} notes, ${promised} reported`);
  for (const { id } of items) assert.equal((await store.getItem(id))!.content.split(" ").length, 30_001);
  assertWhole(file);
});

test("a deleted or corrected text is not in the file any more, nor in the files next to it", async (t) => {
  const { store, model, embeddings, file, save, ask, vault } = await withModel(t);
  assert.ok(model && embeddings);
  const mark = (at: number) => `quokka${String.fromCharCode(97 + (at % 26))}${"abcdefghij"[Math.floor(at / 26) % 10]}${"klmnopqrst"[Math.floor(at / 260)]}zebra`;
  const ids: string[] = [];
  for (let at = 0; at < 300; at += 1) ids.push(await store.createItem(vault, `About ${mark(at)}`, `The parrot said ${mark(at)} ${"and more ".repeat(at % 40)}`, { id: `origin-${mark(at)}`, writtenAt: "2026-02-03T10:00:00.000Z" }));
  await ask("parrot");
  const vectors = () => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return Number(db.prepare("SELECT count(*) AS all_of_them FROM vectors").get()!.all_of_them);
    } finally {
      db.close();
    }
  };
  assert.equal(vectors(), 300);
  assert.ok([0, 1, 2].every((at) => bytesOf(file).includes(mark(at))), "the test looks at the right bytes");
  for (const [at, id] of ids.entries()) {
    if (at % 3 === 0) await store.deleteItem(id);
    if (at % 3 === 1) await store.updateItem(id, { title: "Changed", content: "Changed", changeReason: "" });
  }
  const bytes = bytesOf(file).toLowerCase();
  const left = (rest: number) => [...ids.keys()].filter((at) => at % 3 === rest && bytes.includes(mark(at)));
  // The origin of a corrected note stays, because it says that the memory was copied. Its text does not.
  const text = (at: number) => `said ${mark(at)}`;
  assert.deepEqual(left(0), [], "deleted");
  assert.deepEqual([...ids.keys()].filter((at) => at % 3 === 1 && (bytes.includes(text(at)) || bytes.includes(`about ${mark(at)}`))), [], "corrected");
  assert.equal(left(2).length, 100, "the others are there");
  assert.equal(vectors(), 100);
  assertWhole(file);
  await save("The last one.");
});

test("a deletion that cannot overwrite the text yet says so, and the next try ends it", async (t) => {
  const { store, file, save } = await setUp(t);
  const id = await save("The quokka is a secret.");
  // Another program reads, and so it holds the log of the database.
  const reader = new DatabaseSync(file, { readOnly: true });
  t.after(() => reader.isOpen && reader.close());
  reader.exec("BEGIN; SELECT count(*) FROM notes");
  await assert.rejects(store.deleteItem(id), { kind: "busy", message: /is deleted, but its old text could not be overwritten/u });
  assert.equal(await store.getItem(id), null);
  reader.exec("COMMIT");
  await store.deleteItem(id);
  assert.ok(!bytesOf(file).includes("quokka"));
});

test("the word index stays right after many random changes", async (t) => {
  const { store, vault, file, find } = await setUp(t);
  const words = "ferry harbor garden coffee violin printer".split(" ");
  let seed = 11;
  const next = (limit: number) => (seed = (seed * 48_271) % 2_147_483_647) % limit;
  const kept = new Map<string, string>();
  for (let round = 0; round < 1_200; round += 1) {
    const text = Array.from({ length: 1 + next(12) }, () => `${words[next(words.length)]}${next(40)}`).join(" ");
    const id = [...kept.keys()][next(kept.size + 1)];
    if (id === undefined || next(3) > 0) kept.set(await store.createItem(vault, text.slice(0, 20), text), text);
    else if (next(2) === 0) kept.set(id, (await store.updateItem(id, { content: text, title: "", changeReason: "" }), text));
    else kept.delete((await store.deleteItem(id), id));
  }
  for (const word of ["ferry1", "coffee39", "violin20"]) {
    const having = [...kept.values()].filter((text) => text.split(" ").includes(word)).sort();
    assert.deepEqual((await find(word, 10_000)).sort(), having, word);
  }
  assertWhole(file);
});

test("a file that is damaged, gone or from a newer version is an error, and never a new empty one", async (t) => {
  const { store, file, save, vault } = await setUp(t);
  for (let at = 0; at < 200; at += 1) await save(`Note ${at} ${"about the garden ".repeat(20)}`);
  const refuses = async (message: RegExp) => {
    const before = existsSync(file) ? readFileSync(file) : null;
    for (const call of [() => store.account(), () => store.listVaults(), () => store.createItem(vault, "a", "a")]) await assert.rejects(call, { name: "MemoryError", kind: "config", message });
    assert.deepEqual(existsSync(file) ? readFileSync(file) : null, before);
  };
  // The program puts everything in the one file when it ends, and this has the same effect.
  const db = new DatabaseSync(file);
  db.exec("PRAGMA wal_checkpoint (TRUNCATE)");
  db.close();
  const good = `${file}.good`;
  copyFileSync(file, good);
  /** A new file in the place of the old one, as a restored copy is. */
  const replace = (change: (path: string) => void) => {
    copyFileSync(good, `${file}.new`);
    change(`${file}.new`);
    for (const side of ["-wal", "-shm"]) rmSync(file + side, { force: true });
    renameSync(`${file}.new`, file);
  };

  replace((path) => writeFileSync(path, "This is a letter, and no database at all. ".repeat(200)));
  await refuses(/is damaged/u);
  replace((path) => truncateSync(path, 0));
  await refuses(/is damaged/u);
  replace((path) => {
    const newer = new DatabaseSync(path);
    newer.exec("PRAGMA user_version = 2");
    newer.close();
  });
  await refuses(/newer version of this program/u);
  rmSync(file);
  await refuses(/is gone.*account add --route local/u);
  // Also a new account does not hide it.
  forgetSignIn("local");
  writeFileSync(file, "");
  await assert.rejects(begin({}), { kind: "config", message: /is damaged/u });
  assert.throws(() => entryOf("local"));
  rmSync(file);

  // Damage in the middle is found by a look at the whole file.
  replace((path) => {
    const bytes = readFileSync(path);
    bytes.fill(0x5a, 40_960, 81_920);
    writeFileSync(path, bytes);
  });
  await assert.rejects(store.account(), { kind: "config", message: /is damaged/u });

  // With the good copy back, the same store works again without a restart.
  replace(() => undefined);
  assert.equal((await store.listItems(vault, 1, 1)).total, 200);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("a save that the disk does not take is an error, and so is a folder that cannot be made", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async (t) => {
  const { file, store, vault, save } = await setUp(t);
  const note = await save("Before the disk was full.");
  // A limit for the size of a file works like a full disk, for one process only.
  const script = `
    for (let at = 0; at < 1_000; at += 1) {
      const text = \`\${at} \${"The disk gets full. ".repeat(500)}\`;
      const id = await store.createItem(vault, "", text).catch((error) => console.log(error.name, error.kind, error.message));
      if (!id) break;
    }`;
  const { out } = await child(script, [file, vault], 1_000).ended;
  assert.match(out, /^MemoryError server .*Nothing was changed\.$/mu);
  assert.equal((await store.getItem(note))?.content, "Before the disk was full.");
  assertWhole(file);

  process.env.KNOWZ_OPENBOT_DIR = join(folder(t), "a-file");
  writeFileSync(process.env.KNOWZ_OPENBOT_DIR, "");
  await assert.rejects(begin({}), { name: "MemoryError", kind: "server", message: /could not read or write the file .*local\.db/u });
});

// ---------------------------------------------------------------- Search by meaning

test("search by meaning finds other words, also at the end of a long note", async (t) => {
  const { store, model, vault, save, ask } = await withModel(t);
  assert.deepEqual(store.lacks, ["processing"]);
  assert.deepEqual(await ask("When does the boat depart?"), { found: [], complete: true });
  assert.equal(model.texts.length, 0, "an empty vault needs no model");
  await save("The harbor ferry leaves at nine.");
  await save("The garden gate sticks.");
  const long = `${"A line about the office chairs. ".repeat(120)}\nThe physician comes on Mondays.`;
  await store.createItem(vault, "Handbook", long);
  assert.equal(model.texts.length, 0, "a save does not wait for the model");
  assert.equal((await ask("When does the boat depart?")).found[0], "The harbor ferry leaves at nine.");
  const doctor = await ask("doctor Mondays");
  assert.deepEqual([doctor.found[0], doctor.complete], [long, true]);
  assert.ok(model.texts.some((text) => text.startsWith("Handbook\n\n")), "a part has the title of its note");
  assert.ok(model.texts.every((text) => text.length <= 1_020));

  // Only the new question goes to the model, because the vectors are in the file.
  model.texts.length = 0;
  await ask("canine");
  assert.deepEqual(model.texts, ["canine"]);
});

test("without the model server, a save works and a search gives the words and says that it is not complete", async (t) => {
  const { store, model, embeddings, save, ask } = await withModel(t);
  await save("The garden gate sticks.");
  await model.stop();
  const id = await save("The harbor ferry leaves at nine.");
  assert.deepEqual(await ask("ferry"), { found: ["The harbor ferry leaves at nine."], complete: false });
  assert.deepEqual(await ask("boat"), { found: [], complete: false });
  assert.equal((await store.getItem(id))?.content, "The harbor ferry leaves at nine.");
  // The server is back, and the vectors come later.
  const again = new FakeModel();
  t.after(() => again.stop());
  await again.start(Number(new URL(embeddings.url).port));
  assert.deepEqual(await ask("boat", 1), { found: ["The harbor ferry leaves at nine."], complete: true });
});

test("a model server that hangs holds up a search only for a while, and a save not at all", async (t) => {
  const { model, save, ask } = await withModel(t, 300);
  await save("The harbor ferry leaves at nine.");
  model.act = "hang";
  const started = performance.now();
  await save("The garden gate sticks.");
  assert.ok(performance.now() - started < 250 + 5_000);
  assert.equal(model.texts.length, 0);
  assert.deepEqual(await ask("ferry"), { found: ["The harbor ferry leaves at nine."], complete: false });
  assert.ok(performance.now() - started < 8_000);
  // It answers the question, but is slow with the notes: the search does not wait for them, and they come in the background.
  model.act = "answer";
  model.before = () => new Promise((resolve) => setTimeout(resolve, model.texts.at(-1) === "boat" ? 0 : 900));
  assert.deepEqual(await ask("boat"), { found: [], complete: false });
  for (let round = 0; round < 40 && !(await ask("boat")).complete; round += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await ask("boat")).found[0], "The harbor ferry leaves at nine.");
});

test("vectors of two models are never mixed, also not of two with the same name", async (t) => {
  const { model, embeddings, save, ask, file } = await withModel(t);
  await save("The harbor ferry leaves at nine.");
  await save("The garden gate sticks.");
  await ask("boat");
  const kinds = () => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare("SELECT DISTINCT model, length(vector) / 4 AS size FROM vectors").all().map((row) => `${row.model} ${row.size}`);
    } finally {
      db.close();
    }
  };
  assert.deepEqual(kinds(), ["one 256"]);
  embeddings.model = "two";
  model.size = 100;
  assert.deepEqual([(await ask("boat", 1)).found, kinds()], [["The harbor ferry leaves at nine."], ["two 100"]]);
  model.size = 80;
  assert.deepEqual([(await ask("boat", 1)).found, kinds()], [["The harbor ferry leaves at nine."], ["two 80"]]);
});

test("one note that the model refuses does not keep the others out, and the answer says that something is missing", async (t) => {
  const { model, save, ask } = await withModel(t);
  await save("A text with \u{1F511} that this model does not take.");
  await save("The harbor ferry leaves at nine.");
  model.refuses = (text) => text.includes("\u{1F511}");
  assert.deepEqual(await ask("boat", 1), { found: ["The harbor ferry leaves at nine."], complete: false });
});

test("a note that changes while the model works gets no vector of its old text", async (t) => {
  const { store, model, save, ask } = await withModel(t);
  const id = await save("The harbor ferry leaves at nine.");
  const gone = await save("The canine sleeps.");
  model.before = async () => {
    if (!model.texts.at(-1)?.includes("sleeps")) return;
    model.before = () => undefined;
    await store.updateItem(id, { title: "", content: "The violin teacher moved.", changeReason: "" });
    await store.deleteItem(gone);
  };
  assert.deepEqual((await ask("boat", 1)).complete, false);
  assert.deepEqual(await ask("violin", 1), { found: ["The violin teacher moved."], complete: true });
});

test("only a model server on this computer is asked, and it cannot send the memories to another place", async (t) => {
  folder(t);
  for (const url of ["https://127.0.0.1:1/v1", "http://example.com/v1", "http://192.168.1.4:1234/v1", "http://127.0.0.1.example.com/v1", "http://localhost@example.com/v1", "http://me:secret@127.0.0.1/v1", "http://0.0.0.0:1234/v1", "file:///etc/hosts", "127.0.0.1:1234", ""]) {
    await assert.rejects(checkEmbeddings({ url, model: "one" }), { kind: "config", message: /must be on this computer/u }, url);
  }
  const model = new FakeModel();
  const url = await model.start();
  t.after(() => model.stop());
  for (const good of [url, `${url}/`, `${url}/embeddings`, url.replace("127.0.0.1", "localhost")]) await checkEmbeddings({ url: good, model: "one" });

  const elsewhere = new FakeModel();
  const other = await elsewhere.start();
  t.after(() => elsewhere.stop());
  const refused = async (message: RegExp) => assert.rejects(checkEmbeddings({ url, model: "one" }), { kind: "server", message });
  model.act = () => ({ status: 307, headers: { Location: `${other}/embeddings` } });
  await refused(/answered HTTP 307/u);
  assert.equal(elsewhere.texts.length, 0);
  model.act = () => ({ status: 404, body: { error: "secret internal detail" } });
  await refused(/^(?!.*secret).*HTTP 404 for the model "one".*\/v1\.$/u);
  for (const body of [null, "text", { data: [] }, { data: [null] }, { data: [{ index: 0, embedding: "AAAA" }] }, { data: [{ index: 0, embedding: [] }] }, { data: [{ index: 0, embedding: [1, null] }] }, { data: [{ index: 0, embedding: [0, 0] }] }]) {
    model.act = () => ({ status: 200, body });
    await refused(/no usable vector/u);
  }
  await model.stop();
  await assert.rejects(checkEmbeddings({ url, model: "one" }), { kind: "network", message: /No model server answers at http:\/\/127\.0\.0\.1:\d+\./u });
});

test("a proxy in the environment does not get the memories", async (t) => {
  folder(t);
  const model = new FakeModel();
  const url = await model.start();
  const seen: string[] = [];
  const proxy = createServer((request, response) => (seen.push(String(request.url)), response.end()));
  proxy.on("connect", (request, socket) => (seen.push(String(request.url)), socket.destroy()));
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => Promise.all([model.stop(), new Promise((resolve) => proxy.close(resolve))]));
  const script = `import { checkEmbeddings } from ${JSON.stringify(new URL("../src/embeddings.ts", import.meta.url).href)}; await checkEmbeddings({ url: process.argv[1], model: "one" }); console.log("asked");`;
  const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const program = spawn(process.execPath, ["--input-type=module", "-e", script, url], { env: { ...process.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: address, http_proxy: address, NO_PROXY: "", no_proxy: "" } });
  let out = "";
  program.stdout.on("data", (chunk) => (out += chunk));
  await new Promise((resolve) => program.on("close", resolve));
  assert.deepEqual([out.trim(), seen, model.texts.length], ["asked", [], 1]);
});

test("a long text is cut between words, and never inside a character", () => {
  assert.deepEqual(piecesOf("Short note", "Short note"), ["Short note"]);
  assert.deepEqual(piecesOf("The first words of\u2026", "The first words of a note."), ["The first words of a note."]);
  assert.deepEqual(piecesOf("Handbook", "Shoes off."), ["Handbook\n\nShoes off."]);
  assert.deepEqual(piecesOf("", ""), [""]);
  const text = "word ".repeat(900).trim();
  assert.equal(piecesOf("word", text).join(" "), text);
  const keys = piecesOf("", "\u{1F511}".repeat(1_500));
  assert.deepEqual([keys.length, keys.join("")], [2, "\u{1F511}".repeat(1_500)]);
});

// ---------------------------------------------------------------- Hybrid, and the commands

test("hybrid: without a connection to Knowz, the vault on this computer still saves and answers", async (t) => {
  const { store, vault } = await setUp(t);
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  t.after(() => knowz.stop());
  const vaults = { alpha: vault, beta: (await store.createVault("b", "")).id, team: (await store.createVault("t", "")).id };
  const adapter = await startAdapter(t, { vaults, open: (profile) => (profile === "test" ? store : new KnowzApi({ signIn: () => ({ apiUrl, key: knowz.key }) })) });
  adapter.config.vaults.push(testVault("abroad", knowz.addVault("abroad"), { profile: "other" }));
  adapter.config.agents[0]!.also.push({ vault: "abroad", write: true });
  adapter.save();
  const call = (tool: string, args: object, path = "/tools") => adapter.call(adapter.keys.alpha, path, tool, { ...args });
  knowz.faults.push({ match: "", times: Infinity, act: "drop-before" });

  const { id } = (await call("retain", { content: "The boiler was repaired in May." }, "/mcp")).json;
  const found = await call("knowz_memory_search", { query: "boiler", vaults: ["alpha-home", "abroad"] });
  assert.deepEqual(texts(found), ["The boiler was repaired in May."]);
  assert.equal(found.json.could_not_search[0].vault, "abroad");
  // A move that cannot be saved over there changes nothing here.
  assert.equal((await call("knowz_memory_move", { id, vault: "abroad" })).isError, true);
  assert.equal((await store.getItem(id))?.content, "The boiler was repaired in May.");
  const status = (await call("knowz_memory_status", {})).json.vaults;
  assert.deepEqual(status.map((entry: { vault: string; kept?: string }) => [entry.vault, entry.kept]), [["alpha-home", "in a file on this computer"], ["team", "in a file on this computer"], ["abroad", undefined]]);
});

test("the settings page makes such an account and a vault in it, and does not sign in to it again", async (t) => {
  const { store, vault } = await setUp(t);
  const adapter = await startAdapter(t, { vaults: { alpha: vault, beta: (await store.createVault("b", "")).id, team: (await store.createVault("t", "")).id }, open: (profile) => (profile === "test" ? store : storeFor(profile)) });
  const call = async (path: string, body: unknown, session = "") => {
    const headers = { "Content-Type": "application/json", Origin: adapter.address, Authorization: `Bearer ${session}` };
    const response = await fetch(`${adapter.address}/settings/api/${path}`, { method: body ? "POST" : "GET", headers, ...(body !== null && { body: JSON.stringify(body) }) });
    return { status: response.status, json: (await response.json()) as any };
  };
  const { session } = (await call("open", { ticket: newSettingsLink(1).split("#")[1] })).json;
  assert.equal((await call("sign-in", { route: "local" }, session)).json.page, "");
  let state = (await call("sign-in", null, session)).json;
  for (let round = 0; round < 50 && state.state === "waiting"; round += 1) state = (await call("sign-in", null, session)).json;
  assert.deepEqual(state.account, { profile: "local", label: "This computer", lacks: ["processing", "meaning"], vaults: [] });
  const made = await call("vaults", { profile: "local", title: "Recipes", description: "" }, session);
  assert.deepEqual([made.status, made.json.name, (await storeFor("local").listVaults()).length], [200, "Recipes", 1]);
  const again = await call("sign-in", { renew: "local" }, session);
  assert.deepEqual([again.status, /has no sign-in that can end/u.test(again.json.error)], [400, true]);
  assert.deepEqual(readdirSync(dirname(localFile("local"))).filter((name) => name.endsWith(".db")), ["local.db"]);
});

test("the commands: a setup with memories on this computer only, from the first account to uninstall", async (t) => {
  const home = folder(t);
  const directory = join(home, "openbot-memory");
  const model = new FakeModel();
  const url = await model.start();
  t.after(() => model.stop());
  const env = { ...process.env, HOME: home, KNOWZ_OPENBOT_SERVICE: "io.knowz.openbot-memory.test", KNOWZ_OPENBOT_APPLICATIONS: join(home, "Applications"), BROWSER: "none" };
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const program = spawn(process.execPath, [CLI, ...args], { env });
      let out = "";
      program.stdout.on("data", (chunk) => (out += chunk));
      program.stderr.on("data", (chunk) => (out += chunk));
      program.on("close", (code) => {
        assert.doesNotMatch(out, /ExperimentalWarning/u);
        resolve({ code, out });
      });
    });
  const file = join(directory, "local", "local.db");

  const refused = await run("account", "add", "--route", "local", "--embeddings", "http://example.com/v1", "--model", "one");
  assert.deepEqual([refused.code, existsSync(directory)], [1, false], refused.out);
  assert.match((await run("account", "add", "--route", "local")).out, new RegExp(`Added the account "local": memories in a file on this computer, ${file}\\nNobody makes a backup of it`, "u"));
  assert.match((await run("accounts")).out, /^local {2}This computer$/mu);

  const port = await freePort();
  const started = await run("start", "--manual", "--account", "local", "--port", port);
  assert.equal(started.code, 0, started.out);
  assert.match((await run("vault", "add", "family", "--account", "local", "--create", "Family", "--save", "Preferences and shopping")).out, /Added "family"\. Belongs here: Preferences and shopping/u);
  assert.match((await run("vault", "add", "again", "--account", "local", "--create", "Family")).out, /already has a vault "Family"/u);
  const key = /kob_\S+/u.exec((await run("agent", "add", "Shopper", "--main", "family", "--print-key")).out)![0];
  assert.match((await run("vaults")).out, /^This computer, --account local\n {2}\S+ {2}Family: Preferences and shopping$/mu);

  const server = spawn(process.execPath, [CLI, "serve"], { env });
  t.after(() => server.kill());
  await new Promise((resolve) => server.stdout.once("data", resolve));
  const byWords = await run("doctor");
  assert.equal(byWords.code, 0, byWords.out);
  assert.match(byWords.out, /ok {4}sign-in local: a file on this computer, without an account/u);
  assert.match(byWords.out, /ok {4}save and recall as Shopper: saved, found by words and deleted again/u);

  assert.match((await run("account", "set", "local", "--embeddings", url)).out, /go together/u);
  assert.match((await run("account", "set", "local", "--embeddings", url, "--model", "one")).out, /"local" searches by meaning now, with one\./u);
  const byMeaning = await run("doctor");
  assert.equal(byMeaning.code, 0, byMeaning.out);
  assert.match(byMeaning.out, /ok {4}save and recall as Shopper: saved, found by meaning and deleted again/u);
  // The running program uses the change without a restart.
  const ask = async (tool: string, args: object) => (await callTool(`http://127.0.0.1:${port}/mcp`, key, tool, { ...args })).json;
  await ask("retain", { content: "The harbor ferry leaves at nine." });
  const found = await ask("recall", { query: "When does the boat depart?" });
  assert.deepEqual([found.memories[0].text, found.by_words_only], ["The harbor ferry leaves at nine.", undefined]);
  await model.stop();
  const broken = await run("doctor", "--read-only");
  assert.deepEqual([broken.code, /FAIL {2}sign-in local: No model server answers at/u.test(broken.out)], [1, true], broken.out);
  assert.match((await run("account", "set", "local")).out, /searches by words now/u);
  assert.deepEqual((await ask("recall", { query: "When does the boat depart?" })).by_words_only, ["family"]);

  // When the program ends, everything is in the one file.
  server.kill();
  await new Promise((resolve) => server.once("close", resolve));
  assert.deepEqual(readdirSync(dirname(file)), ["local.db"]);

  assert.match((await run("account", "renew", "local")).out, /has no sign-in that can end/u);
  assert.match((await run("account", "remove", "local")).out, /The settings use the account/u);
  await run("account", "add", "--route", "local");
  assert.match((await run("account", "remove", "local-2")).out, /Its memories stay in \S+local-2\.db/u);

  const removed = await run("uninstall");
  assert.match(removed.out, new RegExp(`The memories on this computer stay in ${file}`, "u"));
  assert.doesNotMatch(removed.out, /Knowz vault/u);
  assert.deepEqual([existsSync(join(directory, "config.json")), existsSync(join(directory, "accounts")), existsSync(file)], [false, false, true]);

  // A new install finds the memories again.
  await run("account", "add", "--route", "local");
  assert.match((await run("vaults", "--account", "local")).out, /Family/u);
  assert.equal((await storeFor("local").wordSearch((await storeFor("local").listVaults()).find(({ name }) => name === "Family")!.id, "ferry", 5)).length, 1);
});
