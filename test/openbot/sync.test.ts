import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OpenBotApp } from "../../src/openbot-app.ts";
import { newSettingsLink } from "../../src/settings.ts";
import { FakeKnowz } from "../fake-knowz.ts";
import { CLI, freePort, writeSignIn } from "../sign-in.ts";

/** `sync` and the settings page with the OpenBot app of this Mac, in a new profile next to the one of the user. It needs no model, because no agent works. */
const ready = process.platform === "darwin" && existsSync("/Applications/OpenBot.app");

test("what OpenBot remembered goes to Knowz once, and stays in OpenBot", { skip: ready ? false : "needs the OpenBot app", timeout: 180_000 }, async (t) => {
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  const home = mkdtempSync(join(tmpdir(), "knowz-openbot-sync-"));
  process.env.KNOWZ_OPENBOT_APP_DATA = join(home, "openbot");
  writeSignIn(join(home, ".knowz"), "bot", apiUrl, knowz.key);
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
  const agents: { id: string; name: string }[] = [];
  let openbot: OpenBotApp | null = await OpenBotApp.start();
  const adapter: { stop?: () => unknown } = {};
  t.after(async () => {
    await openbot?.quit();
    adapter.stop?.();
    await knowz.stop();
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    // OpenBot makes these for every profile.
    for (const { id } of agents) rmSync(join(homedir(), "OpenBot/Agents", id), { recursive: true, force: true });
  });

  await openbot.call("saveSetup", { preferredProvider: "opencode", preferredModel: null });
  const models = [{ id: "none", name: "none", contextWindow: 131_072, maxOutput: 8_192 }];
  await openbot.call("customProviders.save", { id: "no-model", name: "No model", baseUrl: "http://127.0.0.1:9/v1", apiKey: "none", headers: [], harness: "opencode", models });
  for (const name of ["Alpha", "Beta"]) {
    const agent = { name, description: "Test agent", avatarSeed: name.toLowerCase(), avatarHue: null, initialMessage: "Hello" };
    agents.push(await openbot.call("agent.createAgent", { ...agent, provider: "opencode", model: "no-model/none" }, "local"));
  }
  const facts = [
    [agents[0]!, "Marisol is allergic to cashews."],
    [agents[0]!, "The harbor office closes at six."],
    [agents[1]!, "The harbor office closes at six."],
    [agents[1]!, "The harbor office closes at seven."],
  ] as const;
  for (const [{ id }, text] of facts) await openbot.call("agent.createMemory", { agentId: id, text }, "local");
  await openbot.quit();
  openbot = null;

  const port = await freePort();
  assert.equal((await run("start", "--manual", "--account", "bot", "--port", port)).code, 0);
  const serve = command("serve");
  adapter.stop = () => serve.kill();
  await new Promise((resolve) => serve.stdout.once("data", resolve));
  const connected = await run("connect");
  assert.match(connected.out, /4 older memories stay in OpenBot\..*knowz-openbot sync/u);

  const texts = () => [...knowz.items.values()].map((item) => item.content).sort();
  const look = await run("sync");
  assert.match(look.out, /4 memories in OpenBot: 2 new, 0 already in Knowz, 2 nearly the same as a note\./u, look.out);
  assert.match(look.out, /run this again with --yes/u);
  assert.deepEqual(texts(), []);

  assert.match((await run("sync", "--yes")).out, /Copied 2\./u);
  assert.deepEqual(texts(), ["Marisol is allergic to cashews.", "The harbor office closes at seven."]);
  assert.match((await run("sync", "--yes")).out, /0 new, 2 already in Knowz, 2 nearly the same.*Nothing to copy\./su);

  // The settings page does the same, with a choice for each memory.
  Object.assign(process.env, { KNOWZ_OPENBOT_DIR: env.KNOWZ_OPENBOT_DIR });
  const origin = `http://127.0.0.1:${port}`;
  const call = async (method: string, path: string, session: string, body?: unknown) => {
    const headers = { "Content-Type": "application/json", Origin: origin, Authorization: `Bearer ${session}` };
    const response = await fetch(`${origin}/settings/api/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(response.ok, `${path} ${response.status}`);
    return (await response.json()) as any;
  };
  const { session } = await call("POST", "open", "", { ticket: newSettingsLink(Number(port)).split("#")[1] });
  const finished = async () => {
    for (;;) {
      const now = await call("GET", "work", session);
      if (now.work.state !== "running") return now;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  };
  await call("POST", "old-memories", session, {});
  const { work, notes } = await finished();
  assert.equal(work.state, "done", work.message);
  assert.deepEqual(notes.map((note: { state: string }) => note.state).sort(), ["similar", "similar", "there", "there"]);
  const chosen = notes.find((note: { agent: string; state: string }) => note.state === "similar" && note.agent === "Alpha");
  await call("POST", "old-memories/copy", session, { notes: [{ id: chosen.id, vault: chosen.vault }] });
  assert.equal((await finished()).work.copied.copied, 1);
  assert.deepEqual(texts(), [...facts.slice(0, 2).map(([, text]) => text), facts[3][1]].sort());

  openbot = await OpenBotApp.start();
  const names = (await openbot.call("agent.listMcpServers", "local")).map((server: { name: string }) => server.name).sort();
  assert.deepEqual(names, ["Knowz memory of Alpha", "Knowz memory of Beta", "knowz-alpha", "knowz-beta"]);
  const kept = await Promise.all(agents.map(({ id }) => openbot!.call("agent.listMemories", id, "local")));
  assert.deepEqual(kept.flat().map((memory: { text: string }) => memory.text).sort(), facts.map(([, text]) => text).sort());
});
