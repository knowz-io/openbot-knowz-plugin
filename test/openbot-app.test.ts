import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { busyCheck, openBotBusy, openOpenBot, quitOpenBot } from "../src/openbot-app.ts";

/** Stands in for the app: a helper of its own and our tools from the Marketplace run all the time, and the program of an agent until a line comes in. */
const STAND_IN = `const { spawn } = require("node:child_process");
const child = (name) => spawn("/bin/bash", ["-c", 'exec -a "$0" cat', name]);
child(process.argv[1] + "/Contents/Frameworks/OpenBot Helper.app/Contents/MacOS/OpenBot Helper");
child("/Users/ada/Library/Application Support/OpenBot/provider-runtimes/bun/bin/bunx --bun -y @knowzai/openbot-memory@0.8.1 marketplace");
child("npm exec @knowzai/openbot-memory@0.8.1 marketplace    ");
const engine = child("/Users/ada/Library/Application Support/OpenBot/provider-runtimes/opencode run npx -y @knowzai/openbot-memory marketplace");
engine.once("spawn", () => console.log("ready"));
engine.once("exit", () => console.log("released"));
process.stdin.once("data", () => engine.kill());`;

test("OpenBot is quit only when no agent works", { skip: process.platform !== "darwin" }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "knowz-openbot-busy-"));
  const [app, data] = [join(home, "OpenBot.app"), join(home, "data")];
  mkdirSync(data);
  Object.assign(process.env, { KNOWZ_OPENBOT_APP: app, KNOWZ_OPENBOT_APP_DATA: data });
  const openbot = spawn("/bin/bash", ["-c", 'exec -a "$0/Contents/MacOS/OpenBot" "$1" -e "$2" "$0"', app, process.execPath, STAND_IN]);
  const ended = new Promise((resolve) => openbot.once("exit", (_code, signal) => resolve(signal)));
  const says = () => new Promise((resolve) => openbot.stdout.once("data", (line) => resolve(String(line).trim())));
  t.after(() => {
    openbot.kill("SIGKILL");
    rmSync(home, { recursive: true, force: true });
  });
  assert.equal(await says(), "ready");
  symlinkSync(`${hostname()}-${openbot.pid}`, join(data, "SingletonLock"));
  const wal = join(data, "openbot.db-wal");
  writeFileSync(wal, "");
  const writtenBefore = (seconds: number) => utimesSync(wal, new Date(), new Date(Date.now() - seconds * 1_000));

  writtenBefore(3_600);
  assert.equal(openBotBusy(), true, "an agent that thinks or waits for a long time writes nothing");
  await assert.rejects(quitOpenBot(), (error: Error) => /quit OpenBot yourself/u.test(error.message) && !/--later/u.test(error.message));
  const [seen, unseen] = [busyCheck(true), busyCheck(true)];
  assert.equal(seen(), true);
  assert.equal(seen(), true, "a program that is still there at the second look is not a command that ran for a moment");
  assert.equal(unseen(), true);
  const released = says();
  openbot.stdin.write("\n");
  assert.equal(await released, "released");

  writtenBefore(1);
  assert.equal(openBotBusy(), true, "a write a moment ago");
  writtenBefore(90);
  process.env.OPENBOT_AGENT_PROCESS = "1";
  assert.equal(openBotBusy(), true, "a command of an OpenBot agent");
  delete process.env.OPENBOT_AGENT_PROCESS;

  assert.equal(openBotBusy(), false);
  assert.equal(seen(), false, "the program of the agent was there, and OpenBot has ended it");
  assert.equal(unseen(), true, "an agent asked for the step, and no program of an agent was ever there");
  assert.equal(busyCheck(false)(), false, "a person asked for it");
  await quitOpenBot();
  assert.equal(await ended, "SIGTERM");
  assert.equal(openBotBusy(), false, "closed");
  assert.equal(unseen(), false, "closed by the person");
});

test("a test cannot reach the OpenBot of the user", async () => {
  delete process.env.KNOWZ_OPENBOT_APP_DATA;
  process.env.KNOWZ_OPENBOT_APP = "/nowhere/OpenBot.app";
  assert.throws(openBotBusy, /KNOWZ_OPENBOT_APP_DATA/u);
  assert.throws(openOpenBot, /KNOWZ_OPENBOT_APP_DATA/u);
  await assert.rejects(quitOpenBot(), /KNOWZ_OPENBOT_APP_DATA/u);
});
