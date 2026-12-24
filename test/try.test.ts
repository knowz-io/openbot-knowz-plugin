import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { FakeKnowz } from "./fake-knowz.ts";
import { CLI, writeSignIn } from "./sign-in.ts";

/** Runs `try` and answers each of its questions, as a person would. */
async function setUp(t: TestContext) {
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  const home = mkdtempSync(join(tmpdir(), "knowz-openbot-by-hand-"));
  writeSignIn(join(home, ".knowz"), "bot", apiUrl, knowz.key);
  t.after(async () => {
    await knowz.stop();
    rmSync(home, { recursive: true, force: true });
  });
  const { KNOWZ_CONFIG_DIR: _c, KNOWZ_OPENBOT_DIR: _d, ...rest } = process.env;
  const env = { ...rest, HOME: home, TMPDIR: home, KNOWZ_FORCE_FILE_KEYSTORE: "1", BROWSER: "none" };
  const run = (args: string[], answers: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, [CLI, "try", ...args], { env });
      let out = "";
      let read = 0;
      child.stdout.on("data", (chunk) => {
        out += chunk;
        if (!/(?:> |\]: |Enter: )$/u.test(out.slice(read))) return;
        read = out.length;
        child.stdin.write(`${answers.shift() ?? "end"}\n`);
      });
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("close", (code) => resolve({ code, out }));
    });
  const folders = () => readdirSync(home).filter((name) => name.startsWith("knowz-openbot-try-"));
  return { knowz, apiUrl, home, run, folders };
}

test("a person can try a store by hand, and nothing stays", async (t) => {
  const { knowz, home, run, folders } = await setUp(t);
  const other = knowz.addVault("Real notes");
  const log = join(home, "log.md");
  const { code, out } = await run(
    ["--account", "bot", "--log", log],
    ["1", "save The ferry leaves at nine.", "save The ferry leaves at nine.", "search ferry", "add bot", "2", "move 1 real-notes", "correct 1 The ferry leaves at ten.", "forget 7", "jump", "save One more fact.", "end", "It | works"],
  );
  assert.equal(code, 0, out);
  assert.match(out, /1\. The ferry leaves at nine\. {2}\[openbot-try-out\]/u);
  assert.match(out, /1\. It was there already\. The ferry/u);
  assert.match(out, /1\. The ferry leaves at ten\. {2}\[real-notes\]/u);
  assert.match(out, /FAILED \(invalid\): Give the number of a memory/u);
  assert.match(out, /Deleted the 2 memories of this try/u);
  assert.equal(knowz.items.size, 0);
  assert.ok(knowz.vaults.has(other));
  assert.deepEqual(folders(), []);
  assert.equal(existsSync(join(home, ".knowz/openbot-memory")), false);

  const lines = readFileSync(log, "utf8").trim().split("\n");
  assert.match(lines.at(-1)!, /^\| \d{4}-\d\d-\d\d \| [\d.]+ \| api, with a sign-in that was there \+ api, with a sign-in that was there \| save 3 \(\d+ ms\), search 1 .* \| forget \| It works \|$/u);
  assert.doesNotMatch(lines.join("\n"), /ferry/u);
});

test("a try with a new sign-in keeps the key out of every folder that stays", async (t) => {
  const { knowz, apiUrl, home, run, folders } = await setUp(t);
  knowz.signIn = { answer: "approved", key: knowz.key };
  const { code, out } = await run(["--api-url", apiUrl], ["save The ferry leaves at nine."]);
  assert.equal(code, 0, out);
  assert.match(out, /Approve the sign-in in your browser/u);
  assert.match(out, /until you revoke it there/u);
  assert.equal(knowz.items.size, 0);
  assert.deepEqual(folders(), []);
  assert.equal(existsSync(join(home, ".knowz/openbot-memory")), false);
});
