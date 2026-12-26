import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pause } from "../src/helpers.ts";
import { OpenBotApp, OpenBotBusy } from "../src/openbot-app.ts";

/** A program that answers on the pipe like OpenBot. It loses the questions that `lost` names, once each. */
function fakeOpenBot(t: TestContext, lost: string[]): string {
  const folder = mkdtempSync(join(tmpdir(), "knowz-openbot-pipe-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const program = join(folder, "Contents/MacOS/OpenBot");
  mkdirSync(join(folder, "Contents/MacOS"), { recursive: true });
  writeFileSync(
    program,
    `#!${process.execPath}
const { Socket } = require("node:net");
const { existsSync, writeFileSync, writeSync } = require("node:fs");
const questions = new Socket({ fd: 3 });
// OpenBot does both: it closes at the end of the questions, and it waits until an answer is written.
questions.on("end", () => process.exit(0));
const reply = (answer) => {
  for (let rest = Buffer.from(JSON.stringify(answer) + "\\0"); rest.length > 0; ) rest = rest.subarray(writeSync(4, rest, 0, Math.min(rest.length, 65536)));
};
writeFileSync(${JSON.stringify(join(folder, "pid"))}, String(process.pid));
const some = (name, entry) => ({ [name]: existsSync(${JSON.stringify(folder)} + "/" + name) ? [entry] : [] });
const snapshot = () => ({
  ...some("activeTurns", {}), ...some("subagentTurns", {}), ...some("backgroundWork", {}), ...some("pendingPrompts", {}), ...some("pendingApprovals", {}), ...some("pendingBrowserTakeovers", {}),
  work: [{ status: "failed" }, ...some("work", { status: "running" }).work],
});
const lost = ${JSON.stringify(lost)};
const answers = {
  "Target.getTargets": () => ({ targetInfos: [{ type: "page", url: "openbot-app://app/index.html", targetId: "t" }] }),
  "Target.attachToTarget": () => ({ sessionId: "s" }),
  "Runtime.evaluate": ({ expression }) => expression.includes("early") && !early++ ? { exceptionDetails: { exception: { description: "Error: Error invoking remote method 'app:save-setup': Error: No handler registered for 'app:save-setup'" } } } : ({ result: { value: expression.includes("getRuntimeSnapshot") ? snapshot() : expression.startsWith("typeof") || expression } }),
};
let early = 0;
let rest = "";
questions.on("data", (chunk) => {
  const parts = (rest + chunk).split("\\0");
  rest = parts.pop();
  for (const { id, method, params } of parts.map((part) => JSON.parse(part))) {
    if (lost.includes(method)) lost.splice(lost.indexOf(method), 1);
    else reply({ id, result: answers[method](params) });
  }
});
`,
  );
  chmodSync(program, 0o755);
  Object.assign(process.env, { KNOWZ_OPENBOT_APP: folder, KNOWZ_OPENBOT_APP_DATA: folder });
  return folder;
}

test("a question that OpenBot loses while it starts is asked again", { timeout: 30_000 }, async (t) => {
  fakeOpenBot(t, ["Target.getTargets", "Runtime.evaluate"]);
  const openbot = await OpenBotApp.start();
  assert.equal(await openbot.call("agent.listAgents", 1), "openbot.agent.listAgents(...[1])");
  await openbot.quit();
});

test("a question that comes before OpenBot is ready is asked again", { timeout: 30_000 }, async (t) => {
  fakeOpenBot(t, []);
  const openbot = await OpenBotApp.start();
  assert.equal(await openbot.call("saveSetup", "early"), 'openbot.saveSetup(...["early"])');
  await openbot.quit();
});

test("a question and an answer can be long", { timeout: 30_000 }, async (t) => {
  const folder = fakeOpenBot(t, []);
  const openbot = await OpenBotApp.start();
  const pid = Number(readFileSync(join(folder, "pid"), "utf8"));
  t.after(() => spawnSync("kill", ["-9", String(pid)]));
  const long = "Friday ".repeat(50_000);
  const answer = await Promise.race([openbot.call("agent.saveNote", long), pause(5_000)]);
  assert.equal(answer, `openbot.agent.saveNote(...["${long}"])`);
  await openbot.quit();
});

test("an OpenBot that closes at the start is an error at once, and says so", { timeout: 30_000 }, async (t) => {
  const folder = fakeOpenBot(t, []);
  writeFileSync(join(folder, "Contents/MacOS/OpenBot"), readFileSync("/usr/bin/false"));
  await assert.rejects(OpenBotApp.start(), (error: Error) => /closed before it was set up/u.test(error.message) && !(error instanceof OpenBotBusy));
});

test("an OpenBot that closes because another one has just opened means: try again later", { skip: process.platform !== "darwin", timeout: 30_000 }, async (t) => {
  const folder = fakeOpenBot(t, []);
  const program = join(folder, "Contents/MacOS/OpenBot");
  writeFileSync(program, readFileSync("/usr/bin/false"));
  const other = spawn("/bin/bash", ["-c", 'exec -a "$0" sleep 60', program]);
  t.after(() => other.kill());
  symlinkSync(`${hostname()}-${other.pid}`, join(folder, "SingletonLock"));
  while (spawnSync("ps", ["-o", "comm=", "-p", String(other.pid)]).stdout.toString().trim() !== program) await pause(20);
  await assert.rejects(OpenBotApp.start(), (error: Error) => error instanceof OpenBotBusy && /opened again/u.test(error.message));
  assert.equal(other.exitCode, null, "the other one stays open");
});

test("an OpenBot in which somebody has begun a chat is closed only when no agent works", { timeout: 30_000 }, async (t) => {
  const folder = fakeOpenBot(t, []);
  const pid = () => Number(readFileSync(join(folder, "pid"), "utf8"));
  const runs = () => spawnSync("ps", ["-p", String(pid())]).status === 0;
  for (const work of ["activeTurns", "work"]) {
    writeFileSync(join(folder, work), "");
    const openbot = await OpenBotApp.start();
    const closed = openbot.close(20_000);
    await pause(1_500);
    assert.equal(runs(), true, work);
    rmSync(join(folder, work));
    assert.equal(await closed, true);
    assert.equal(runs(), false);
  }

  // It still works at the limit. Then OpenBot stays open, also when this program lets go of the pipe.
  writeFileSync(join(folder, "backgroundWork"), "");
  const openbot = await OpenBotApp.start();
  const left = pid();
  t.after(() => process.kill(left, "SIGKILL"));
  assert.equal(await openbot.close(1), false);
  await pause(1_000);
  assert.equal(runs(), true);
  const group = spawnSync("ps", ["-o", "pgid=", "-p", String(left)]).stdout.toString().trim();
  assert.equal(group, String(left), "launchd ends the programs in the group of a job together with the job");
});
