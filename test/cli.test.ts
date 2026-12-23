import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createCipheriv, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { FakeKnowz } from "./fake-knowz.ts";
import { callTool, texts } from "./helpers.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

/** Writes a sign-in the way the Knowz CLI does when the computer has no keychain. */
function writeSignIn(directory: string, profile: string, apiUrl: string, key: string): void {
  mkdirSync(directory, { recursive: true });
  const installSalt = randomBytes(32);
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const wrapping = scryptSync(Buffer.concat([installSalt, Buffer.from(hostname())]), salt, 32, {
    N: 1 << 15,
    r: 8,
    p: 1,
    maxmem: 96 * 1024 * 1024,
  });
  const cipher = createCipheriv("aes-256-gcm", wrapping, nonce);
  const ct = Buffer.concat([cipher.update(JSON.stringify({ [profile]: key }), "utf8"), cipher.final()]);
  const base64 = (value: Buffer) => value.toString("base64");
  writeFileSync(join(directory, ".install-salt"), base64(installSalt));
  writeFileSync(join(directory, "credential-backend"), "encrypted-file");
  writeFileSync(
    join(directory, "credentials.enc"),
    JSON.stringify({ v: 1, mode: "machine-bound", salt: base64(salt), nonce: base64(nonce), ct: base64(ct), tag: base64(cipher.getAuthTag()) }),
  );
  writeFileSync(join(directory, "config.json"), JSON.stringify({ activeProfile: profile, profiles: { [profile]: { apiUrl } } }));
}

async function setUp(t: TestContext) {
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  const home = mkdtempSync(join(tmpdir(), "knowz-openbot-cli-"));
  writeSignIn(join(home, ".knowz"), "bot", apiUrl, knowz.key);
  t.after(async () => {
    await knowz.stop();
    rmSync(home, { recursive: true, force: true });
  });
  const { KNOWZ_CONFIG_DIR: _c, KNOWZ_OPENBOT_DIR: _d, KNOWZ_FORCE_FILE_KEYSTORE: _f, ...rest } = process.env;
  const env = { ...rest, HOME: home, KNOWZ_OPENBOT_SERVICE: "io.knowz.openbot-memory.test" };
  // The fake server runs in this process, so the command must not block it.
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn(process.execPath, [CLI, ...args], { env });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("close", (code) => resolve({ code, out }));
    });
  return { knowz, home, env, run, config: () => JSON.parse(readFileSync(join(home, ".knowz/openbot-memory/config.json"), "utf8")) };
}

async function freePort(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return String(port);
}

test("setup, serve, doctor and uninstall work from nothing", async (t) => {
  const { knowz, home, env, run, config } = await setUp(t);
  const port = await freePort();
  assert.match((await run("doctor")).out, /not set up/u);
  assert.equal((await run("setup", "--profile", "bot", "--port", port)).code, 0);
  const added = await run("agent", "add", "helper", "--create-vault", "--print-key");
  const key = /kob_\S+/u.exec(added.out)?.[0] ?? "";
  assert.match(added.out, new RegExp(`http://127.0.0.1:${port}/mcp`, "u"));

  const settings = join(home, ".knowz/openbot-memory/config.json");
  assert.equal(statSync(settings).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(settings, "utf8"), /kob_|ukz_/u);

  const stopped = await run("doctor");
  assert.equal(stopped.code, 1);
  assert.match(stopped.out, /FAIL {2}adapter: Nothing answers/u);

  const server = spawn(process.execPath, [CLI, "serve"], { env });
  t.after(() => server.kill());
  await new Promise((resolve) => server.stdout.once("data", resolve));
  const healthy = await run("doctor");
  assert.equal(healthy.code, 0, healthy.out);
  assert.match(healthy.out, /ok {4}save and recall as helper: saved, found by meaning and deleted again/u);
  assert.equal(knowz.items.size, 0);

  // A new agent works without a restart, and a replaced key stops at once.
  const other = /kob_\S+/u.exec((await run("agent", "add", "other", "--create-vault", "--print-key")).out)![0];
  const url = `http://127.0.0.1:${port}/mcp`;
  await callTool(url, other, "retain", { content: "Works at once." });
  assert.deepEqual(texts(await callTool(url, other, "recall", { query: "works" })), ["Works at once."]);
  await run("agent", "key", "helper", "--print-key");
  await assert.rejects(callTool(url, key, "recall", { query: "x" }), /not valid/u);

  const vaultId = config().agents[0].vaultId;
  const removed = await run("uninstall");
  assert.match(removed.out, new RegExp(`stay in the Knowz vault ${vaultId}`, "u"));
  assert.equal(existsSync(join(home, ".knowz/openbot-memory")), false);
  assert.equal(existsSync(join(home, ".knowz/credentials.enc")), true);
  assert.equal(knowz.vaults.size, 2);

  // After a new install, the old memories are one option away.
  await run("setup", "--profile", "bot");
  const again = await run("agent", "add", "helper", "--create-vault");
  assert.equal(again.code, 1);
  assert.match(again.out, new RegExp(`already has a vault .*--vault ${vaultId}`, "u"));
  assert.equal((await run("agent", "add", "helper", "--vault", vaultId, "--print-key")).code, 0);
});

test("the management tools also work as a local command, and only through the running adapter", async (t) => {
  const { env, run } = await setUp(t);
  const port = await freePort();
  await run("setup", "--profile", "bot", "--port", port);
  const key = /kob_\S+/u.exec((await run("agent", "add", "helper", "--create-vault", "--print-key")).out)![0];
  const connect = async (withKey: string) => {
    const client = new Client({ name: "openbot", version: "1" });
    t.after(() => client.close());
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [CLI, "tools"],
        env: { ...(env as Record<string, string>), KNOWZ_OPENBOT_KEY: withKey },
        stderr: "ignore",
      }),
    );
    return client;
  };
  await assert.rejects(connect(key), /does not answer.*service install/u);

  const server = spawn(process.execPath, [CLI, "serve"], { env });
  t.after(() => server.kill());
  await new Promise((resolve) => server.stdout.once("data", resolve));
  await callTool(`http://127.0.0.1:${port}/mcp`, key, "retain", { content: "The plant needs water on Mondays." });
  const client = await connect(key);
  assert.deepEqual(
    (await client.listTools()).tools.map((tool) => tool.name).sort(),
    ["knowz_memory_correct", "knowz_memory_forget", "knowz_memory_list", "knowz_memory_share", "knowz_memory_status"],
  );
  const listed = (await client.callTool({ name: "knowz_memory_list", arguments: {} })).content as { text: string }[];
  assert.match(listed[0]!.text, /plant needs water/u);
  await assert.rejects(connect("kob_wrong"), /not valid/u);
});

test("uninstall and skill install leave files of others alone", async (t) => {
  const { home, env, run } = await setUp(t);
  Object.assign(env, { KNOWZ_OPENBOT_DIR: home });
  const skill = join(home, ".agents/skills/knowz-memory/SKILL.md");
  mkdirSync(join(skill, ".."), { recursive: true });
  writeFileSync(skill, "A skill from somebody else.");
  writeFileSync(join(home, "letter.txt"), "Mine.");
  await run("setup", "--profile", "bot");
  assert.match((await run("skill", "install")).out, /is a different skill/u);
  await run("uninstall");
  assert.equal(readFileSync(skill, "utf8"), "A skill from somebody else.");
  assert.equal(existsSync(join(home, "letter.txt")), true);
  assert.equal(existsSync(join(home, "config.json")), false);
});

test("a vault that already has notes gives a warning", async (t) => {
  const { knowz, run } = await setUp(t);
  await run("setup", "--profile", "bot");
  const vault = knowz.addVault("mine");
  const note = { id: randomUUID(), title: "Note", content: "Note", vaultId: vault, filePath: null, updatedAt: "" };
  knowz.items.set(note.id, note);
  assert.match((await run("agent", "add", "one", "--vault", vault, "--print-key")).out, /already has 1 note.*read, change and delete/u);
});

test("the doctor names the broken part", async (t) => {
  const { knowz, run } = await setUp(t);
  await run("setup", "--profile", "bot");
  await run("agent", "add", "helper", "--create-vault", "--print-key");
  knowz.key = "ukz_other";
  assert.match((await run("doctor")).out, /FAIL {2}sign-in: .*expired or was revoked/u);
  knowz.key = "ukz_test";
  knowz.vectorSearch = true;
  [...knowz.vaults.values()][0]!.canWrite = false;
  assert.match((await run("doctor", "--read-only")).out, /FAIL {2}vaults of helper: .*cannot write/u);
});

test("setup refuses choices that would mix memories or lose the sign-in", async (t) => {
  const { knowz, run, config } = await setUp(t);
  assert.match((await run("setup", "--profile", "nobody")).out, /no profile "nobody".*knowz login --sso --profile nobody/u);
  await run("setup", "--profile", "bot");
  const vault = knowz.addVault("mine");
  await run("agent", "add", "one", "--vault", vault, "--print-key");
  assert.match((await run("agent", "add", "two", "--vault", vault)).out, /use the same vault/u);
  assert.match((await run("shared", "add", "team", "--vault", vault)).out, /use the same vault/u);
  assert.match((await run("agent", "add", "one", "--create-vault")).out, /in use/u);
  assert.match((await run("agent", "add", "private", "--create-vault")).out, /reserved/u);
  assert.match((await run("agent", "add", "three")).out, /--create-vault, or --vault/u);
  assert.equal(config().agents.length, 1);
  assert.equal(knowz.vaults.size, 1);
});

test("grants are explicit and can be read only", async (t) => {
  const { run, config } = await setUp(t);
  await run("setup", "--profile", "bot");
  await run("agent", "add", "one", "--create-vault", "--print-key");
  await run("shared", "add", "team", "--create-vault");
  assert.deepEqual(config().shared[0].grants, []);
  await run("shared", "grant", "team", "one", "--read-only");
  assert.equal(config().shared[0].grants[0].write, false);
  await run("shared", "grant", "team", "one");
  assert.deepEqual(config().shared[0].grants.map((grant: { write: boolean }) => grant.write), [true]);
  assert.match((await run("agent", "list")).out, /shared: team \(read and write\)/u);
  await run("agent", "remove", "one");
  assert.deepEqual(config().shared[0].grants, []);
});

test("the login service file is a valid property list", { skip: process.platform !== "darwin" }, () => {
  const script = `import { servicePlist } from ${JSON.stringify(new URL("../src/service.ts", import.meta.url).href)}; process.stdout.write(servicePlist());`;
  const plist = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, KNOWZ_CONFIG_DIR: "/tmp/a & <b>" },
  }).stdout;
  const parsed = spawnSync("plutil", ["-convert", "json", "-o", "-", "-"], { input: plist });
  const value = JSON.parse(parsed.stdout.toString());
  assert.equal(value.EnvironmentVariables.KNOWZ_CONFIG_DIR, "/tmp/a & <b>");
  assert.equal(value.ProgramArguments.at(-1), "serve");
  // A versioned folder, such as the one of Homebrew, is gone after the next Node.js update.
  const onPath = spawnSync("/usr/bin/which", ["node"]).stdout.toString().trim();
  if (realpathSync(onPath) === process.execPath) assert.equal(value.ProgramArguments[0], onPath);
});
