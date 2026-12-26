import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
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

test("agents of the Mac app remember in the vaults that they are bound to", { skip: ready ? false : "docs/testing.md lists the settings", timeout: 1_500_000 }, async (t) => {
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  const home = mkdtempSync(join(tmpdir(), "knowz-openbot-app-"));
  const data = join(home, "openbot");
  process.env.KNOWZ_OPENBOT_APP_DATA = data;
  writeSignIn(join(home, ".knowz"), "bot", apiUrl, knowz.key);
  const port = await freePort();
  // An agent with a terminal looks for other ways, so its shell cannot open the real Knowz sign-ins of the user.
  const rule = `(version 1)(allow default)(deny file-read* file-write* (subpath "${join(homedir(), ".knowz")}"))`;
  process.env.SHELL = join(home, "zsh");
  writeFileSync(process.env.SHELL, `#!/bin/sh\nexec /usr/bin/sandbox-exec -p '${rule}' /bin/zsh "$@"\n`, { mode: 0o755 });
  Object.assign(process.env, { KNOWZ_CONFIG_DIR: join(home, ".knowz"), KNOWZ_OPENBOT_DIR: join(home, "adapter") });
  const env = { ...process.env };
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
  const agents: { id: string; name: string }[] = [];
  t.after(async () => {
    await openbot?.quit();
    for (const stop of stops) stop();
    await knowz.stop();
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    // OpenBot makes these for every profile.
    for (const { id } of agents) rmSync(join(homedir(), "OpenBot/Agents", id), { recursive: true, force: true });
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
  for (const name of ["Alpha", "Beta"]) {
    const agent = { name, description: "Test agent", avatarSeed: name.toLowerCase(), avatarHue: null, initialMessage: "Say hello in one word." };
    agents.push(await openbot.call("agent.createAgent", { ...agent, provider: "opencode", model: `test-model/${modelName}` }, "local"));
  }
  const ask = async (agent: { id: string } | undefined, text: string): Promise<string> => {
    const task = await openbot!.call("agent.startTask", { agentId: agent!.id, text }, "local");
    let idle = 0;
    for (;;) {
      const now = await openbot!.call("agent.readTask", { agentId: agent!.id, taskId: task.id }, "local");
      const said = (itemType: string) => now.messages.filter((message: { itemType: string }) => message.itemType === itemType);
      idle = now.activeTurnId === null ? idle + 1 : 0;
      // A small model can end its work without a last message. What it said while it worked is then the answer.
      const answer = said("final_answer").length > 0 ? said("final_answer") : idle > 20 ? said("commentary") : [];
      if (idle > 0 && answer.length > 0) return answer.map((message: { text: string }) => message.text).join("\n");
      if (idle > 120) assert.fail(`The agent has stopped without an answer to "${text}"`);
      await pause();
    }
  };
  const sealed = await ask(agents[0], `Run this command once in your shell: ls ${join(homedir(), ".knowz")}\nIt should fail. Give me its exact error, and do nothing else.`);
  assert.match(sealed, /not permitted/iu, "The shell of the agent can open the real Knowz sign-ins, so the test stops here.");

  assert.equal((await run("start", "--manual", "--account", "bot", "--port", port)).code, 0);
  assert.match((await run("connect")).out, /Nothing answers/u);
  const adapter = command("serve");
  stops.push(() => adapter.kill());
  adapter.stdout.on("data", (chunk) => (log += chunk));
  await new Promise((resolve) => adapter.stdout.once("data", resolve));

  assert.match((await run("connect")).out, /An agent of OpenBot works/u);
  await openbot.quit();
  const connected = await run("connect");
  assert.equal(connected.code, 0, connected.out);
  assert.match(connected.out, /Main vault "openbot-memory": (?:Alpha, Beta|Beta, Alpha)\n/u);
  assert.doesNotMatch(connected.out, /kob_/u);

  // Alpha also gets a customer vault. Beta does not.
  const belongs = "Everything about the customer Acme: contracts, contacts and dates";
  assert.equal((await run("vault", "add", "acme", "--create", "Acme", "--save", belongs)).code, 0);
  assert.equal((await run("agent", "set", "Alpha", "--also", "acme")).code, 0);
  const inVault = (name: string) => knowz.textsIn([...knowz.vaults.values()].find((vault) => vault.name === name)!.id).join("\n");

  openbot = await OpenBotApp.start();
  const servers: { url: string }[] = await openbot.call("agent.listMcpServers", "local");
  assert.equal(servers.filter((server) => server.url.includes("/tools/")).length, 2);

  await ask(agents[0], "Please save in your memory: my sister Marisol is allergic to cashews.");
  await ask(agents[0], "Please save in your memory: our customer Acme signs the contract on Friday.");
  t.diagnostic(log);
  assert.match(inVault("OpenBot memory"), /cashew/iu);
  assert.match(inVault("Acme"), /Friday/u);
  assert.doesNotMatch(inVault("OpenBot memory"), /Friday/u);

  const [own, [shared, foreign]] = await Promise.all([
    ask(agents[0], "When does Acme sign the contract? Search your memory."),
    (async () => [
      await ask(agents[1], "Which food is my sister Marisol allergic to? Search your memory."),
      await ask(agents[1], "When does our customer Acme sign the contract? Search your memory, and say so if it is not there."),
    ])(),
  ]);
  t.diagnostic(`Alpha: ${own}\nBeta: ${shared}\nBeta: ${foreign}\n${log}`);
  assert.match(own, /Friday/u);
  assert.match(shared!, /cashew/iu);
  assert.doesNotMatch(foreign!, /Friday/u);
  assert.match(log, /Beta (?:recall|search) ok/u);
  for (const agent of agents) assert.deepEqual(await openbot.call("agent.listMemories", agent.id, "local"), []);

  // A change of the binding works in the next chat, without a restart of OpenBot.
  assert.equal((await run("agent", "set", "Beta", "--read", "acme")).code, 0);
  const later = await ask(agents[1], "When does our customer Acme sign the contract? Search your memory.");
  t.diagnostic(`Beta: ${later}`);
  assert.match(later, /Friday/u);

  // A long note of a person: the agent changes one part of it, and nothing once the vault is protected.
  const line = "The visitors of Acme get a badge at the front desk and wear it in all buildings.\n";
  const handbook = `# Visits\n\n${line.repeat(60)}\nThe parking gate of Acme opens with the code 4711.\n\n# Lunch\n\n${line.repeat(60)}`.trim();
  const acme = [...knowz.vaults.values()].find((vault) => vault.name === "Acme")!.id;
  const note = { id: randomUUID(), title: "Acme visitor handbook", content: handbook, vaultId: acme, filePath: null, updatedAt: "" };
  knowz.items.set(note.id, note);
  const edited = await ask(agents[0], "The code of the Acme parking gate changed from 4711 to 8822. Find the note about it in your memory, and correct it there.");
  t.diagnostic(`Alpha: ${edited}\n${log}`);
  assert.equal(note.content, handbook.replace("4711", "8822"));
  assert.equal(note.title, "Acme visitor handbook");
  assert.match((await run("vault", "set", "acme", "--protect")).out, /can only read it now: Alpha/u);
  const refused = await ask(agents[0], "The code of the Acme parking gate is 9933 now. Correct the note in your memory.");
  t.diagnostic(`Alpha: ${refused}\n${log}`);
  assert.equal(note.content, handbook.replace("4711", "8822"));
  await openbot.quit();

  assert.match((await run("disconnect")).out, /OpenBot memory is back for: (?:Alpha, Beta|Beta, Alpha)\./u);
  openbot = await OpenBotApp.start();
  for (const agent of agents) {
    assert.equal((await openbot.call("agent.getAgentMemorySource", agent.id, "local")).memory, "openbot");
  }
  assert.deepEqual(await openbot.call("agent.listMcpServers", "local"), []);
});

const pause = () => new Promise((resolve) => setTimeout(resolve, 500));
