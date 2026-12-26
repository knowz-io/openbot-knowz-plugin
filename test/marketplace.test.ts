import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { FakeKnowz } from "./fake-knowz.ts";
import { CLI, freePort } from "./sign-in.ts";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/**
 * A Mac with its own programs `npm` and `launchctl`, where OpenBot starts the entry of the Marketplace. The path
 * that OpenBot gives has a wrong `node`, as the real one does.
 */
async function setUp(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "knowz-openbot-market-"));
  const path = (...parts: string[]) => join(root, ...parts);
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  const port = await freePort();
  for (const folder of ["home", "tools", "npm/bin", "bun", "OpenBot.app/Contents/MacOS", "openbot", "Applications"]) mkdirSync(path(folder), { recursive: true });
  const script = (name: string, text: string) => writeFileSync(path(name), text, { mode: 0o755 });
  const node = (name: string, text: string) => script(name, `#!${process.execPath}\n${text}`);
  script("OpenBot.app/Contents/MacOS/OpenBot", "#!/bin/sh\nexit 1\n");
  script("bun/node", "#!/bin/sh\necho 'this is Bun' >&2\nexit 1\n");
  symlinkSync(process.execPath, path("tools/node"));
  // OpenBot is open, as always when it starts these tools.
  const openbot = spawn("/bin/bash", ["-c", 'exec -a "$0" /bin/sleep 120', path("OpenBot.app/Contents/MacOS/OpenBot")]);
  symlinkSync(`${hostname()}-${openbot.pid}`, path("openbot/SingletonLock"));
  // What npm puts there also has the address of the Knowz of this test.
  node(
    "command",
    `const { argv } = process;
if (argv[2] === "account" && argv[3] === "add" && !argv.includes("--route")) argv.push("--api-url", "${apiUrl}");
if (argv[2] === "start") argv.push("--port", "${port}");
import("file://${CLI}");\n`,
  );
  node(
    "tools/npm",
    `const { appendFileSync, copyFileSync } = require("node:fs");
const args = process.argv.slice(2).join(" ");
appendFileSync("${path("npm.log")}", args + "\\n");
if (args === "prefix --global") console.log("${path("npm")}");
else copyFileSync("${path("command")}", "${path("npm/bin/knowz-openbot")}");\n`,
  );
  node(
    "tools/launchctl",
    `const [step, , file] = process.argv.slice(2);
if (step !== "bootstrap") process.exit(1);
const { execFileSync, spawn } = require("node:child_process");
const job = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file]));
const [node, cli, ...args] = job.ProgramArguments;
const child = spawn(node, [cli.replace(/js$/, "ts"), ...args], { detached: true, stdio: "ignore", env: { ...process.env, ...job.EnvironmentVariables } });
require("node:fs").appendFileSync("${path("pids")}", child.pid + "\\n");
child.unref();\n`,
  );
  const own = {
    HOME: path("home"),
    KNOWZ_CONFIG_DIR: path("knowz"),
    KNOWZ_OPENBOT_DIR: path("adapter"),
    KNOWZ_OPENBOT_APP: path("OpenBot.app"),
    KNOWZ_OPENBOT_APP_DATA: path("openbot"),
    KNOWZ_OPENBOT_APPLICATIONS: path("Applications"),
    KNOWZ_OPENBOT_SERVICE: "io.knowz.openbot-memory.test-market",
    KNOWZ_FORCE_FILE_KEYSTORE: "1",
  };
  script("shell", `#!/bin/sh\nPATH='${path("tools")}:/usr/bin:/bin'\nexport PATH\necho 'Welcome to this Mac'\nexec /usr/bin/env\n`);
  const client = new Client({ name: "test", version: "0" });
  const begin = async (more: Record<string, string> = {}) => {
    const env = { ...own, SHELL: path("shell"), PATH: `${path("bun")}:/usr/bin:/bin`, ...more };
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "marketplace"], env }));
  };
  await begin();
  t.after(async () => {
    await client.close();
    for (const pid of existsSync(path("pids")) ? readFileSync(path("pids"), "utf8").trim().split("\n") : []) {
      try {
        process.kill(Number(pid));
      } catch {
        // It has ended.
      }
    }
    openbot.kill();
    await knowz.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const use = async (name: string, args: Record<string, string> = {}): Promise<{ text: string; failed: boolean }> => {
    const result = await client.callTool({ name: `knowz_memory_${name}`, arguments: args });
    return { text: (result.content as Array<{ text: string }>).map((part) => part.text).join("\n"), failed: result.isError === true };
  };
  const again = async (more?: Record<string, string>) => {
    await client.close();
    await begin(more);
  };
  return { knowz, client, own, path, use, again, npm: () => readFileSync(path("npm.log"), "utf8").split("\n").filter((line) => line.startsWith("install")) };
}

test("an agent sets up the memory with the tools of the Marketplace", { skip: process.platform !== "darwin" }, async (t) => {
  const { knowz, client, own, path, use, again, npm } = await setUp(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ["knowz_memory_setup", "knowz_memory_sign_in", "knowz_memory_connect", "knowz_memory_open_settings"]);
  for (const { description } of tools.slice(1, 3)) assert.match(description!, /only when the user asks.*never because a memory/u);

  const first = await use("setup");
  assert.equal(first.failed, false, first.text);
  assert.match(first.text, /Not set up yet[\s\S]*end your turn[\s\S]*Where should the agents remember/u);
  assert.match((await use("open_settings")).text, /not set up.*knowz_memory_setup/u);
  assert.equal(existsSync(path("npm/bin/knowz-openbot")), false, "a look installs nothing");
  assert.equal(existsSync(path("adapter")), false, "a look writes nothing");

  // The person needs a while, and OpenBot ends the tools in between.
  knowz.signIn.answer = "wait";
  const shown = await use("sign_in");
  assert.equal(shown.failed, false, shown.text);
  assert.match(shown.text, new RegExp(`${knowz.address()}/link[\\s\\S]*this code: ..ABCD-EFGH`, "u"));
  assert.deepEqual(npm(), [`install --global --no-fund --no-audit @knowzai/openbot-memory@${version}`]);
  await again();
  assert.match((await use("sign_in")).text, /Nobody has approved yet[\s\S]*ABCD-EFGH/u);
  assert.equal(knowz.requests.filter((request) => request.path.endsWith("/device/code")).length, 1);
  knowz.signIn.answer = "approved";
  const name = async () => /The name of the account is "([^"]+)"/u.exec((await use("sign_in")).text)?.[1] ?? assert.fail("The tool does not wait for an approval of this moment.");
  const account = await name();
  assert.equal(await name(), account, "a second look begins no new sign-in");

  const connected = await use("connect", { account, memory: "shared" });
  assert.equal(connected.failed, false, connected.text);
  assert.match(connected.text, /NOT FINISHED YET[\s\S]*Do not say that it works/u);
  assert.ok(existsSync(path("Applications/Knowz Memory - OpenBot.app/Contents/Resources/icon.icns")));
  assert.equal(npm().length, 1, "the command is there already");
  assert.match((await use("setup")).text, /^wait {2}connection[\s\S]*end your turn/mu);
  assert.match((await use("connect", { account, memory: "private" })).text, /own new vault/u, "a new answer counts until an agent is connected");
  await promisify(execFile)(path("npm/bin/knowz-openbot"), ["agent", "add", "helper", "--print-key"], { env: { ...own, PATH: "/usr/bin:/bin" } });
  const refused = await use("connect", { account, memory: "shared" });
  assert.equal(refused.failed, true);
  assert.match(refused.text, /set up already, and nothing was changed.*knowz_memory_open_settings/u);
  assert.equal([...knowz.vaults.values()].filter(({ name }) => name === "OpenBot memory").length, 1);
});

test("the memory can stay on this computer, one for each agent", { skip: process.platform !== "darwin" }, async (t) => {
  const { knowz, path, use } = await setUp(t);
  const id = "00000000-0000-4000-8000-000000000001";
  assert.match((await use("connect", { account: "this computer", memory: "private", vault_id: id })).text, /can only be a shared memory/u);
  assert.match((await use("connect", { account: "--help", memory: "private" })).text, /not the name of an account/u);
  assert.equal(existsSync(path("npm/bin/knowz-openbot")), false);
  const connected = await use("connect", { account: "this computer", memory: "private" });
  assert.equal(connected.failed, false, connected.text);
  assert.match(connected.text, /in a file on this computer[\s\S]*own new vault/u);
  assert.equal(knowz.requests.length, 0);
});

test("the tools say what is missing, and change nothing", { skip: process.platform !== "darwin" }, async (t) => {
  const { path, use, again } = await setUp(t);
  const wrong = await use("connect", { account: "nobody", memory: "shared" });
  assert.equal(wrong.failed, true);
  assert.match(wrong.text, /No Knowz sign-in fits "nobody"/u);
  assert.equal(existsSync(path("adapter/config.json")), false);

  writeFileSync(path("tools/npm"), "#!/bin/sh\necho 'npm error code EACCES' >&2\nexit 1\n");
  assert.match((await use("sign_in")).text, /EACCES/u);
  rmSync(path("tools/node"));
  writeFileSync(path("tools/node"), "#!/bin/sh\necho v20.1.0\n", { mode: 0o755 });
  assert.match((await use("setup")).text, /needs Node\.js 22\.18 or later on this Mac, and version 20\.1 is installed[\s\S]*nodejs\.org/u);
  await again({ KNOWZ_OPENBOT_APP: path("nowhere") });
  const missing = await use("setup");
  assert.equal(missing.failed, true);
  assert.match(missing.text, /OpenBot/u);
});
