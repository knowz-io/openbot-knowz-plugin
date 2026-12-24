import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig } from "../src/config.ts";
import { readSignIn } from "../src/credentials.ts";
import { newSettingsLink } from "../src/settings.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { startAdapter } from "./helpers.ts";
import { writeSignIn } from "./sign-in.ts";

async function setUp(t: TestContext) {
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  t.after(() => knowz.stop());
  const vaults = { alpha: knowz.addVault("Alpha"), beta: knowz.addVault("Beta"), team: knowz.addVault("Team") };
  const adapter = await startAdapter(t, { vaults, signIn: readSignIn });
  process.env.KNOWZ_CONFIG_DIR = join(process.env.KNOWZ_OPENBOT_DIR!, "cli");
  t.after(() => delete process.env.KNOWZ_CONFIG_DIR);
  writeSignIn(process.env.KNOWZ_CONFIG_DIR, "test", apiUrl, knowz.key);
  const ticket = () => newSettingsLink(1).split("#")[1]!;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${adapter.address}/settings/api/${path}`, {
      method,
      headers: { "Content-Type": "application/json", Origin: adapter.address, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as any };
  };
  const open = async () => ({ Authorization: `Bearer ${(await call("POST", "open", { ticket: ticket() })).json.session}` });
  return { knowz, vaults, adapter, ticket, call, open };
}

const change = ({ revision, profile, vaults, agents, newAgents }: any) => ({
  revision, profile, vaults, newAgents, agents: agents.map(({ id, main, also }: any) => ({ id, main, also })),
});

test("the page needs a link that works once, and an agent key does not open it", async (t) => {
  const { adapter, ticket, call } = await setUp(t);
  const page = await fetch(`${adapter.address}/settings`);
  const html = await page.text();
  assert.match(page.headers.get("Content-Security-Policy")!, /default-src 'none'.*frame-ancestors 'none'/u);
  assert.doesNotMatch(html, /%NONCE%| style="| on\w+="/u);
  assert.doesNotMatch(html, /alpha-home/u);

  assert.equal((await call("GET", "state")).status, 401);
  assert.equal((await call("GET", "state", undefined, { Authorization: `Bearer ${adapter.keys.alpha}` })).status, 401);
  assert.equal((await call("POST", "open", { ticket: "wrong" })).status, 401);
  const link = ticket();
  const { session } = (await call("POST", "open", { ticket: link })).json;
  assert.equal((await call("GET", "state", undefined, { Authorization: `Bearer ${session}` })).status, 200);
  assert.equal((await call("POST", "open", { ticket: link })).status, 401);
});

test("another web page cannot use the settings", async (t) => {
  const { adapter, ticket, call, open } = await setUp(t);
  const session = await open();
  for (const Origin of ["https://evil.example", "null", "http://127.0.0.1:1"]) {
    assert.equal((await call("GET", "state", undefined, { ...session, Origin })).status, 403, Origin);
    assert.equal((await call("POST", "open", { ticket: ticket() }, { Origin })).status, 403, Origin);
  }
  // A container name is allowed for the memory calls of OpenBot, and not for the settings.
  adapter.config.allowedHosts = ["host.docker.internal"];
  adapter.save();
  const { request } = await import("node:http");
  const status = await new Promise((resolve) => {
    const sent = request(`${adapter.address}/settings`, { headers: { Host: "host.docker.internal" } });
    sent.on("response", (response) => resolve(response.resume().statusCode));
    sent.end();
  });
  assert.equal(status, 403);
});

test("the page shows accounts, vaults and agents, and no key", async (t) => {
  const { adapter, knowz, call, open } = await setUp(t);
  const { json } = await call("GET", "state", undefined, await open());
  assert.equal(json.accounts[0].label, "Test workspace (bot@example.com)");
  assert.deepEqual(json.accounts[0].vaults.map((vault: { name: string }) => vault.name), ["Alpha", "Beta", "Team"]);
  assert.deepEqual(json.agents.map((agent: { name: string }) => agent.name), ["alpha", "beta"]);
  const text = JSON.stringify(json);
  for (const secret of [knowz.key, adapter.keys.alpha, adapter.config.agents[0]!.keyHash]) assert.equal(text.includes(secret), false);
});

test("a saved change binds an agent to other vaults at once", async (t) => {
  const { adapter, knowz, call, open } = await setUp(t);
  const session = await open();
  const { json: state } = await call("GET", "state", undefined, session);
  const { json: made } = await call("POST", "vaults", { profile: "test", title: "Acme", description: "Acme things" }, session);
  state.vaults.push({ name: "acme", profile: "test", vaultId: made.id, children: false, save: "Acme decisions", search: "" });
  Object.assign(state.agents[1], { main: "acme", also: [{ vault: "team", write: true }] });
  const saved = await call("PUT", "routing", change(state), session);
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.notEqual(saved.json.revision, state.revision);

  const answer = await adapter.call(adapter.keys.beta, "/mcp", "retain", { content: "Acme signs on Friday." });
  assert.equal(answer.json.vault, "acme");
  assert.deepEqual(knowz.textsIn(made.id), ["Acme signs on Friday."]);
  // The key and the other agent stay as they were.
  assert.equal((await adapter.call(adapter.keys.alpha, "/mcp", "retain", { content: "x" })).json.vault, "alpha-home");
});

test("another sign-in of this computer is opened only when the user chooses it", async (t) => {
  const { knowz, call, open } = await setUp(t);
  const directory = process.env.KNOWZ_CONFIG_DIR!;
  const path = join(directory, "config.json");
  const { apiUrl } = JSON.parse(readFileSync(path, "utf8")).profiles.test;
  writeSignIn(directory, "work", apiUrl, knowz.key);
  const session = await open();
  const { json } = await call("GET", "state", undefined, session);
  assert.deepEqual(json.others, ["work"]);
  assert.equal(JSON.stringify(json.accounts).includes("work"), false);
  const opened = await call("POST", "account", { profile: "work" }, session);
  assert.deepEqual([opened.status, opened.json.profile, opened.json.vaults.length], [200, "work", 3]);
  assert.equal(JSON.stringify(opened.json).includes(knowz.key), false);
  assert.equal((await call("POST", "account", { profile: "nobody" }, session)).status, 400);
  assert.equal((await call("POST", "account", { profile: "work" })).status, 401);
});

test("a change that is old, wrong or not allowed changes nothing", async (t) => {
  const { adapter, knowz, call, open } = await setUp(t);
  const session = await open();
  const { json: state } = await call("GET", "state", undefined, session);
  const file = join(process.env.KNOWZ_OPENBOT_DIR!, "config.json");
  const before = readFileSync(file, "utf8");
  const readOnly = knowz.addVault("Read only", { canWrite: false });
  const attempts: [string, (state: any) => void, RegExp][] = [
    ["an old page", (next) => (next.revision = "0"), /changed in another place/u],
    ["a vault name that is not there", (next) => (next.agents[0].main = "nowhere"), /not in the list/u],
    ["a Knowz vault that is not there", (next) => (next.vaults[0].vaultId = crypto.randomUUID()), /no such vault/u],
    ["a sign-in that is not there", (next) => (next.vaults[0].profile = "nobody"), /no Knowz profile "nobody"/u],
    ["an account that is not there", (next) => (next.profile = "nobody"), /no Knowz profile "nobody"/u],
    ["a vault that the sign-in cannot write to", (next) => (next.vaults[0].vaultId = readOnly), /cannot write to/u],
    ["a key", (next) => (next.agents[0].keyHash = "0".repeat(64)), /keyHash/u],
    ["an agent that writes to a protected vault", (next) => (next.vaults[2].protected = true), /"team" is protected/u],
    ["a long rule", (next) => (next.vaults[0].save = "x".repeat(301)), /at most 300/u],
  ];
  for (const [what, edit, message] of attempts) {
    const next = change(structuredClone(state));
    edit(next);
    const answer = await call("PUT", "routing", next, session);
    assert.equal(answer.status, 400, what);
    assert.match(answer.json.error, message, what);
    assert.equal(readFileSync(file, "utf8"), before, what);
  }
  assert.equal(loadConfig().agents[0]!.keyHash, adapter.config.agents[0]!.keyHash);
});
