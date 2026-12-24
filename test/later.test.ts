import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { newConfig, saveConfig } from "../src/config.ts";
import { runDoctor } from "../src/doctor.ts";
import { MemoryError } from "../src/errors.ts";
import { writePrivateFile } from "../src/files.ts";
import { cancelLater, connectWhenQuiet, refuseWhileWaiting } from "../src/later.ts";
import { OpenBotBusy } from "../src/openbot-app.ts";
import { startJob } from "../src/service.ts";

// The command of a living step, as `ps` shows it.
process.title = "node cli.js connect --wait";

/** The part that runs in the background. The restart of a real OpenBot is in test/openbot. */
function setUp(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "knowz-openbot-later-"));
  Object.assign(process.env, { KNOWZ_CONFIG_DIR: directory, KNOWZ_OPENBOT_DIR: directory });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // No program can listen on the port of this address, so the doctor ends after the first checks.
  saveConfig(newConfig("none", 1024));
  const doctor = async (): Promise<string> => {
    const lines: string[] = [];
    await runDoctor({ readOnly: true, print: (line) => lines.push(line) });
    return lines.join("\n");
  };
  return { doctor, busy: () => true, quiet: () => false, result: join(directory, "connect.json") };
}

const never = async (): Promise<boolean> => assert.fail("OpenBot was restarted while an agent worked");

test("the background step waits for the agents, then connects them, and the doctor says so", async (t) => {
  const { doctor, busy, quiet } = setUp(t);
  assert.doesNotMatch(await doctor(), /connection/u);
  const answers = [busy, busy, quiet, quiet];
  const seen: string[] = [];
  let tries = 0;
  await connectWhenQuiet({
    pauseMs: 1,
    busy: () => answers.shift()!(),
    connect: async (print) => {
      seen.push(await doctor());
      assert.throws(cancelLater, /connecting your agents right now/u);
      tries += 1;
      // An agent can begin between the look and the restart.
      if (tries === 1) throw new OpenBotBusy();
      print('Main vault "home": Ada');
      return true;
    },
  });
  assert.equal(tries, 2);
  assert.match(seen[0]!, /^wait {2}connection: .*right now/mu);
  assert.match(await doctor(), /^ok {4}connection: .*connected.*\n {6}Main vault "home": Ada$/mu);
});

test("the background step gives up after a while, and never says that it worked when it did not", async (t) => {
  const { doctor, busy, quiet, result } = setUp(t);
  await connectWhenQuiet({ busy, connect: never, limitMs: 5, pauseMs: 1 });
  assert.match(await doctor(), /^FAIL {2}connection: [\s\S]*nothing was changed[\s\S]*connect --later/mu);

  await connectWhenQuiet({
    busy: quiet,
    connect: async (print) => {
      print("FAILED: Ada: no answer");
      return false;
    },
  });
  assert.match(await doctor(), /^FAIL {2}connection: [\s\S]*FAILED: Ada: no answer/mu);
  await connectWhenQuiet({ busy: quiet, connect: () => Promise.reject(new MemoryError("config", "OpenBot did not close.")) });
  assert.match(await doctor(), /^FAIL {2}connection: [\s\S]*OpenBot did not close\./mu);

  cancelLater();
  assert.equal(existsSync(result), false);
  assert.doesNotMatch(await doctor(), /connection/u);
});

test("the doctor sees a background step that waits, was stopped, or died", async (t) => {
  const { doctor, busy, result } = setUp(t);
  let looks = 0;
  const waiting = connectWhenQuiet({
    pauseMs: 20,
    connect: never,
    busy: () => {
      looks += 1;
      return busy();
    },
  });
  assert.match(await doctor(), /^wait {2}connection: .*until \d\d:\d\d.*end your turn/mu);
  cancelLater();
  await waiting;
  const before = looks;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(looks, before);
  assert.equal(existsSync(result), false);

  writePrivateFile(result, JSON.stringify({ state: "waiting", pid: 2 ** 30, time: Date.now() + 60_000, lines: [] }));
  assert.match(await doctor(), /^FAIL {2}connection: .*ended too early/mu);
});

test("a result that cannot be read, or is not a result, is a step that ended too early", async (t) => {
  const { doctor, result } = setUp(t);
  for (const content of ["", "{", "null", "[]", '{"state":"waiting"}', '{"state":"done","pid":1,"time":1,"lines":null}', '{"state":"odd","pid":1,"time":1,"lines":[]}']) {
    writeFileSync(result, content);
    assert.match(await doctor(), /^FAIL {2}connection: .*ended too early.*connect --later/mu, content);
    refuseWhileWaiting();
    assert.equal(cancelLater(), false, content);
    assert.equal(existsSync(result), false);
  }
});

test("the lines of a result cannot write over the terminal", async (t) => {
  const { doctor, result } = setUp(t);
  writeFileSync(result, JSON.stringify({ state: "done", pid: 1, time: Date.now(), lines: ["one\u001b[2J\r\ntwo"] }));
  assert.match(await doctor(), /\n {6}one \[2J two$/mu);
});

test("a step that waits writes its result once", async (t) => {
  const { result } = setUp(t);
  let looks = 0;
  await connectWhenQuiet({
    pauseMs: 1,
    busy: () => {
      looks += 1;
      if (looks === 1) appendFileSync(result, " ");
      if (looks > 1) assert.ok(readFileSync(result, "utf8").endsWith(" "));
      return looks < 5;
    },
    connect: async () => true,
  });
  assert.equal(looks, 5);
});

test("another program with the number of an old step is not the step", async (t) => {
  const { doctor, result } = setUp(t);
  const other = spawn("sleep", ["60"]);
  t.after(() => other.kill());
  writePrivateFile(result, JSON.stringify({ state: "connecting", pid: other.pid, time: Date.now() + 60_000, lines: [] }));
  assert.match(await doctor(), /^FAIL {2}connection: .*ended too early/mu);
  assert.equal(cancelLater(), false);
});

test("a result that failed names the command that repairs it, and the day when it was not today", async (t) => {
  const { doctor, result } = setUp(t);
  const failed = (time: number) => writePrivateFile(result, JSON.stringify({ state: "failed", pid: 1, time, lines: ["FAILED: Ada: no answer"] }));
  failed(Date.now());
  assert.match(await doctor(), /ended at \d\d:\d\d without success\n {6}FAILED: Ada: no answer\n {6}To try again: knowz-openbot connect --later$/mu);
  failed(new Date(2026, 0, 5, 9, 30).getTime());
  assert.match(await doctor(), /ended on 5 January at 09:30 without success/mu);
});

test("nothing else restarts OpenBot while a step waits or connects", async (t) => {
  const { result } = setUp(t);
  refuseWhileWaiting();
  for (const state of ["waiting", "connecting"]) {
    writePrivateFile(result, JSON.stringify({ state, pid: process.pid, time: Date.now() + 60_000, lines: [] }));
    assert.throws(refuseWhileWaiting, /background step.*connect --cancel/u);
  }
  writePrivateFile(result, JSON.stringify({ state: "done", pid: process.pid, time: Date.now(), lines: [] }));
  refuseWhileWaiting();
});

test("launchd: an old job goes before a new one, and a step that is stopped while it begins is not called unchanged", { skip: process.platform !== "darwin" }, async (t) => {
  const { result } = setUp(t);
  const [folder, path] = [join(result, ".."), process.env.PATH];
  t.after(() => (process.env.PATH = path));
  mkdirSync(join(folder, "bin"));
  // Between the look of `--cancel` and the end of the job, the step begins to connect.
  const connecting = JSON.stringify({ state: "connecting", pid: process.pid, time: Date.now() + 60_000, lines: [] });
  writeFileSync(
    join(folder, "bin/launchctl"),
    `#!/bin/sh\necho "$1" >> '${folder}/calls'\n[ "$1" = print ] && exit 1\n[ "$1" = bootout ] && [ -f '${folder}/begins' ] && echo '${connecting}' > '${result}'\nexit 0\n`,
    { mode: 0o755 },
  );
  process.env.PATH = `${join(folder, "bin")}:${path}`;
  startJob(["connect", "--wait"]);
  assert.deepEqual(readFileSync(join(folder, "calls"), "utf8").trim().split("\n"), ["bootout", "print", "bootstrap"]);

  writePrivateFile(result, JSON.stringify({ state: "waiting", pid: process.pid, time: Date.now() + 60_000, lines: [] }));
  writeFileSync(join(folder, "begins"), "");
  let opened = 0;
  assert.throws(() => cancelLater(() => (opened += 1)), /just begun.*OpenBot opens again.*doctor/u);
  assert.equal(opened, 1);
  assert.equal(existsSync(result), false);
});
