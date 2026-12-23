import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OpenBotApp } from "../../src/openbot-app.ts";
import { FakeKnowz } from "../fake-knowz.ts";
import { CLI, freePort, writeSignIn } from "../sign-in.ts";

/**
 * `connect` and `disconnect` with the OpenBot app of this Mac, in a new profile next to the one of the user.
 * It needs a model on this computer: OPENBOT_TEST_MODEL_URL (with 127.0.0.1) and OPENBOT_TEST_MODEL.
 */
const { OPENBOT_TEST_MODEL_URL: modelUrl, OPENBOT_TEST_MODEL: modelName } = process.env;
const ready = process.platform === "darwin" && existsSync("/Applications/OpenBot.app") && modelUrl && modelName;

test("connect gives all agents of the Mac app one memory", { skip: ready ? false : "docs/testing.md lists the settings", timeout: 600_000 }, async (t) => {
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  const home = mkdtempSync(join(tmpdir(), "knowz-openbot-app-"));
  const data = join(home, "openbot");
  process.env.KNOWZ_OPENBOT_APP_DATA = data;
  writeSignIn(join(home, ".knowz"), "bot", apiUrl, knowz.key);
  const port = await freePort();
  const env = { ...process.env, KNOWZ_CONFIG_DIR: join(home, ".knowz"), KNOWZ_OPENBOT_DIR: join(home, "adapter") };
  const command = (...args: string[]) => spawn(process.execPath, [CLI, ...args], { env });
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = command(...args);
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("close", (code) => resolve({ code, out }));
    });
  let openbot: OpenBotApp | null = await OpenBotApp.start();
  let log = "";
  const stops: (() => unknown)[] = [];
  t.after(async () => {
    await openbot?.quit();
    for (const stop of stops) stop();
    await knowz.stop();
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });

  await openbot.call("saveSetup", { preferredProvider: "opencode", preferredModel: null });
  await openbot.call("customProviders.save", {
    id: "test-model",
    name: "Test model",
    baseUrl: modelUrl,
    apiKey: process.env.OPENBOT_TEST_MODEL_KEY ?? "none",
    headers: [],
    harness: "opencode",
    models: [{ id: modelName, name: modelName, contextWindow: 131_072, maxOutput: 8_192 }],
  });
  void openbot.call("providerRuntimes.download", "opencode").catch(() => undefined);
  while ((await openbot.call("providerRuntimes.getStatus")).providers.opencode.phase !== "ready") await pause();
  const agents: { id: string; name: string }[] = [];
  for (const name of ["Alpha", "Beta"]) {
    const agent = { name, description: "Test agent", avatarSeed: name.toLowerCase(), avatarHue: null, initialMessage: "Say hello in one word." };
    agents.push(await openbot.call("agent.createAgent", { ...agent, provider: "opencode", model: `test-model/${modelName}` }, "local"));
  }
  const ask = async (agent: { id: string } | undefined, text: string): Promise<string> => {
    const task = await openbot!.call("agent.startTask", { agentId: agent!.id, text }, "local");
    for (;;) {
      const now = await openbot!.call("agent.readTask", { agentId: agent!.id, taskId: task.id }, "local");
      const final = now.messages.filter((message: { itemType: string }) => message.itemType === "final_answer");
      if (now.activeTurnId === null && final.length > 0) return final.map((message: { text: string }) => message.text).join("\n");
      await pause();
    }
  };
  await ask(agents[0], "Say yes.");

  assert.equal((await run("setup", "--profile", "bot", "--port", port)).code, 0);
  assert.match((await run("connect")).out, /Nothing answers/u);
  assert.equal(knowz.vaults.size, 0);
  const adapter = command("serve");
  stops.push(() => adapter.kill());
  adapter.stdout.on("data", (chunk) => (log += chunk));
  await new Promise((resolve) => adapter.stdout.once("data", resolve));

  assert.match((await run("connect")).out, /OpenBot was busy in the last minute/u);
  await openbot.quit();
  const connected = await run("connect");
  assert.equal(connected.code, 0, connected.out);
  assert.match(connected.out, /now remember in the Knowz vault \S+: (?:Alpha, Beta|Beta, Alpha)\./u);
  assert.doesNotMatch(connected.out, /kob_/u);

  openbot = await OpenBotApp.start();
  await ask(agents[0], "Remember this: my sister Marisol is allergic to cashews.");
  const answer = await ask(agents[1], "Which food is my sister Marisol allergic to? Search your memory.");
  t.diagnostic(`Beta: ${answer}\n${log}`);
  assert.match(answer, /cashew/iu);
  assert.match(log, /all-agents retain ok/u);
  assert.equal(knowz.items.size, 1);
  for (const agent of agents) assert.deepEqual(await openbot.call("agent.listMemories", agent.id, "local"), []);
  const list = await ask(agents[1], "Use the tool knowz_memory_list and tell me how many memories it lists.");
  t.diagnostic(`Beta: ${list}`);
  assert.match(log, /all-agents list ok/u);
  await openbot.quit();

  assert.match((await run("disconnect")).out, /OpenBot memory is back for: (?:Alpha, Beta|Beta, Alpha)\./u);
  openbot = await OpenBotApp.start();
  for (const agent of agents) {
    assert.equal((await openbot.call("agent.getAgentMemorySource", agent.id, "local")).memory, "openbot");
  }
  assert.deepEqual(await openbot.call("agent.listMcpServers", "local"), []);
});

const pause = () => new Promise((resolve) => setTimeout(resolve, 500));
