import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { OpenBotApp } from "../src/openbot-app.ts";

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
const [questions, replies] = [new Socket({ fd: 3 }), new Socket({ fd: 4 })];
const lost = ${JSON.stringify(lost)};
const answers = {
  "Target.getTargets": () => ({ targetInfos: [{ type: "page", url: "openbot-app://app/index.html", targetId: "t" }] }),
  "Target.attachToTarget": () => ({ sessionId: "s" }),
  "Runtime.evaluate": ({ expression }) => ({ result: { value: expression.startsWith("typeof") || expression } }),
};
let rest = "";
questions.on("data", (chunk) => {
  const parts = (rest + chunk).split("\\0");
  rest = parts.pop();
  for (const { id, method, params } of parts.map((part) => JSON.parse(part))) {
    if (lost.includes(method)) lost.splice(lost.indexOf(method), 1);
    else replies.write(JSON.stringify({ id, result: answers[method](params) }) + "\\0");
  }
});
`,
  );
  chmodSync(program, 0o755);
  process.env.KNOWZ_OPENBOT_APP = folder;
  t.after(() => delete process.env.KNOWZ_OPENBOT_APP);
  return folder;
}

test("a question that OpenBot loses while it starts is asked again", { timeout: 30_000 }, async (t) => {
  fakeOpenBot(t, ["Target.getTargets", "Runtime.evaluate"]);
  const openbot = await OpenBotApp.start();
  assert.equal(await openbot.call("agent.listAgents", 1), "openbot.agent.listAgents(...[1])");
  await openbot.quit();
});

test("an OpenBot that closes at the start is an error at once, and says so", { timeout: 30_000 }, async (t) => {
  const folder = fakeOpenBot(t, []);
  writeFileSync(join(folder, "Contents/MacOS/OpenBot"), readFileSync("/usr/bin/false"));
  await assert.rejects(OpenBotApp.start(), /closed before it was set up/u);
});
