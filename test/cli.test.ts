import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { FakeKnowz } from "./fake-knowz.ts";
import { callTool, texts } from "./helpers.ts";
import { CLI, freePort, writeSignIn } from "./sign-in.ts";

async function setUp(t: TestContext) {
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  const home = mkdtempSync(join(tmpdir(), "knowz-openbot-cli-"));
  writeSignIn(join(home, ".knowz"), "bot", apiUrl, knowz.key);
  t.after(async () => {
    await knowz.stop();
    rmSync(home, { recursive: true, force: true });
  });
  const { KNOWZ_CONFIG_DIR: _c, KNOWZ_OPENBOT_DIR: _d, ...rest } = process.env;
  // Tests use no keychain and open no browser.
  const env = { ...rest, HOME: home, KNOWZ_OPENBOT_SERVICE: "io.knowz.openbot-memory.test", KNOWZ_OPENBOT_APPLICATIONS: join(home, "Applications"), KNOWZ_FORCE_FILE_KEYSTORE: "1", BROWSER: "none" };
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

test("start, serve, doctor and uninstall work from nothing", async (t) => {
  const { knowz, home, env, run, config } = await setUp(t);
  const port = await freePort();
  assert.match((await run("doctor")).out, /not set up/u);
  assert.equal((await run("start", "--manual", "--account", "bot", "--private", "--port", port)).code, 0);
  const added = await run("agent", "add", "helper", "--print-key");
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
  const other = /kob_\S+/u.exec((await run("agent", "add", "other", "--print-key")).out)![0];
  const url = `http://127.0.0.1:${port}/mcp`;
  await callTool(url, other, "retain", { content: "Works at once." });
  assert.deepEqual(texts(await callTool(url, other, "recall", { query: "works" })), ["Works at once."]);
  await run("agent", "key", "helper", "--print-key");
  await assert.rejects(callTool(url, key, "recall", { query: "x" }), /not valid/u);

  const vaultId = config().vaults[0].vaultId;
  const removed = await run("uninstall");
  assert.match(removed.out, new RegExp(`stay in the Knowz vault ${vaultId}`, "u"));
  assert.equal(existsSync(join(home, ".knowz/openbot-memory")), false);
  assert.equal(existsSync(join(home, ".knowz/credentials.enc")), true);
  assert.equal(knowz.vaults.size, 2);

  // After a new install, an agent with the same name gets its old vault again.
  await run("start", "--manual", "--account", "bot", "--private");
  await run("agent", "add", "helper", "--print-key");
  assert.equal(config().vaults[0].vaultId, vaultId);
  assert.equal(knowz.vaults.size, 2);
});

test("the management tools also work as a local command, and only through the running adapter", async (t) => {
  const { env, run } = await setUp(t);
  const port = await freePort();
  await run("start", "--manual", "--account", "bot", "--private", "--port", port);
  const key = /kob_\S+/u.exec((await run("agent", "add", "helper", "--print-key")).out)![0];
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
    // Only on a Mac can the program open the settings page for the user.
    ["knowz_memory_correct", "knowz_memory_forget", "knowz_memory_list", "knowz_memory_read", "knowz_memory_save", "knowz_memory_search", ...(process.platform === "darwin" ? ["knowz_memory_settings"] : []), "knowz_memory_status"],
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
  await run("start", "--manual", "--account", "bot");
  assert.match((await run("skill", "install")).out, /is a different skill/u);
  await run("uninstall");
  assert.equal(readFileSync(skill, "utf8"), "A skill from somebody else.");
  assert.equal(existsSync(join(home, "letter.txt")), true);
  assert.equal(existsSync(join(home, "config.json")), false);
});

test("start without a terminal says what is missing, and makes nothing", async (t) => {
  const { knowz, home, run, config } = await setUp(t);
  const asked = await run("start", "--manual");
  assert.equal(asked.code, 1);
  assert.match(asked.out, /--account bot$/mu);
  assert.equal(knowz.requests.length, 0, "a sign-in that nobody chose is not opened");
  assert.match((await run("start", "--manual", "--account", "nobody")).out, /No Knowz sign-in fits "nobody"/u);
  assert.equal(existsSync(join(home, ".knowz/openbot-memory/config.json")), false);

  // All agents share one vault when nothing else is said.
  assert.match((await run("start", "--manual", "--account", "BOT")).out, /Knowz account: Test workspace \(bot@example\.com\)/u);
  assert.equal(config().profile, "bot");
  assert.equal(config().newAgents.main, "openbot-memory");
  assert.equal(knowz.vaults.size, 1);
  assert.match((await run("start", "--manual")).out, /settings stay as they are/u);
  assert.match((await run("vaults", "--account", "bot@example.com")).out, /OpenBot memory/u);
  assert.equal(knowz.vaults.size, 1);

  // A second computer finds the same vault by its ID, and never by accident.
  rmSync(join(home, ".knowz/openbot-memory"), { recursive: true });
  assert.match((await run("start", "--manual", "--account", "bot")).out, /already has a vault "OpenBot memory".*--vault /u);
});

test("one command changes several agents, and a word too many is refused", async (t) => {
  const { knowz, run, config } = await setUp(t);
  await run("start", "--manual", "--account", "bot");
  for (const name of ["Support", "Research", "Finance"]) await run("agent", "add", name);
  for (const name of ["Acme", "Rules"]) await run("vault", "add", name.toLowerCase(), "--vault", knowz.addVault(name));
  const access = () => Object.fromEntries([...config().agents, { ...config().newAgents, name: "new" }].map(({ name, main, also, later }) => [name, { main, also, later }]));
  const shared = { main: "openbot-memory", also: [], later: [] };

  assert.match((await run("agent", "set", "support", "Research", "--also", "acme", "--read", "rules", "--new-vaults", "read")).out, /Support: .*\n {2}Research: saves to openbot-memory, also uses acme, rules \(read only\), vaults made later in bot \(read only\)/u);
  const wide = { ...shared, also: [{ vault: "acme", write: true }, { vault: "rules", write: false }], later: [{ profile: "bot", write: false }] };
  assert.deepEqual(access(), { Support: wide, Research: wide, Finance: shared, new: shared });

  await run("agent", "set", "Finance", "--like", "Support", "--drop", "acme", "--new-vaults", "none");
  assert.deepEqual(access().Finance, { ...shared, also: [{ vault: "rules", write: false }] });
  await run("new-agents", "--like", "Support");
  await run("agent", "set", "--all", "--main", "acme");
  assert.deepEqual(access(), {
    Support: { ...wide, main: "acme", also: [{ vault: "rules", write: false }] },
    Research: { ...wide, main: "acme", also: [{ vault: "rules", write: false }] },
    Finance: { main: "acme", also: [{ vault: "rules", write: false }], later: [] },
    new: wide,
  });

  const before = JSON.stringify(config());
  for (const [args, message] of [
    [["agent", "set", "Support", "Nobody", "--main", "rules"], /no agent "Nobody"/u],
    [["agent", "set", "--main", "rules"], /agent set <agent>\.\.\. \| --all/u],
    [["agent", "set", "Support", "--new-vaults", "maybe"], /read, write, none/u],
    [["agent", "key", "Support", "Research"], /"Research" does not belong there/u],
    [["doctor", "now"], /"now" does not belong there/u],
  ] as const) {
    const refused = await run(...args);
    assert.equal(refused.code, 1, args.join(" "));
    assert.match(refused.out, message);
  }
  assert.equal(JSON.stringify(config()), before);
});

test("commands bind agents to vaults and write the rules", async (t) => {
  const { knowz, run, config } = await setUp(t);
  await run("start", "--manual", "--account", "bot");
  await run("agent", "add", "Shopper", "--print-key");
  const acme = knowz.addVault("Acme GmbH", { description: "Everything about Acme" });
  assert.match((await run("vaults")).out, new RegExp(`${acme} {2}Acme GmbH: Everything about Acme`, "u"));

  assert.match((await run("vault", "add", "acme", "--vault", acme)).out, /Belongs here: Everything about Acme/u);
  await run("vault", "add", "family", "--create", "Family", "--save", "Preferences and shopping");
  assert.equal((await run("vault", "set", "acme", "--search", "Any Acme question", "--children")).code, 0);
  assert.match((await run("agent", "set", "shopper", "--main", "family", "--read", "acme")).out, /saves to family, also uses acme \(read only\)/u);
  assert.match((await run("agent", "set", "shopper", "--also", "acme")).out, /also uses acme$/mu);
  await run("vault", "set", "family", "--rename", "home");
  await run("vault", "set", "acme", "--no-children");
  const shown = JSON.parse((await run("show", "--json")).out);
  assert.deepEqual(shown.agents, [{ name: "Shopper", main: "home", also: [{ vault: "acme", write: true }], later: [] }]);
  assert.deepEqual(
    shown.vaults.map((vault: Record<string, unknown>) => [vault.name, vault.account, vault.save, vault.search, vault.children]),
    [
      ["openbot-memory", "bot", "Memory that OpenBot agents use together.", "", false],
      ["acme", "bot", "Everything about Acme", "Any Acme question", false],
      ["home", "bot", "Preferences and shopping", "", false],
    ],
  );

  for (const [args, message] of [
    [["agent", "set", "shopper", "--main", "nowhere"], /no vault "nowhere"/u],
    [["agent", "set", "shopper", "--drop", "home"], /is the main vault/u],
    [["vault", "remove", "home"], /is the main vault of: Shopper/u],
    [["vault", "remove", "openbot-memory"], /New agents get/u],
    [["vault", "add", "again", "--vault", acme], /in the list twice/u],
    [["vault", "add", "Not Good", "--vault", acme], /lowercase letters/u],
    [["vault", "add", "both"], /--vault <id>, or --create/u],
    [["vault", "add", "family", "--create", "Family"], /already has a vault "Family"/u],
  ] as const) {
    const before = JSON.stringify(config());
    const refused = await run(...args);
    assert.equal(refused.code, 1, args.join(" "));
    assert.match(refused.out, message);
    assert.equal(JSON.stringify(config()), before);
  }
  assert.match((await run("vault", "set", "acme", "--protect")).out, /can only read it now: Shopper/u);
  assert.match((await run("show")).out, /acme \(protected\)[\s\S]*Shopper: saves to home, also uses acme \(read only\)/u);
  for (const [args, message] of [
    [["agent", "set", "shopper", "--also", "acme"], /"acme" is protected/u],
    [["agent", "set", "shopper", "--main", "acme"], /"acme" is the main vault of the agent "Shopper", so it cannot be protected/u],
    [["vault", "set", "home", "--protect"], /"home" is the main vault of the agent "Shopper", so it cannot be protected/u],
    [["new-agents", "acme"], /"acme" is the main vault of new agents, so it cannot be protected/u],
  ] as const) {
    const before = JSON.stringify(config());
    assert.match((await run(...args)).out, message);
    assert.equal(JSON.stringify(config()), before);
  }
  await run("vault", "set", "acme", "--no-protect");
  assert.match((await run("agent", "set", "shopper", "--also", "acme")).out, /also uses acme$/mu);
  assert.match((await run("vault", "add", "rulings", "--vault", knowz.addVault("Rulings"), "--protect")).out, /agent set <agent> --read rulings/u);
  assert.equal(config().vaults.at(-1).protected, true);
  await run("vault", "remove", "rulings");
  assert.equal((await run("vault", "remove", "acme")).code, 0);
  assert.deepEqual(config().agents[0].also, []);
  assert.match((await run("new-agents", "private")).out, /New agents: saves to a new vault for each/u);
});

test("each vault says what Knowz makes from its memories, also from those that are there already", async (t) => {
  const { knowz, run, config } = await setUp(t);
  await run("start", "--manual", "--account", "bot");
  const chosen = (name: string) => config().vaults.find((vault: { name: string }) => vault.name === name).processing;
  const usual = { index: true, summary: false, summaryFrom: 2000, graph: false };
  assert.deepEqual(chosen("openbot-memory"), usual);

  const acme = knowz.addVault("Acme");
  assert.match((await run("vault", "add", "acme", "--vault", acme, "--summary", "--graph")).out, /Knowz makes from new memories: chunks and search index, entities and graph, summary from 2000 characters\./u);
  assert.deepEqual(chosen("acme"), { ...usual, summary: true, graph: true });
  const changed = await run("vault", "set", "acme", "--no-graph");
  assert.match(changed.out, /Knowz makes from new memories: chunks and search index, summary from 2000 characters\.[\s\S]*vault process acme/u);
  assert.deepEqual(chosen("acme"), { ...usual, summary: true });
  assert.doesNotMatch((await run("vault", "set", "acme", "--save", "Acme things")).out, /Knowz makes/u);
  assert.match((await run("vault", "set", "acme", "--no-index", "--no-summary")).out, /Knowz makes from new memories: nothing\. Agents find them by words only\./u);
  // A length also asks for the summary.
  assert.match((await run("vault", "set", "acme", "--index", "--summary-from", "0")).out, /chunks and search index, summary\./u);
  assert.deepEqual(chosen("acme"), { ...usual, summary: true, summaryFrom: 0 });
  for (const wrong of ["long", "-1", "8001", "1.5", ""]) assert.match((await run("vault", "set", "acme", `--summary-from=${wrong}`)).out, /--summary-from needs a number of characters from 0 to 8000/u);
  assert.match((await run("vault", "set", "acme", "--no-summary", "--summary-from", "9")).out, /do not go together/u);
  await run("vault", "set", "acme", "--summary-from", "5");
  const shown = await run("show");
  assert.match(shown.out, /openbot-memory .*\n.*\n {4}Knowz makes: chunks and search index\n/u);
  assert.match(shown.out, /acme .*\n.*\n {4}Knowz makes: chunks and search index, summary from 5 characters\n/u);
  assert.deepEqual(JSON.parse((await run("show", "--json")).out).vaults[1].processing, { ...usual, summary: true, summaryFrom: 5 });

  const note = (more: object) => {
    const id = randomUUID();
    knowz.items.set(id, { id, title: "A note", content: "A note", vaultId: acme, filePath: `openbot-memory/${id}`, updatedAt: "2026-12-01T00:00:00Z", ...more });
    return id;
  };
  assert.match((await run("vault", "process", "acme")).out, /no memory of an OpenBot agent/u);
  const ids = [note({}), note({ filePath: "openbot-memory/from-openbot/m1" })];
  note({ filePath: "docs/written-by-a-person.md" });
  const asked = await run("vault", "process", "acme");
  assert.equal(asked.code, 0, asked.out);
  assert.match(asked.out, /2 memories of OpenBot agents in "acme"\. Knowz would make: chunks and search index, summary from 5 characters\.[\s\S]*Nothing was changed\.[\s\S]*--yes/u);
  assert.deepEqual(knowz.runs, []);
  const done = await run("vault", "process", "acme", "--yes");
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /Knowz works on 2 memories now/u);
  assert.deepEqual(knowz.runs.map(({ id }) => id).sort(), ids.sort());
  assert.match((await run("vault", "process", "nowhere")).out, /no vault "nowhere"/u);
});

test("a file on this computer has no summary and no graph", async (t) => {
  const { run, config } = await setUp(t);
  await run("account", "add", "--route", "local");
  await run("start", "--manual", "--account", "local");
  const before = JSON.stringify(config());
  for (const args of [["vault", "set", "openbot-memory", "--summary"], ["vault", "add", "home", "--create", "Home", "--graph"], ["vault", "process", "openbot-memory"]]) {
    const refused = await run(...args);
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /is in a file on this computer/u);
  }
  assert.equal(JSON.stringify(config()), before);
  assert.doesNotMatch((await run("vaults")).out, /Home/u);
  assert.doesNotMatch((await run("show")).out, /Knowz makes/u);
});

test("an agent cannot be bound to a vault that its sign-in cannot write to", async (t) => {
  const { knowz, run } = await setUp(t);
  await run("start", "--manual", "--account", "bot");
  await run("agent", "add", "Shopper", "--print-key");
  await run("vault", "add", "handbook", "--vault", knowz.addVault("Handbook", { canWrite: false }));
  assert.match((await run("agent", "set", "Shopper", "--main", "handbook")).out, /cannot write to the vault "Handbook"/u);
  assert.equal((await run("agent", "set", "Shopper", "--read", "handbook")).code, 0);
});

test("a second agent with the same name does not get the private vault of the first", async (t) => {
  const { knowz, run, config } = await setUp(t);
  await run("start", "--manual", "--account", "bot", "--private");
  await run("agent", "add", "Bot", "--print-key");
  await run("agent", "add", "bot", "--print-key");
  assert.notEqual(config().agents[0].main, config().agents[1].main);
  assert.equal(knowz.vaults.size, 2);
});

test("account add signs in through the browser, without the Knowz command, and leaves its settings alone", async (t) => {
  const { knowz, home, env, run, config } = await setUp(t);
  const files = () => ["config.json", "credentials.enc"].map((name) => readFileSync(join(home, ".knowz", name), "utf8"));
  const active = files();
  // No `knowz` and no `npx` are there.
  Object.assign(env, { PATH: "/usr/bin:/bin" });
  setTimeout(() => (knowz.signIn = { answer: "approved", key: knowz.key }), 1_500);
  const added = await run("account", "add", "--api-url", knowz.address());
  assert.match(added.out, /The code is ABCD-EFGH\.\nhttp:\/\/127\.0\.0\.1:\d+\/link\?user_code=ABCD-EFGH\n/u);
  assert.match(added.out, /Added the account "openbot": Test workspace \(bot@example\.com\)\. It can open 0 vaults\..*\nThat is normal for a new account/u);
  assert.doesNotMatch(added.out, /ukz_/u);
  assert.deepEqual(files(), active);
  const own = join(home, ".knowz/openbot-memory/accounts");
  for (const name of ["config.json", "credentials.enc", ".install-salt"]) {
    assert.equal(statSync(join(own, name)).mode & 0o777, 0o600, name);
    assert.doesNotMatch(readFileSync(join(own, name), "utf8"), /ukz_/u);
  }
  const before = knowz.requests.length;
  const listed = JSON.parse((await run("accounts", "--json")).out);
  assert.deepEqual([listed.accounts.map((entry: { account: string }) => entry.account), listed.not_opened], [["openbot"], ["bot"]]);
  assert.equal(knowz.requests.length - before, 1);
  assert.equal((await run("start", "--manual", "--account", "openbot")).code, 0);
  assert.equal(knowz.vaults.size, 1);

  // When the sign-in ends, the vaults get a new one, from the same server.
  knowz.key = "ukz_new";
  assert.match((await run("vaults")).out, /account renew/u);
  assert.match((await run("account", "renew")).out, /cannot be used|did not accept/u);
  assert.equal(config().vaults[0].profile, "openbot");
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(own, "config.json"), "utf8")).profiles), ["openbot"], "a sign-in that failed leaves nothing");
  knowz.signIn.key = "ukz_new";
  assert.match((await run("account", "renew", "openbot")).out, /The vaults use the account "openbot-2"/u);
  assert.deepEqual([config().profile, config().vaults[0].profile], ["openbot-2", "openbot-2"]);
  assert.match((await run("vaults")).out, /OpenBot memory/u);

  const inUse = config().profile;
  assert.match((await run("account", "remove", inUse)).out, /The settings use the account/u);
  assert.match((await run("account", "remove", "bot")).out, /not a sign-in that knowz-openbot made/u);
  assert.match((await run("account", "remove", "openbot")).out, /not a sign-in that knowz-openbot made/u, "the ended one is gone");
  assert.match((await run("account", "add", "--api-url", knowz.address())).out, /Added the account "openbot"/u);
  assert.match((await run("account", "remove", "openbot")).out, /Removed the sign-in "openbot".*revoke/u);
  assert.match((await run("vaults")).out, /OpenBot memory/u);
  assert.match((await run("uninstall")).out, new RegExp(`Removed the Knowz sign-ins of this program: .*${inUse}`, "u"));
  assert.equal(existsSync(join(home, ".knowz/openbot-memory")), false);
  assert.deepEqual(files(), active);
});

test("the sign-in of SETUP.md gives an agent the page and the code at once, and waits for the person", async (t) => {
  const { knowz, home, env } = await setUp(t);
  const guide = readFileSync(new URL("../SETUP.md", import.meta.url), "utf8");
  assert.match(guide, /send the message below.*\*\*end your turn\*\*.*\n\n> 1\. Open this page: \[address\][\s\S]*this code: \*\*\[code\]\*\*/u, "the agent has to show both");
  const command = /```bash\n(.*account add.*?)```/su.exec(guide)![1]!.split("```bash\n").at(-1)!;
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin/knowz-openbot"), `#!/bin/sh\nexec '${process.execPath}' '${CLI}' "$@" --api-url ${knowz.address()}\n`, { mode: 0o755 });
  const shell = spawn("/bin/sh", ["-c", command], { env: { ...env, PATH: `${join(home, "bin")}:${process.env.PATH}`, TMPDIR: home } });
  let out = "";
  shell.stdout.on("data", (chunk) => (out += chunk));
  await new Promise((resolve) => shell.on("close", resolve));
  const file = out.split("\n")[0]!;
  assert.ok(out.includes(`${knowz.address()}/link?user_code=ABCD-EFGH\n`), out);
  assert.match(out, /The code is ABCD-EFGH\./u);
  assert.equal(statSync(file).mode & 0o777, 0o600);

  knowz.signIn = { answer: "approved", key: knowz.key };
  for (let wait = 0; wait < 50 && !readFileSync(file, "utf8").includes("Added the account"); wait += 1) await new Promise((resolve) => setTimeout(resolve, 200));
  assert.match(readFileSync(file, "utf8"), /Added the account "openbot"/u);
});

test("a sign-in that is limited to some vaults is told apart from one that ended", async (t) => {
  const { knowz, run } = await setUp(t);
  knowz.vaultLimitedKey = true;
  assert.match((await run("start", "--manual", "--account", "bot")).out, /limited to some vaults, so it cannot make a vault/u);
  const vault = knowz.addVault("Chosen");
  assert.equal((await run("start", "--manual", "--account", "bot", "--vault", vault)).code, 0);
  knowz.key = "ukz_new";
  assert.match((await run("vault", "add", "more", "--create", "More")).out, /did not accept the sign-in/u);
});

test("the sign-in asks for the page of this plugin, and an older Knowz server gives the one of its command line", async (t) => {
  const { knowz, run } = await setUp(t);
  knowz.signIn = { answer: "approved", key: knowz.key };
  const add = () => run("account", "add", "--api-url", knowz.address());
  const added = await add();
  assert.equal(added.code, 0, added.out);
  assert.match(added.out, /The page says "Knowz memory for OpenBot"/u);
  assert.equal(knowz.signInScope, "openbot");

  knowz.oldSignIn = true;
  const older = await add();
  assert.equal(older.code, 0, older.out);
  assert.equal(knowz.signInScope, "cli");
});

test("a sign-in that is refused or has no server changes nothing", async (t) => {
  const { knowz, home, run } = await setUp(t);
  knowz.signIn.answer = "denied";
  assert.match((await run("account", "add", "--api-url", knowz.address())).out, /refused in the browser\. Nothing was changed/u);
  assert.match((await run("account", "add", "--api-url", "http://127.0.0.1:1")).out, /Knowz cannot be reached/u);
  assert.match((await run("account", "add", "--api-url", "http://example.com")).out, /must use https/u);
  assert.equal(existsSync(join(home, ".knowz/openbot-memory/accounts")), false);
});

test("the entry for the marketplace starts the version that it names", () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));
  const [{ name, version }, plugin] = [read("package.json"), read("openbot/plugin.json")];
  assert.deepEqual([plugin.version, plugin.apps[0].server.args[1]], [version, `${name}@${version}`]);
});

test("the guide for an AI agent names only commands that exist", async (t) => {
  const { run } = await setUp(t);
  const root = new URL("../", import.meta.url);
  const file = readFileSync(new URL("SETUP.md", root), "utf8");
  assert.equal((await run("guide")).out, file);
  assert.ok(JSON.parse(readFileSync(new URL("package.json", root), "utf8")).files.includes("SETUP.md"));
  const guide = file + readFileSync(new URL("skills/knowz-memory-setup/SKILL.md", root), "utf8");
  const help = (await run("--help")).out;
  const used = [...guide.matchAll(/knowz-openbot ((?:account|vault|agent|service|icon|skill) [a-z]+|[a-z][a-z-]*)/gu)].map((match) => match[1]!);
  assert.ok(used.length > 8);
  for (const command of new Set(used)) assert.ok(help.includes(command.split(" ")[0]!), command);
  assert.doesNotMatch(guide, /@knowzai\/cli/u, "the Knowz command line is not needed");
  const npm = ["--yes", "--version"];
  for (const option of new Set(guide.match(/--[a-z][a-z-]*/gu))) assert.ok(help.includes(option) || npm.includes(option), option);
});

test("the doctor names the broken part", async (t) => {
  const { knowz, run } = await setUp(t);
  await run("start", "--manual", "--account", "bot");
  await run("agent", "add", "helper", "--print-key");
  knowz.key = "ukz_other";
  assert.match((await run("doctor")).out, /FAIL {2}sign-in bot: .*expired or was revoked/u);
  knowz.key = "ukz_test";
  [...knowz.vaults.values()][0]!.canWrite = false;
  assert.match((await run("doctor", "--read-only")).out, /FAIL {2}vaults of helper: .*cannot write/u);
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
