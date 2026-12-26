import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { profiles, readSecret, saveSecret } from "../src/credentials.ts";
import { MemoryError } from "../src/errors.ts";
import { begin, open } from "../src/store-mcp.ts";
import { approve, type Fault, FakeMcp, signInTo, throwawayFolder, toolResult } from "./fake-mcp.ts";

/** What the list of tests for all ways (matrix-mcp.test.ts) does not reach: the sign-in, its renewal, and odd answers. */

const DAY_MS = 24 * 60 * 60_000;
const RENEW = /run `knowz-openbot account renew` in a terminal/u;

async function start(t: TestContext) {
  const server = new FakeMcp();
  await server.start();
  t.after(() => server.stop());
  return { server, folder: throwawayFolder(t) };
}

async function signedIn(t: TestContext) {
  const { server, folder } = await start(t);
  const vault = server.addVault("Home");
  const profile = await signInTo(server);
  server.requests.length = 0;
  return { server, folder, vault, profile, store: open(profile, {}) };
}

const failOnce = (match: string, act: Fault["act"]): Fault => ({ match, times: 1, act });
/** As if time went by for the saved sign-in. */
const change = async (profile: string, patch: object) => saveSecret(profile, JSON.stringify({ ...JSON.parse(await readSecret(profile)), ...patch }));
const lockOf = (folder: string, profile: string) => join(folder, "accounts", `renew-${profile}.lock`);

/** The error of a call that must fail. Its words, its cause and its stack have nothing that the server keeps secret. */
async function failure(server: FakeMcp, run: Promise<unknown>): Promise<MemoryError> {
  const error = await run.then(() => assert.fail("It did not fail."), (reason: unknown) => reason);
  assert.ok(error instanceof MemoryError, inspect(error));
  const all = inspect(error, { depth: 10, showHidden: true });
  for (const secret of [...server.secrets, "secret internal detail"]) assert.ok(!all.includes(secret), `A secret is in: ${all}`);
  return error;
}

test("the sign-in: only the answer with the right state counts, and the settings get no secret", async (t) => {
  const { server, folder } = await start(t);
  const { page, code, done } = await begin({ url: server.address() });
  assert.equal(code, "");
  const asked = new URL(page).searchParams;
  assert.equal(asked.get("code_challenge_method"), "S256");
  assert.equal(asked.get("scope"), "openid email mcp:read mcp:write");
  const callback = new URL(asked.get("redirect_uri")!);
  assert.equal(callback.hostname, "127.0.0.1");

  // Any page in the browser can send these, so they must not end the sign-in.
  for (const query of ["", "?error=access_denied", "?code=stolen&state=guess"]) {
    const shown = await fetch(`${callback.href}${query}`);
    assert.equal(shown.status, 400);
    assert.match(await shown.text(), /does not belong to a sign-in/u);
  }
  assert.equal(server.count("POST /oauth/token"), 0);

  const shown = await approve(page);
  assert.deepEqual([shown.status, /You can close this page/u.test(shown.text)], [200, true]);
  const profile = await done;
  assert.equal(profile, "openbot");
  await assert.rejects(fetch(callback), "the port is closed after one answer");

  const settings = readFileSync(join(folder, "accounts", "config.json"), "utf8");
  const { made: _made, ...entry } = JSON.parse(settings).profiles.openbot;
  assert.deepEqual(entry, { route: "mcp", mcpUrl: server.address() });
  for (const secret of server.secrets) assert.ok(!`${settings}${shown.text}`.includes(secret));
  assert.deepEqual(await open(profile, {}).account(), { workspace: "Knowz", email: "bot@example.com" });
  assert.equal(await signInTo(server), "openbot-2");
});

test("the sign-in fails without an account when the answer is not right", async (t) => {
  const { server } = await start(t);
  const cases: [string, (answer: URL) => void, RegExp][] = [
    ["refused by the person", ({ searchParams }) => (searchParams.delete("code"), searchParams.set("error", "access_denied")), /refused in the browser/u],
    ["another error", ({ searchParams }) => (searchParams.delete("code"), searchParams.set("error", "<b>server_error</b>")), /did not give a sign-in/u],
    ["another server", ({ searchParams }) => searchParams.set("iss", "https://evil.example"), /came from another server/u],
    ["no server named", ({ searchParams }) => searchParams.delete("iss"), /came from another server/u],
    ["another code", ({ searchParams }) => searchParams.set("code", "mcp_code_other"), /does not understand/u],
  ];
  for (const [name, edit, expected] of cases) {
    const { page, done } = await begin({ url: server.address() });
    const failed = failure(server, done);
    const shown = await approve(page, edit);
    const error = await failed;
    assert.match(error.message, expected, name);
    assert.match(error.message, /Nothing was changed\./u, name);
    assert.deepEqual([shown.status, shown.text.includes("server_error")], [400, false], name);
  }
  assert.deepEqual(profiles(), []);
});

test("cancel closes the port, and an address without https is for this computer only", async (t) => {
  const { server } = await start(t);
  const { page, done, cancel } = await begin({ url: `${server.address()}/mcp` });
  const failed = failure(server, done);
  cancel();
  assert.match((await failed).message, /was stopped\. Nothing was changed\./u);
  await assert.rejects(approve(page), TypeError);
  assert.deepEqual(profiles(), []);
  await assert.rejects(begin({ url: "http://knowz.example" }), MemoryError);
});

test("a server that cannot be reached or gives odd answers ends the sign-in with a clear failure", async (t) => {
  const { server } = await start(t);
  const evil = { issuer: "https://evil.example", authorization_endpoint: "https://evil.example/a", token_endpoint: "https://evil.example/t", response_types_supported: ["code"] };
  const plain = { ...evil, issuer: server.address(), token_endpoint: "http://knowz.example/t" };
  const cases: [string, Fault["act"], string][] = [
    ["", "drop-before", "network"],
    ["GET /.well-known/oauth-authorization-server", { status: 200, body: "<html>" }, "signin"],
    ["GET /.well-known/oauth-authorization-server", { status: 200, body: JSON.stringify(evil) }, "signin"],
    ["GET /.well-known/oauth-authorization-server", { status: 200, body: JSON.stringify(plain) }, "config"],
    ["POST /oauth/register", { status: 429 }, "limit"],
    ["POST /oauth/register", { status: 500 }, "signin"],
  ];
  for (const [match, act, kind] of cases) {
    server.faults = [{ match, times: Infinity, act }];
    // A sign-in that begins all the same must not keep its port open after this test.
    const error = await failure(server, begin({ url: server.address() }).then(({ cancel, done }) => (done.catch(() => undefined), cancel())));
    assert.equal(error.kind, kind, `${match}: ${error.message}`);
    assert.match(error.message, /Nothing was changed\./u);
  }
});

test("the sign-in is renewed some time before its end, and once for all calls at the same moment", async (t) => {
  const { server, profile, store } = await signedIn(t);
  await store.listVaults();
  assert.equal(server.count("POST /oauth/token"), 0);

  await change(profile, { from: Date.now() - 29 * DAY_MS, until: Date.now() + DAY_MS / 2 });
  const [one, two] = [open(profile, {}), open(profile, {})];
  await Promise.all([one, two, one, two].map((each) => each.listVaults()));
  assert.equal(server.count("POST /oauth/token"), 1);
  assert.equal(JSON.parse(await readSecret(profile)).refresh, server.tokens!.refresh);

  // The first client still has the old token in memory. It takes the new one that the others saved.
  await store.listVaults();
  assert.equal(server.count("POST /oauth/token"), 1);
});

test("two programs that renew at the same moment make one renewal", async (t) => {
  const { server, folder, profile } = await signedIn(t);
  await change(profile, { until: Date.now() - 1 });
  const module = fileURLToPath(new URL("../src/store-mcp.ts", import.meta.url));
  const program = `const { open } = await import(${JSON.stringify(module)}); console.log((await open(${JSON.stringify(profile)}, {}).listVaults()).length);`;
  const run = () =>
    new Promise<string>((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", program], { env: process.env });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      child.on("close", () => resolve(output.trim()));
    });
  assert.deepEqual(await Promise.all([run(), run(), run()]), ["1", "1", "1"]);
  assert.equal(server.count("POST /oauth/token"), 1);
  assert.equal(existsSync(lockOf(folder, profile)), false);
});

test("a lock of a program that was stopped does not stay", async (t) => {
  const { server, folder, profile, store } = await signedIn(t);
  await change(profile, { until: Date.now() - 1 });
  const lock = lockOf(folder, profile);
  writeFileSync(lock, "left behind");
  const old = Date.now() / 1_000 - 61;
  utimesSync(lock, old, old);
  await store.listVaults();
  assert.equal(server.count("POST /oauth/token"), 1);
  assert.equal(existsSync(lock), false);
});

test("a token that the server refuses is renewed once, and a save with it is made once", async (t) => {
  const { server, vault, profile, store } = await signedIn(t);
  await change(profile, { access: "mcp_access_old" });
  await store.createItem(vault, "Once", "Saved once.");
  assert.equal(server.count("POST /oauth/token"), 1);
  assert.deepEqual(server.textsIn(vault), ["Saved once."]);

  // A server that refuses every token must not make this go on for ever.
  server.faults = [{ match: "tools/call", times: Infinity, act: { status: 401 } }, { match: "initialize", times: Infinity, act: { status: 401 } }];
  server.requests.length = 0;
  const error = await failure(server, store.listVaults());
  assert.equal(error.kind, "signin");
  assert.equal(server.count("POST /oauth/token"), 1);
});

test("a sign-in that ended says how to sign in again, and a server with trouble does not end it", async (t) => {
  const { server, profile, store } = await signedIn(t);
  // While the old token works, a renewal that fails is no problem, and is not tried again with each call.
  await change(profile, { until: Date.now() + 60_000 });
  server.faults = [{ match: "POST /oauth/token", times: Infinity, act: { status: 503 } }];
  await store.listVaults();
  const attempts = server.count("POST /oauth/token");
  await store.listVaults();
  assert.equal(server.count("POST /oauth/token"), attempts);

  await change(profile, { until: Date.now() - 1 });
  const trouble = await failure(server, open(profile, {}).listVaults());
  assert.equal(trouble.kind, "server");

  // The words of the server could name a token.
  server.faults = [failOnce("POST /oauth/token", { status: 400, body: JSON.stringify({ error: "invalid_grant", error_description: `${server.tokens!.refresh} is expired` }) })];
  const ended = await failure(server, open(profile, {}).listVaults());
  assert.equal(ended.kind, "signin");
  assert.match(ended.message, RENEW);

  server.faults = [];
  assert.equal((await open(profile, {}).listVaults()).length, 1);
  await saveSecret(profile, `{"access":"${server.tokens!.access}"`);
  assert.match((await failure(server, open(profile, {}).listVaults())).message, RENEW);
});

test("one session serves all calls, and a session that the server forgot is made again", async (t) => {
  const { server, vault, store } = await signedIn(t);
  await Promise.all([store.listVaults(), store.listVaults()]);
  assert.equal(server.count("initialize"), 1);
  server.sessions.clear();
  await Promise.all([store.createItem(vault, "One", "One."), store.listVaults()]);
  assert.equal(server.textsIn(vault).length, 1);
  assert.ok(server.count("initialize") <= 3);
  await store.listVaults();

  // A server without this address must not look like a note that is gone.
  server.faults = [{ match: "", times: Infinity, act: { status: 404 } }];
  assert.equal((await failure(server, store.getItem("0b0b0b0b-0000-4000-8000-000000000000"))).kind, "server");
});

test("a busy server gets the wait that it asks for, and a long wait is a failure at once", async (t) => {
  const { server, vault, store } = await signedIn(t);
  await store.listVaults();
  const busy = (retryAfterSeconds: number) => ({ result: toolResult({ error: "Too many requests", statusCode: 429, retryAfterSeconds }) });
  server.faults = [failOnce("tools/call create_knowledge", { status: 429, retryAfter: "0" }), failOnce("tools/call create_knowledge", busy(0))];
  await store.createItem(vault, "Once", "Saved after a wait.");
  assert.deepEqual(server.textsIn(vault), ["Saved after a wait."]);

  server.requests.length = 0;
  server.faults = [failOnce("tools/call list_vaults", busy(60))];
  assert.equal((await failure(server, store.listVaults())).kind, "limit");
  assert.equal(server.count("tools/call"), 1);
});

test("a lost answer: a read is repeated once, and a save is not", async (t) => {
  const { server, vault, profile } = await signedIn(t);
  const store = open(profile, { timeoutMs: 300 });
  await store.listVaults();
  server.faults = [failOnce("tools/call list_vaults", "hang")];
  assert.equal((await store.listVaults()).length, 1);

  for (const act of ["drop-after", "hang", { status: 502 }, { result: toolResult({ error: "Upstream error", statusCode: 504 }) }] as Fault["act"][]) {
    server.requests.length = 0;
    server.faults = [failOnce("tools/call create_knowledge", act)];
    const error = await failure(server, store.createItem(vault, "Lost", "Lost."));
    assert.equal(error.kind, "unconfirmed", JSON.stringify(act));
    assert.equal(server.count("tools/call create_knowledge"), 1);
  }
});

test("odd answers and failures of a tool get a kind, and no word of the server goes on", async (t) => {
  const { server, vault, store } = await signedIn(t);
  await store.listVaults();
  const sentence = (error: string, more = {}) => toolResult({ error, message: "secret internal detail", ...more });
  const cases: [string, unknown, string][] = [
    ["not JSON", toolResult("secret internal detail"), "server"],
    ["a list", toolResult([]), "server"],
    ["no content", { content: [] }, "server"],
    ["a picture", { content: [{ type: "image", data: "", mimeType: "image/png" }] }, "server"],
    ["not a result", { odd: true }, "server"],
    ["another form", toolResult({ vaults: "secret internal detail" }), "server"],
    ["an error of the tool", { ...toolResult({ error: "secret internal detail" }), isError: true }, "server"],
    ["a tool that is missing", sentence("Tool not found", { statusCode: 404 }), "server"],
    ["no access", sentence("Write access denied to the specified vault"), "forbidden"],
    ["a limit", toolResult({ error: "Failed to create vault", message: "Vault limit reached (10). secret internal detail" }), "limit"],
    ["a note in work", sentence("Failed to update knowledge item"), "busy"],
    ["the sign-in", sentence("Unauthorized", { statusCode: 401 }), "signin"],
  ];
  for (const [name, result, kind] of cases) {
    server.faults = [{ match: "tools/call list_vaults", times: Infinity, act: { result } }];
    const error = await failure(server, store.listVaults());
    assert.equal(error.kind, kind, `${name}: ${error.message}`);
  }
  server.faults = [];
  assert.equal(await store.getItem("0b0b0b0b-0000-4000-8000-000000000000"), null);
  assert.equal(await store.getItem("nonsense"), null);
  // Knowz gives an empty list for a vault that is gone.
  assert.equal((await failure(server, store.listItems("0b0b0b0b-0000-4000-8000-000000000000", 1, 10))).kind, "not-found");
  assert.deepEqual(await store.listItems(vault, 1, 10), { items: [], total: 0 });
  // Knowz names no person whose email is not verified. The memories work all the same.
  server.faults = [failOnce("GET /oauth/userinfo", { status: 403, body: JSON.stringify({ error: "access_denied" }) })];
  assert.deepEqual(await store.account(), { workspace: "Knowz", email: "" });
  // The token goes to the server that gave it, and to no other one that it names.
  server.userinfoAt = "https://evil.example";
  assert.match((await failure(server, store.account())).message, /names another server/u);
});

test("a note is found by its title when the index has not seen it, and also when it is old", async (t) => {
  const { server, vault, store } = await signedIn(t);
  const text = "100% of [the] keys, \u201Cold\u201D and new.";
  const old = server.addItem(vault, text);
  server.addItem(server.addVault("Other"), text);
  server.indexed = false;
  assert.deepEqual(await store.wordSearch(vault, text, 5), [{ id: old, start: text }]);
  for (let count = 0; count < 100; count += 1) server.addItem(vault, `Filler ${count}`);
  assert.deepEqual(await store.wordSearch(vault, text, 5), [{ id: old, start: text }]);
  assert.deepEqual(await store.wordSearch(vault, "Never written", 5), []);
});

test("a new text keeps the summary of a note that has one", async (t) => {
  const { server, vault, store } = await signedIn(t);
  const id = await store.createItem(vault, "Plain", "Plain.");
  assert.equal(server.last.get("create_knowledge")!.enrichment, false);
  await store.updateItem(id, { content: "Changed.", changeReason: "Test" });
  assert.equal(server.last.get("update_knowledge")!.enrichment, false);
  server.items.get(id)!.summary = "In short.";
  await store.updateItem(id, { content: "Changed again.", changeReason: "Test" });
  assert.equal(server.last.get("update_knowledge")!.enrichment, true);
});

test("a vault with a summary and the graph asks for both, with each new note and each new text", async (t) => {
  const { server, vault, store } = await signedIn(t);
  const all = { index: true, summary: true, graph: true };
  const id = await store.createItem(vault, "Plain", "Plain.", undefined, all);
  assert.equal(server.last.get("create_knowledge")!.enrichment, true);
  // The summary is not there yet, and a correction must not stop it.
  await store.updateItem(id, { content: "Changed.", changeReason: "Test" }, all);
  assert.equal(server.last.get("update_knowledge")!.enrichment, true);
});

test("what the tools of Knowz cannot do is refused before any request", async (t) => {
  const { server, vault, store } = await signedIn(t);
  assert.deepEqual(store.lacks, ["forget", "origins", "steps", "names"]);
  const origin = { path: "openbot/1", writtenAt: "2026-12-01T00:00:00Z" } as never;
  for (const run of [() => store.deleteItem("1"), () => store.listOrigins(), () => store.listOwn(vault), () => store.namesIn("1"), () => store.process("1", { index: true, summary: true, graph: true }), () => store.createItem(vault, "Old", "Old.", origin)]) {
    const error = await failure(server, run());
    assert.equal(error.kind, "unsupported");
    assert.match(error.message, /Nothing was changed\./u);
  }
  assert.deepEqual(server.requests, []);
});
