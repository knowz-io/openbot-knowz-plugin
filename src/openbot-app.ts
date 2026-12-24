import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, readlinkSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { MemoryError, patiently } from "./errors.ts";

/**
 * Starts the OpenBot Mac app and calls what its own window calls, for example `agent.listAgents`.
 * OpenBot has no command for its memory setting. The calls go through a private pipe between the two
 * programs, so no port is opened and no other program can use it. The app itself is not changed.
 */

const app = () => process.env.KNOWZ_OPENBOT_APP ?? "/Applications/OpenBot.app";
const program = () => join(app(), "Contents", "MacOS", "OpenBot");
/** Only for tests: a separate OpenBot profile next to the one of the user. A test without it would close the OpenBot of the user. */
const profile = () => {
  const own = process.env.KNOWZ_OPENBOT_APP_DATA;
  if (!own && process.env.NODE_TEST_CONTEXT) throw problem("A test has to name its own OpenBot profile in KNOWZ_OPENBOT_APP_DATA.");
  return own;
};
const dataDirectory = () => profile() ?? join(homedir(), "Library", "Application Support", "OpenBot");
const WINDOW = "openbot-app://app/index.html";
const QUIET_MS = 60_000;

/** OpenBot can have agents that work, and a restart would stop them. */
export class OpenBotBusy extends MemoryError {
  constructor() {
    super("config", "An agent of OpenBot works, or worked a short time ago, and a restart would stop it. When your agents are done, quit OpenBot yourself, then try again. To connect without waiting for it here: knowz-openbot connect --later");
  }
}

export class OpenBotApp {
  readonly #child: ChildProcess;
  readonly #waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  #sent = 0;
  #session = "";

  private constructor(child: ChildProcess) {
    this.#child = child;
    let rest = "";
    const answers = child.stdio[4] as Readable;
    answers.setEncoding("utf8");
    answers.on("data", (chunk: string) => {
      const parts = (rest + chunk).split("\0");
      rest = parts.pop() ?? "";
      for (const part of parts) this.#take(JSON.parse(part));
    });
    const lost = () => {
      for (const call of this.#waiting.values()) call.reject(problem("OpenBot closed before it was set up."));
      this.#waiting.clear();
    };
    child.on("exit", lost);
    child.on("error", lost);
    // Writing to a program that has ended is reported by the exit above.
    (child.stdio[3] as Writable).on("error", () => undefined);
  }

  static async start(): Promise<OpenBotApp> {
    const args = ["--remote-debugging-pipe", ...(profile() ? [`--user-data-dir=${profile()}`] : [])];
    const opened = new OpenBotApp(spawn(program(), args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }));
    try {
      const target = await until("the OpenBot window", async () => {
        const { targetInfos } = await opened.#send("Target.getTargets");
        return targetInfos.find((entry: { type: string; url: string }) => entry.type === "page" && entry.url.startsWith(WINDOW));
      });
      const { sessionId } = await opened.#send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
      opened.#session = sessionId;
      await until("OpenBot", () => opened.#run("typeof openbot === 'object' && typeof openbot.agent === 'object'"));
      return opened;
    } catch (error) {
      await opened.quit().catch(() => undefined);
      throw error;
    }
  }

  call(method: string, ...args: unknown[]): Promise<any> {
    return this.#run(`openbot.${method}(...${JSON.stringify(args)})`);
  }

  async quit(): Promise<void> {
    const ended = new Promise((resolve) => this.#child.once("exit", resolve));
    if (this.#child.exitCode !== null || this.#child.signalCode !== null) return;
    this.#child.kill("SIGTERM");
    await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 20_000).unref())]);
    if (this.#child.exitCode === null && this.#child.signalCode === null) {
      throw problem("OpenBot did not close. Quit it, then open it again.");
    }
  }

  async #run(expression: string): Promise<any> {
    const answer = await this.#send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, this.#session);
    const failure = answer.exceptionDetails;
    // The expression can hold the memory key, so only the message of OpenBot is repeated.
    if (failure) throw problem(`OpenBot refused: ${String(failure.exception?.description ?? failure.text).split("\n")[0]}`);
    return answer.result.value;
  }

  #send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    const id = (this.#sent += 1);
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      (this.#child.stdio[3] as Writable).write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  #take(answer: { id?: number; result?: unknown; error?: { message: string } }): void {
    const call = answer.id === undefined ? undefined : this.#waiting.get(answer.id);
    if (!call) return;
    this.#waiting.delete(answer.id!);
    if (answer.error) call.reject(problem(`OpenBot refused: ${answer.error.message}`));
    else call.resolve(answer.result);
  }
}

export function requireOpenBot(): void {
  if (process.platform !== "darwin") throw problem("This command is for OpenBot on macOS. The README says how to connect an agent by hand.");
  if (!existsSync(program())) throw problem(`OpenBot is not installed at ${app()}.`);
}

/**
 * True when an agent works, or worked a short time ago. Nothing on the outside of OpenBot shows the difference:
 * an agent can think or wait for a command for a long time and write nothing. But OpenBot ends the program that
 * runs an agent, such as Codex, when no agent has used it for 10 minutes (Codex: 30). So nobody works when
 * OpenBot has no such program. Every program that is not known as a part of OpenBot counts as one.
 */
export function openBotBusy(): boolean {
  const pid = runningPid();
  if (pid === null) return false;
  // OpenBot sets this for the commands of its agents.
  if (process.env.OPENBOT_AGENT_PROCESS === "1") return true;
  const written = statSync(join(dataDirectory(), "openbot.db-wal"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return Date.now() - written < QUIET_MS || programsBelow(pid).some((path) => !OWN_PROGRAM.test(path));
}

const OWN_PROGRAM = /\/OpenBot\.app\/Contents\/|^\/usr\/bin\/caffeinate$/u;

function programsBelow(pid: number): string[] {
  const all = execFileSync("ps", ["-axo", "pid=,ppid=,comm="], { stdio: "pipe" }).toString().matchAll(/^ *(\d+) +(\d+) +(.*)$/gmu);
  const programs = [...all].map(([, own, parent, path]) => ({ pid: Number(own), parent: Number(parent), path: path! }));
  const below = (parent: number): string[] => programs.filter((entry) => entry.parent === parent).flatMap((entry) => [entry.path, ...below(entry.pid)]);
  return below(pid);
}

/** Quits OpenBot in the clean way. That stops agents that work, and OpenBot asks nobody before a quit from outside. */
export async function quitOpenBot(): Promise<void> {
  const pid = runningPid();
  if (pid === null) return;
  if (openBotBusy()) throw new OpenBotBusy();
  process.kill(pid, "SIGTERM");
  await until("OpenBot to close", async () => runningPid() === null);
}

export function openOpenBot(): void {
  // Without `-n`, macOS only shows another copy of OpenBot that runs, for example one with a different profile.
  if (!profile()) execFileSync("open", ["-n", "-a", app()], { stdio: "pipe" });
}

/** OpenBot keeps a link with the name "<computer>-<process ID>" in its data folder while it runs. */
function runningPid(): number | null {
  const lock = join(dataDirectory(), "SingletonLock");
  try {
    const pid = Number(readlinkSync(lock).split("-").at(-1));
    const command = execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { stdio: "pipe" }).toString().trim();
    return command === program() ? pid : null;
  } catch {
    return null;
  }
}

async function until<T>(what: string, attempt: () => Promise<T | null | undefined | false>, limitMs = 60_000): Promise<T> {
  const end = Date.now() + limitMs;
  const late = () => problem(`Waited ${limitMs / 1_000} s for ${what}.`);
  while (Date.now() < end) {
    // A question on the screen can hold up OpenBot, and then it does not answer at all.
    const value = await patiently(attempt(), end - Date.now(), late);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw late();
}

function problem(message: string): MemoryError {
  return new MemoryError("config", message);
}
