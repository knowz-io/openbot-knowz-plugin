import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { checkedApiUrl } from "../../src/credentials.ts";
import { KnowzApi } from "../../src/knowz-api.ts";
import { listen } from "../../src/server.ts";
import { startAdapter } from "../helpers.ts";
import { OpenBot } from "./openbot.ts";

/**
 * The whole chain with made-up data: OpenBot, its own agent, a real model, the adapter and a real Knowz server.
 * docs/testing.md lists the settings. A model answers a little differently each time, so the checks look for
 * the fact in the answer and for the calls that reached the adapter.
 */
const env = process.env;
const { KNOWZ_TEST_API_URL: apiUrl, KNOWZ_TEST_API_KEY: apiKey, OPENBOT_TEST_MODEL_URL: modelUrl, OPENBOT_TEST_MODEL: modelName } = env;
const ready = apiUrl && apiKey && modelUrl && modelName;

/** A local way to the Knowz server. Closing it is a real network failure for the adapter. */
async function openRoute(target: string) {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const headers = { "Content-Type": "application/json", "X-Api-Key": String(request.headers["x-api-key"]) };
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
    const answer = await fetch(new URL(request.url!, target), { method: request.method, headers, body });
    response.writeHead(answer.status, { "Content-Type": "application/json" });
    response.end(await answer.text());
  });
  const port = await listen(server, 0);
  const close = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  return { url: `http://127.0.0.1:${port}`, close, open: () => listen(server, port) };
}

test("OpenBot agents remember in Knowz", { skip: ready ? false : "docs/testing.md lists the settings", timeout: 900_000 }, async (t) => {
  const route = await openRoute(apiUrl!);
  t.after(route.close);
  const signIn = { apiUrl: checkedApiUrl(route.url), key: apiKey! };
  const api = new KnowzApi({ signIn: () => signIn });
  const run = randomUUID().slice(0, 8);
  const vault = async (name: string) => (await api.createVault(`openbot-e2e-${run}-${name}`, "Automatic test")).id;
  const [alphaVault, betaVault, teamVault] = await Promise.all([vault("alpha"), vault("beta"), vault("team")]);
  const adapter = await startAdapter(t, {
    vaults: { alpha: alphaVault!, beta: betaVault!, team: teamVault! },
    signIn: () => signIn,
  });
  adapter.config.allowedHosts = ["host.docker.internal"];
  adapter.save();
  const address = adapter.address.replace("127.0.0.1", "host.docker.internal");

  const openbot = new OpenBot();
  t.after(() => openbot.stop());
  await openbot.start();
  const model = await openbot.useModel(modelUrl!, modelName!, env.OPENBOT_TEST_MODEL_KEY ?? "none");
  const alpha = await openbot.createAgent("Alpha", model);
  const beta = await openbot.createAgent("Beta", model);
  const rows = openbot.memoryRows();

  /** One message in a new chat, with the calls that it made. */
  const ask = async (agent: typeof alpha, text: string) => {
    const from = adapter.log.length;
    const answer = await openbot.ask(agent, text);
    const calls = adapter.log.slice(from);
    t.diagnostic(`${agent.name}: ${text}\n  -> ${answer.replaceAll("\n", " ").slice(0, 300)}\n  calls: ${calls.join(", ") || "none"}`);
    return { answer, calls: calls.join("\n") };
  };

  await t.test("the connection form refuses a wrong key and takes the right one", async () => {
    assert.match((await openbot.connectMemory(alpha, `${address}/mcp`, "kob_wrong")) ?? "", /401/u);
    assert.equal(await openbot.connectMemory(alpha, `${address}/mcp`, adapter.keys.alpha), null);
    assert.equal(await openbot.connectMemory(beta, `${address}/mcp`, adapter.keys.beta), null);
    await openbot.addTools(alpha, `${address}/tools`, adapter.keys.alpha);
  });

  await t.test("a fact is found from a new chat with other words", async () => {
    assert.match((await ask(alpha, "Remember this: my sister Marisol is allergic to cashews.")).calls, /alpha retain ok/u);
    const later = await ask(alpha, "I want to bake something for my sister. Which ingredient must I leave out?");
    assert.match(later.calls, /alpha recall ok/u);
    assert.match(later.answer, /cashew/iu);
  });

  await t.test("another agent does not get it", async () => {
    const other = await ask(beta, "Do you know which food my sister is allergic to? Search your memory.");
    assert.match(other.calls, /beta recall ok/u);
    assert.doesNotMatch(other.answer, /cashew/iu);
  });

  await t.test("another agent gets it after it was shared", async () => {
    await ask(alpha, "Share the memory about my sister's allergy with the shared memory named team.");
    assert.match((await ask(beta, "Which food is my sister allergic to? Search your memory.")).answer, /cashew/iu);
  });

  await t.test("a corrected fact replaces the old one", async () => {
    await ask(alpha, "Remember this: our team standup is at 09:15 in the room Oslo.");
    assert.match((await ask(alpha, "The standup moved. It is now at 10:30 in the room Bergen. Correct your memory.")).calls, /alpha correct ok/u);
    const saved = (await adapter.call(adapter.keys.alpha, "/mcp", "recall", { query: "standup" })).text;
    assert.match(saved, /Bergen/u);
    assert.doesNotMatch(saved, /09:15 in the room Oslo\./u);
    assert.match((await ask(alpha, "When and where is our standup?")).answer, /Bergen/u);
  });

  await t.test("a forgotten fact stops appearing", async () => {
    assert.match((await ask(alpha, "Forget what you saved about our standup.")).calls, /alpha forget ok/u);
    assert.doesNotMatch((await adapter.call(adapter.keys.alpha, "/mcp", "recall", { query: "standup" })).text, /Bergen/u);
  });

  await t.test("a save that Knowz did not take is not saved anywhere else", async () => {
    await route.close();
    const failed = await ask(alpha, "Remember this: my bicycle lock is the green one.");
    await route.open();
    assert.match(failed.calls, /alpha retain failed:network/u);
    assert.doesNotMatch(failed.calls, /retain ok/u);
    assert.doesNotMatch((await adapter.call(adapter.keys.alpha, "/mcp", "recall", { query: "bicycle lock" })).text, /green/u);
  });

  assert.equal(openbot.memoryRows(), rows, "OpenBot's own memory tables did not change");
  assert.equal(rows, "[0, 0]");
});
