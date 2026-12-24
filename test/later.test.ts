import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { newConfig, saveConfig } from "../src/config.ts";
import { runDoctor } from "../src/doctor.ts";
import { MemoryError } from "../src/errors.ts";
import { writePrivateFile } from "../src/files.ts";
import { cancelLater, connectWhenQuiet } from "../src/later.ts";
import { OpenBotBusy } from "../src/openbot-app.ts";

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
  assert.match(await doctor(), /^FAIL {2}connection: [\s\S]*nothing was changed.*connect --later/mu);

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
