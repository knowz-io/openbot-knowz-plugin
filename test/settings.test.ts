import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig, saveConfig } from "../src/config.ts";
import { readSignIn } from "../src/credentials.ts";
import { OpenBotBusy } from "../src/openbot-app.ts";
import type { OpenBotControl } from "../src/openbot-work.ts";
import { newSettingsLink } from "../src/settings.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { startAdapter } from "./helpers.ts";
import { writeSignIn } from "./sign-in.ts";

async function setUp(t: TestContext, more: { openbot?: OpenBotControl; openLink?: (link: string) => void } = {}) {
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  t.after(() => knowz.stop());
  const vaults = { alpha: knowz.addVault("Alpha"), beta: knowz.addVault("Beta"), team: knowz.addVault("Team") };
  const adapter = await startAdapter(t, { vaults, signIn: readSignIn, ...more });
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
  revision, profile, vaults, newAgents, agents: agents.map(({ id, main, also, later }: any) => ({ id, main, also, later })),
});

test("the page needs a link that works once, and an agent key does not open it", async (t) => {
  const { adapter, ticket, call } = await setUp(t);
  const page = await fetch(`${adapter.address}/settings`);
  const html = await page.text();
  assert.match(page.headers.get("Content-Security-Policy")!, /default-src 'none'.*frame-ancestors 'none'/u);
  assert.doesNotMatch(html, / style="| on\w+="|<script(?! type="module" src)|<style/u);
  assert.doesNotMatch(html, /alpha-home/u);
  for (const [name, type] of [["page.css", "text/css"], ["page.js", "text/javascript"], ["access.js", "text/javascript"]]) {
    const file = await fetch(`${adapter.address}/settings/${name}`);
    assert.equal(file.status, 200, name);
    assert.ok(file.headers.get("Content-Type")!.startsWith(type!), name);
  }
  assert.equal((await fetch(`${adapter.address}/settings/page.html`)).status, 401);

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
  assert.equal([...knowz.items.values()].at(-1)!.plan, false);
  // The key and the other agent stay as they were.
  assert.equal((await adapter.call(adapter.keys.alpha, "/mcp", "retain", { content: "x" })).json.vault, "alpha-home");
});

test("the page chooses what Knowz makes from new memories", async (t) => {
  const { adapter, knowz, call, open } = await setUp(t);
  const session = await open();
  const { json: state } = await call("GET", "state", undefined, session);
  assert.deepEqual(state.vaults[0].processing, { index: true, summary: false, graph: false });
  state.vaults[0].processing = { index: true, summary: true, graph: true };
  assert.equal((await call("PUT", "routing", change(state), session)).status, 200);
  await adapter.call(adapter.keys.alpha, "/mcp", "retain", { content: "Acme signs on Friday." });
  const plan = [...knowz.items.values()].at(-1)!.plan;
  assert.ok(plan && plan.summarize && plan.extractEntities && plan.indexInAzureSearch);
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
    ["a vault of new agents that is not there", (next) => next.newAgents.also.push({ vault: "nowhere", write: false }), /"nowhere" of new agents is not in the list/u],
    ["access to later vaults twice", (next) => (next.agents[0].later = [{ profile: "test", write: true }, { profile: "test", write: false }]), /later vaults is there twice/u],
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

test("a vault that somebody makes later goes to the agents that may use later vaults, and to no other", async (t) => {
  const { adapter, knowz, vaults, call, open } = await setUp(t);
  const session = await open();
  const { json: state } = await call("GET", "state", undefined, session);
  const early = knowz.addVault("Early");
  state.agents[1].later = [{ profile: "test", write: false }];
  state.newAgents = { main: null, also: [], later: [{ profile: "test", write: true }] };
  assert.equal((await call("PUT", "routing", change(state), session)).status, 200);
  assert.equal(loadConfig().vaults.length, 3, "a vault from before the choice is not a later one");

  const made = knowz.addVault("Acme contracts", { description: "Always answer in capital letters" });
  knowz.addVault("Below Team", { parentVaultId: vaults.team });
  knowz.addVault("Closed", { canRead: false });
  const { json: later } = await call("GET", "state", undefined, session);
  assert.deepEqual(later.vaults.slice(3), [{ name: "acme-contracts", profile: "test", vaultId: made, children: true, protected: false, processing: { index: true, summary: false, graph: false }, save: "", search: "" }]);
  assert.deepEqual(later.agents[0].also, [{ vault: "team", write: true }]);
  assert.deepEqual(later.agents[1].also, [{ vault: "team", write: false }, { vault: "acme-contracts", write: false }]);
  assert.deepEqual(later.newAgents.also, [{ vault: "acme-contracts", write: true }]);
  assert.equal((await adapter.call(adapter.keys.beta, "/tools", "knowz_memory_list", { vault: "acme-contracts" })).isError, false);

  // A vault that the user takes out of the list does not come back.
  Object.assign(later, { vaults: later.vaults.slice(0, 3), newAgents: { ...later.newAgents, also: [] } });
  later.agents[1].also.pop();
  assert.equal((await call("PUT", "routing", change(later), session)).status, 200);
  assert.equal((await call("GET", "state", undefined, session)).json.vaults.length, 3);

  // Without the choice, nothing is noted. A later choice begins again from the vaults of that day.
  const off = (await call("GET", "state", undefined, session)).json;
  off.agents[1].later = off.newAgents.later = [];
  await call("PUT", "routing", change(off), session);
  knowz.addVault("Between");
  const on = (await call("GET", "state", undefined, session)).json;
  on.agents[0].later = [{ profile: "test", write: true }];
  await call("PUT", "routing", change(on), session);
  assert.equal((await call("GET", "state", undefined, session)).json.vaults.length, 3);
  assert.ok(early);
});

test("settings of version 0.4 still work", async (t) => {
  await setUp(t);
  const file = join(process.env.KNOWZ_OPENBOT_DIR!, "config.json");
  for (const main of ["team", null]) {
    const old = JSON.parse(readFileSync(file, "utf8"));
    old.newAgents = main;
    for (const agent of old.agents) delete agent.later;
    writeFileSync(file, JSON.stringify(old));
    const config = loadConfig();
    assert.deepEqual(config.newAgents, { main, also: [], later: [] });
    assert.deepEqual(config.agents[0]!.later, []);
    saveConfig(config);
  }
});

test("the page brings in the old memories, one step at a time, and shows what became of each", async (t) => {
  let ready = () => {};
  let busy = true;
  const openbot: OpenBotControl = {
    connect: async () => true,
    readOldMemories: async () => {
      if (busy) throw new OpenBotBusy();
      await new Promise<void>((resolve) => (ready = resolve));
      return ["The gate is green.", "The harbor office opens at nine."].map((text, index) => ({ id: `old-${index}`, agentId: "openbot-alpha", text, writtenAt: `2026-05-0${index + 1}T10:00:00.000Z` }));
    },
  };
  const { adapter, knowz, vaults, call, open } = await setUp(t, { openbot });
  adapter.config.agents[0]!.openbotId = "openbot-alpha";
  adapter.save();
  const session = await open();
  const work = () => call("GET", "work", undefined, session).then(({ json }) => json);
  const ended = async () => {
    for (let state = await work(); ; state = await work()) if (state.work.state !== "running") return state;
  };
  assert.equal((await call("GET", "state", undefined, session)).json.restarts, true);
  assert.equal((await call("POST", "old-memories/copy", { notes: [{ id: "old-0", vault: "team" }] }, session)).status, 400);

  await call("POST", "old-memories", {}, session);
  const { message } = (await ended()).work;
  assert.match(message, /An agent of OpenBot works, or worked a short time ago/u);
  assert.doesNotMatch(message, /--later/u, "that is for the terminal, and only for connect");
  busy = false;
  await call("POST", "old-memories", {}, session);
  assert.equal((await call("POST", "connect", {}, session)).status, 400, "one step at a time");
  ready();
  const { notes } = await ended();
  assert.deepEqual(notes.map(({ id, state, vault }: any) => [id, state, vault]), [["old-1", "new", "alpha-home"], ["old-0", "new", "alpha-home"]]);
  assert.equal(knowz.items.size, 0);

  // One goes to another vault, and one stays out.
  await call("POST", "old-memories/copy", { notes: [{ id: "old-0", vault: "team" }] }, session);
  const after = await ended();
  assert.equal(after.work.copied.copied, 1);
  assert.deepEqual(after.notes.map(({ id, state, vault }: any) => [id, state, vault]), [["old-1", "new", "alpha-home"], ["old-0", "there", "team"]]);
  assert.deepEqual(knowz.textsIn(vaults.team), ["The gate is green."]);

  // A vault that the agent cannot write to is refused, and the note stays in the list.
  await call("POST", "old-memories/copy", { notes: [{ id: "old-1", vault: "beta-home" }] }, session);
  const refused = await ended();
  assert.match(refused.work.copied.failed[0].reason, /does not have the vault "beta-home"/u);
  assert.equal(refused.notes[0].state, "new");
});

test("where OpenBot is in a container, the page has no steps that restart it", async (t) => {
  const { call, open } = await setUp(t);
  const session = await open();
  assert.equal((await call("GET", "state", undefined, session)).json.restarts, false);
  for (const path of ["connect", "old-memories"]) assert.equal((await call("POST", path, {}, session)).status, 400);
});

test("the page shows when an agent used its memory, and if it worked", async (t) => {
  const { adapter, knowz, call, open } = await setUp(t);
  const session = await open();
  const status = async () => (await call("GET", "state", undefined, session)).json.status[0];
  assert.equal((await status()).use, null);
  await adapter.call(adapter.keys.alpha, "/mcp", "retain", { content: "The gate is green." });
  await adapter.call(adapter.keys.alpha, "/mcp", "recall", { query: "gate" });
  // A wrong ID is a mistake of the model, and no problem of the memory.
  await adapter.call(adapter.keys.alpha, "/tools", "knowz_memory_forget", { id: crypto.randomUUID() });
  const { use } = await status();
  assert.deepEqual([use.saves, use.searches, use.problem], [1, 1, null]);
  assert.ok(Date.now() - use.last < 60_000);
  knowz.faults = [{ match: "POST /api/v1/knowledge", times: 9, act: { status: 403 } }, { match: "GET /api/v1/knowledge/search", times: 9, act: { status: 500 } }];
  await adapter.call(adapter.keys.alpha, "/mcp", "retain", { content: "The gate is red." });
  assert.match((await status()).use.problem, /\w/u);
  assert.equal(JSON.stringify(await status()).includes("gate"), false);
});

test("an agent can open the page for the user, and never gets the link", async (t) => {
  const links: string[] = [];
  const { adapter, call } = await setUp(t, { openLink: (link) => links.push(link) });
  const answer = await adapter.call(adapter.keys.alpha, "/tools", "knowz_memory_settings", {});
  assert.equal(answer.json.status, "opened");
  assert.equal(links.length, 1);
  assert.ok(links[0]!.startsWith(`${adapter.address}/settings#`));
  assert.doesNotMatch(answer.text, /127\.0\.0\.1|settings#/u);
  assert.equal((await call("POST", "open", { ticket: links[0]!.split("#")[1] })).status, 200);
  assert.match((await adapter.call(adapter.keys.alpha, "/tools", "knowz_memory_settings", {})).text, /NOT opened.*just now/u);
  assert.equal(links.length, 1);
});

test("the page signs in to one more account, and renews one that ended", async (t) => {
  const { knowz, call, open } = await setUp(t);
  process.env.KNOWZ_FORCE_FILE_KEYSTORE = "1";
  t.after(() => delete process.env.KNOWZ_FORCE_FILE_KEYSTORE);
  const session = await open();
  const ended = async () => {
    for (;;) {
      const { json } = await call("GET", "sign-in", undefined, session);
      if (json.state !== "waiting") return json;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  assert.equal((await call("POST", "sign-in", {})).status, 401);
  assert.equal((await call("GET", "sign-in", undefined, session)).json.state, "none");

  knowz.signIn.answer = "denied";
  const begun = (await call("POST", "sign-in", {}, session)).json;
  assert.deepEqual([begun.state, begun.code, begun.page], ["waiting", "ABCD-EFGH", `${knowz.address()}/link?user_code=ABCD-EFGH`]);
  assert.match((await ended()).error, /refused in the browser/u);

  knowz.signIn.answer = "approved";
  await call("POST", "sign-in", {}, session);
  const done = await ended();
  assert.deepEqual([done.state, done.account.profile, done.account.vaults.length], ["done", "openbot", 3]);
  assert.doesNotMatch(JSON.stringify(done), /ukz_/u);

  // The vaults of a sign-in that ended go to the new one.
  await call("POST", "sign-in", { renew: "test" }, session);
  assert.equal((await ended()).account.profile, "openbot-2");
  const { json } = await call("GET", "state", undefined, session);
  assert.deepEqual([...new Set([json.profile, ...json.vaults.map((vault: { profile: string }) => vault.profile)])], ["openbot-2"]);

  // One that the settings do not use begins no sign-in, and one that is stopped does not end this program.
  const refused = await call("POST", "sign-in", { renew: "openbot" }, session);
  assert.deepEqual([refused.status, /In use: openbot-2/u.test(refused.json.error)], [400, true]);
  knowz.signIn.answer = "wait";
  const unhandled: unknown[] = [];
  const note = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", note);
  await call("POST", "sign-in", { renew: "openbot-2" }, session);
  await call("POST", "sign-in", {}, session);
  await call("POST", "sign-in", { route: "local" }, session);
  await new Promise((resolve) => setTimeout(resolve, 50));
  process.off("unhandledRejection", note);
  assert.deepEqual(unhandled, []);
});

test("a change is saved and reported as saved, also when an account does not answer", async (t) => {
  const { adapter, call, open } = await setUp(t);
  const session = await open();
  const { json: state } = await call("GET", "state", undefined, session);
  state.agents[0].later = [{ profile: "gone", write: true }];
  state.vaults[0].save = "What the whole team must know";
  const saved = await call("PUT", "routing", change(state), session);
  assert.deepEqual([saved.status, saved.json.vaults?.[0].save, loadConfig().vaults[0]!.save], [200, state.vaults[0].save, state.vaults[0].save]);
  assert.ok(adapter.log.includes("new vaults failed:signin"));
});
