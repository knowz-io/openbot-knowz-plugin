import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AgentName, logPath, shortenLog } from "../src/config.ts";

test("a name with a line break cannot add a line to the log or to a list", () => {
  assert.equal(AgentName.parse(" Corporate\n2026-01-01 forget ok "), "Corporate 2026-01-01 forget ok");
  assert.equal(AgentName.safeParse(" \n ").success, false);
});

test("a long log keeps its end, in full lines", (t) => {
  process.env.KNOWZ_OPENBOT_DIR = mkdtempSync(join(tmpdir(), "knowz-openbot-log-"));
  t.after(() => rmSync(process.env.KNOWZ_OPENBOT_DIR!, { recursive: true }));
  shortenLog();
  const lines = Array.from({ length: 50_000 }, (_, index) => `line ${index}`);
  writeFileSync(logPath(), `${lines.join("\n")}\n`);
  shortenLog();
  assert.equal(readFileSync(logPath(), "utf8").split("\n").length, 50_001);
  appendFileSync(logPath(), `${"x".repeat(4_000_000)}\n`.repeat(1) + lines.map((line) => `${line} ${"y".repeat(100)}`).join("\n"));
  shortenLog();
  const left = readFileSync(logPath(), "utf8").split("\n");
  assert.match(left[0]!, /^line \d+ y{100}$/u);
  assert.match(left.at(-1)!, /^line 49999 y{100}$/u);
});
