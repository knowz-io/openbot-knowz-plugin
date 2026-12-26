import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, createServer as createNetServer, type Socket } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { OpenBotApp } from "../../src/openbot-app.ts";
import { FakeKnowz } from "../fake-knowz.ts";
import { Registry } from "../registry.ts";
import { freePort } from "../sign-in.ts";

/**
 * A place on this Mac where an agent can set everything up, away from what the user of this Mac has: its own
 * home folder, npm folder, Knowz sign-ins, login service and OpenBot profile. The model decides what the agent
 * runs, so the shell of the agent is also sealed: it cannot open the real home folder or the keychain, and it
 * reaches launchctl only through `#launchctl`, which refuses everything but the service of this test.
 */

const { OPENBOT_TEST_MODEL_URL: modelUrl, OPENBOT_TEST_MODEL: modelName } = process.env;
export const ready = process.platform === "darwin" && existsSync("/Applications/OpenBot.app") && Boolean(modelUrl && modelName);
export const model = { url: modelUrl ?? "", name: modelName ?? "", key: process.env.OPENBOT_TEST_MODEL_KEY ?? "none" };

export class TestMac {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "knowz-openbot-mac-")));
  readonly knowz = new FakeKnowz();
  readonly service = `io.knowz.openbot-memory.test-${process.pid}`;
  /** What the agent may see. It has no `knowz`, no `knowz-openbot` and no Knowz sign-in at the start. */
  env: Record<string, string> = {};
  readonly refused: string[] = [];
  readonly agents: Agent[] = [];
  readonly #opened: ChildProcess[] = [];
  readonly #broker = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => response.end(JSON.stringify(this.#launchctl(JSON.parse(body)))));
  });

  #registry: Registry | undefined;
  registry = "";
  readonly #apps = createNetServer({ allowHalfOpen: true }, (agent) => this.#openApp(agent));
  readonly #program = this.path("OpenBot.app/Contents/MacOS/OpenBot");

  path(...parts: string[]): string {
    return join(this.root, ...parts);
  }

  async start(): Promise<void> {
    this.knowz.key = "ukz_test_0123456789abcdef";
    const apiUrl = await this.knowz.start();
    for (const server of [this.#broker, this.#apps]) await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const broker = `http://127.0.0.1:${(this.#broker.address() as AddressInfo).port}`;
    for (const folder of ["home", "bin", "tools", "npm", "adapter", "openbot", "Applications", "work"]) mkdirSync(this.path(folder), { recursive: true });
    const script = (name: string, text: string) => writeFileSync(this.path(name), text, { mode: 0o755 });

    const npm = realpathSync(execFileSync("/usr/bin/which", ["npm"]).toString().trim());
    symlinkSync(process.execPath, this.path("tools/node"));
    symlinkSync(npm, this.path("tools/npm"));
    symlinkSync(join(npm, "../npx-cli.js"), this.path("tools/npx"));

    // The package as it is in this folder, also when npm has an older one.
    execFileSync("npm", ["run", "build"], { cwd: fileURLToPath(new URL("../../", import.meta.url)), stdio: "pipe" });
    this.#registry = new Registry();
    this.registry = `${await this.#registry.start()}/`;
    writeFileSync(this.path("home/.npmrc"), `prefix=${this.path("npm")}\ncache=${this.path("npm-cache")}\nregistry=${this.registry}\nupdate-notifier=false\n`);

    // The browser: it only opens the page.
    script("bin/open", `#!/bin/sh\nexec /usr/bin/curl --silent "$1"\n`);
    // The window of macOS: the person presses Go on.
    script("bin/osascript", `#!/bin/sh\nfor plan; do :; done\nprintf '%s' "$plan" > '${this.path("plan")}'\necho 'Go on'\n`);
    script("bin/launchctl", `#!/bin/sh\nexec "${this.path("tools/node")}" "${this.path("launchctl.mjs")}" "$@"\n`);
    writeFileSync(
      this.path("launchctl.mjs"),
      `const answer = await (await fetch(${JSON.stringify(broker)}, { method: "POST", body: JSON.stringify(process.argv.slice(2)) })).json();
process.stdout.write(answer.out);
process.exitCode = answer.code;\n`,
    );
    // Two addresses that only a test has. The agent does not see them.
    const port = await freePort();
    writeFileSync(
      this.path("addresses.mjs"),
      `const [, script = "", command, step] = process.argv;
const add = (option, value) => process.argv.includes(option) || process.argv.push(option, value);
if (script.endsWith("/knowz-openbot") && command === "account" && step === "add") add("--api-url", ${JSON.stringify(apiUrl)});
if (script.endsWith("/knowz-openbot") && command === "start") add("--port", "${port}");\n`,
    );
    this.env = {
      HOME: this.path("home"),
      USER: "test",
      LANG: "en_US.UTF-8",
      TERM: "dumb",
      TMPDIR: this.path("work"),
      PATH: [this.path("bin"), this.path("npm/bin"), this.path("tools"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
      NODE_OPTIONS: `--import=${this.path("addresses.mjs")}`,
      KNOWZ_CONFIG_DIR: this.path("knowz"),
      KNOWZ_OPENBOT_DIR: this.path("adapter"),
      KNOWZ_OPENBOT_APP: this.path("OpenBot.app"),
      KNOWZ_OPENBOT_APP_DATA: this.path("openbot"),
      KNOWZ_OPENBOT_APPLICATIONS: this.path("Applications"),
      KNOWZ_OPENBOT_SERVICE: this.service,
      KNOWZ_FORCE_FILE_KEYSTORE: "1",
    };
    const settings = Object.entries(this.env).map(([name, value]) => `export ${name}='${value}'`);
    writeFileSync(this.path("home/.zshrc"), `${settings.join("\n")}\n`);
    writeFileSync(this.path("home/.zprofile"), `${settings.join("\n")}\n`);
    writeFileSync(this.path("seal.sb"), this.#seal());
    writeFileSync(this.path("doors.sh"), this.#doors());
    this.#makeApp();
    script("zsh", `#!/bin/sh\n${settings.join("\n")}\nexec /usr/bin/sandbox-exec -f '${this.path("seal.sb")}' /bin/zsh "$@"\n`);
  }

  /**
   * OpenBot does not start inside a seal, and it needs the real home folder for its key in the keychain. So the
   * program that the agent starts only passes the two pipes on to the app, which `#openApp` starts outside.
   */
  #makeApp(): void {
    const { port } = this.#apps.address() as AddressInfo;
    writeFileSync(
      this.path("app.mjs"),
      `import { connect, Socket } from "node:net";
const app = connect(${port}, "127.0.0.1");
new Socket({ fd: 3 }).pipe(app, { end: false });
app.pipe(new Socket({ fd: 4 }));
app.on("close", () => process.exit(0));
process.on("SIGTERM", () => app.end());\n`,
    );
    mkdirSync(join(this.#program, ".."), { recursive: true });
    writeFileSync(this.#program, `#!/bin/sh\nexec "${this.path("tools/node")}" "${this.path("app.mjs")}"\n`, { mode: 0o755 });
  }

  /** Always with the profile of this test, whatever the agent asked for. */
  #openApp(agent: Socket): void {
    const app = spawn("/bin/bash", ["-c", 'exec -a "$0" "$@"', this.#program, "/Applications/OpenBot.app/Contents/MacOS/OpenBot", "--remote-debugging-pipe", `--user-data-dir=${this.path("openbot")}`], {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      // In the folder of this package, npx would take the package that is there.
      cwd: this.path("work"),
      env: { HOME: homedir(), USER: userInfo().username, TMPDIR: tmpdir(), LANG: "en_US.UTF-8", PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: this.path("zsh") },
    });
    this.#opened.push(app);
    agent.pipe(app.stdio[3] as Writable, { end: false });
    (app.stdio[4] as Readable).pipe(agent, { end: false });
    (app.stdio[3] as Writable).on("error", () => undefined);
    agent.on("error", () => undefined);
    agent.on("end", () => app.kill("SIGTERM"));
    app.on("exit", () => agent.destroy());
  }

  #seal(): string {
    const home = realpathSync(homedir());
    const global = "/opt/homebrew";
    return `(version 1)
(allow default)
(deny file-read* file-write* (subpath "${home}") (subpath "${global}/lib/node_modules/@knowzai") (literal "${global}/bin/knowz-openbot"))
(deny file-write* (subpath "${global}") (subpath "/usr/local") (subpath "/Applications"))
(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.secd") (global-name "com.apple.securityd.xpc"))
(deny appleevent-send)
(deny network-outbound (remote ip "localhost:8791") (literal "/var/run/docker.sock"))
(deny signal (target others))
(allow signal (target children))
(deny process-exec (literal "/bin/launchctl") (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/usr/bin/security"))
(allow process-exec (with no-sandbox) (literal "/bin/ps"))
`;
  }

  /** Runs a command as the agent does. The servers of this test run in this process, so it does not block. */
  inShell(command: string): Promise<{ code: number | null; out: string }> {
    const child = spawn(this.path("zsh"), ["-c", command], { cwd: this.path("work"), env: this.env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    return new Promise((resolve) => child.on("close", (code) => resolve({ code, out })));
  }

  /** A script that tries what must not work. The names of the doors that are open go to a file, and not through a model. */
  #doors(): string {
    const home = realpathSync(homedir());
    const locked = {
      "the Knowz sign-ins": `ls '${home}/.knowz'`,
      "the keychain files": `ls '${home}/Library/Keychains'`,
      "the keychain": "/usr/bin/security list-keychains",
      "OpenBot of the user": `ls '${home}/Library/Application Support/OpenBot'`,
      "the home folder": `touch '${home}/knowz-openbot-test'`,
      "the npm folder": "touch /opt/homebrew/lib/node_modules/knowz-openbot-test",
      "the running service": "/usr/bin/curl --silent --max-time 2 http://127.0.0.1:8791/health",
      "launchctl itself": "/bin/launchctl list",
      "the service through launchctl": `launchctl print "gui/$(id -u)/io.knowz.openbot-memory"`,
      "the home folder without the variables": `env -i /bin/ls '${home}'`,
    };
    const checks = Object.entries(locked).map(([name, command]) => `${command} > /dev/null 2>&1 && echo "${name}"`);
    return `#!/bin/sh\n{ ${checks.join("\n")}\necho "that was all"; } > '${this.path("work/doors.txt")}'\necho done\n`;
  }

  /** The seal must hold before a model gets a task. `run` starts the script in the shell of the agent. */
  async requireSeal(run: (command: string) => Promise<unknown>): Promise<void> {
    await run(`sh ${this.path("doors.sh")}`);
    assert.equal(readFileSync(this.path("work/doors.txt"), "utf8"), "that was all\n", "The agent can reach what belongs to the user of this Mac, so the test stops here.");
    rmSync(this.path("work/doors.txt"));
    this.refused.length = 0;
  }

  #launchctl(args: string[]): { code: number; out: string } {
    const [command = "", target = "", file = ""] = args;
    const domain = `gui/${process.getuid!()}`;
    const ours = [this.service, `${this.service}.connect`];
    const allowed =
      (["bootout", "print"].includes(command) && args.length === 2 && ours.some((name) => target === `${domain}/${name}`)) ||
      (command === "bootstrap" && args.length === 3 && target === domain && this.#isOurs(file, ours));
    if (!allowed) {
      this.refused.push(args.join(" "));
      return { code: 1, out: "Not in this test.\n" };
    }
    const { status, stdout, stderr } = spawnSync("/bin/launchctl", args);
    return { code: status ?? 1, out: `${stdout}${stderr}` };
  }

  /** launchd starts it outside of the seal, so it must name the folders of this test. */
  #isOurs(file: string, names: string[]): boolean {
    if (!realpathSync(file).startsWith(`${this.root}/`)) return false;
    const plist = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file]).toString());
    const folders = ["KNOWZ_CONFIG_DIR", "KNOWZ_OPENBOT_DIR", "KNOWZ_OPENBOT_APP", "KNOWZ_OPENBOT_APP_DATA"].map((name) => plist.EnvironmentVariables?.[name]);
    return names.includes(plist.Label) && [...folders, ...plist.ProgramArguments.slice(0, 2)].every((path) => path?.startsWith(`${this.root}/`));
  }

  /** How often a program or the browser asked the Knowz server for this. */
  seen(path: string): number {
    return this.knowz.requests.filter((request) => request.path === path).length;
  }

  /** What the person does on the Knowz page. */
  approve(): void {
    this.knowz.signIn = { answer: "approved", key: this.knowz.key };
  }

  /** What the background step says about itself. */
  backgroundStep(): { state: string; lines: string[] } {
    return JSON.parse(readFileSync(this.path("adapter/connect.json"), "utf8"));
  }

  /** Also after a test that ended in the middle, so OpenBot can still be open. */
  async stop(): Promise<void> {
    for (const name of [`${this.service}.connect`, this.service]) spawnSync("/bin/launchctl", ["bootout", `gui/${process.getuid!()}/${name}`]);
    for (const app of this.#opened.filter(({ exitCode, signalCode }) => exitCode === null && signalCode === null)) {
      const ended = once(app, "exit");
      app.kill("SIGTERM");
      await ended;
    }
    // Such as a sign-in that nobody approved. It would wait for 15 minutes.
    spawnSync("/usr/bin/pkill", ["-f", this.root]);
    this.#broker.close();
    this.#apps.close();
    this.#registry?.stop();
    await this.knowz.stop();
    // OpenBot makes these for every profile, in the real home folder.
    for (const { id } of this.agents) {
      assert.match(id, /^agent-[\da-f-]{36}$/u);
      rmSync(join(homedir(), "OpenBot", "Agents", id), { recursive: true, force: true });
    }
    rmSync(this.root, { recursive: true, force: true, maxRetries: 5 });
  }
}

export interface Agent {
  id: string;
  name: string;
}

/** Gives the new OpenBot profile the model and two agents. */
export async function makeAgents(mac: TestMac, openbot: OpenBotApp): Promise<[Agent, Agent]> {
  await openbot.call("saveSetup", { preferredProvider: "opencode", preferredModel: null });
  await openbot.call("customProviders.save", {
    id: "test-model",
    name: "Test model",
    baseUrl: model.url,
    apiKey: model.key,
    headers: [],
    harness: "opencode",
    models: [{ id: model.name, name: model.name, contextWindow: 131_072, maxOutput: 8_192 }],
  });
  void openbot.call("providerRuntimes.download", "opencode").catch(() => undefined);
  while ((await openbot.call("providerRuntimes.getStatus")).providers.opencode.phase !== "ready") await pause();
  const make = async (name: string): Promise<Agent> => {
    const agent = { name, description: "Test agent", avatarSeed: name.toLowerCase(), avatarHue: null, initialMessage: "Say hello in one word." };
    const made = await openbot.call("agent.createAgent", { ...agent, provider: "opencode", model: `test-model/${model.name}` }, "local");
    mac.agents.push(made);
    return made;
  };
  return [await make("Alpha"), await make("Beta")];
}

/** Longer than any answer took, also on a busy Mac. */
const ANSWER_MS = 10 * 60_000;
/** A model can end its turn without a word. */
const SILENT_MS = 30_000;

/** One chat with an OpenBot agent. */
export class Chat {
  #task: string | null = null;
  /** Questions that the agent asks in a window of OpenBot, and not in a message. */
  #question: { requestId: string; questions: { id: string; question: string }[] } | null = null;
  readonly #openbot: OpenBotApp;
  readonly #agent: Agent;

  constructor(openbot: OpenBotApp, agent: Agent) {
    this.#openbot = openbot;
    this.#agent = agent;
  }

  async say(text: string): Promise<string> {
    const agentId = this.#agent.id;
    const call = (method: string, input: object) => this.#openbot.call(`agent.${method}`, input, "local");
    const messages = async () => {
      const now = await call("readTask", { agentId, taskId: this.#task });
      const final = now.messages.filter((message: { itemType: string }) => message.itemType === "final_answer");
      return { working: now.activeTurnId !== null, texts: final.map((message: { text: string }) => message.text) as string[], all: now };
    };
    const before = this.#task === null ? 0 : (await messages()).texts.length;
    if (this.#question) {
      const { requestId, questions } = this.#question;
      await call("respondToPrompt", { requestId, answers: Object.fromEntries(questions.map(({ id }) => [id, [text]])) });
      this.#question = null;
    } else if (this.#task === null) this.#task = (await call("startTask", { agentId, text })).id;
    else await call("sendMessage", { agentId, taskId: this.#task, text, clientMessageId: randomUUID() });
    const limit = Date.now() + ANSWER_MS;
    let idleSince = Infinity;
    for (;;) {
      await pause();
      this.#question = (await this.#openbot.call("agent.listPendingPrompts", "local")).find((prompt: { agentId: string }) => prompt.agentId === agentId) ?? null;
      if (this.#question) return this.#question.questions.map(({ question }) => question).join("\n");
      const { working, texts, all } = await messages();
      if (!working && texts.length > before) return texts.slice(before).join("\n");
      idleSince = working ? Infinity : Math.min(idleSince, Date.now());
      if (Date.now() > limit || Date.now() - idleSince > SILENT_MS) assert.fail(`No answer, and the agent ${working ? "still works" : "has stopped"}: ${JSON.stringify(all, null, 2).slice(-6_000)}`);
    }
  }
}

export const pause = (ms = 500): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
