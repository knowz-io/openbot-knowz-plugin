import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, readlinkSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { MemoryError } from "./errors.ts";

/**
 * Starts the OpenBot Mac app and calls what its own window calls, for example `agent.listAgents`.
 * OpenBot has no command for its memory setting. The calls go through a private pipe between the two
 * programs, so no port is opened and no other program can use it. The app itself is not changed.
 */

const app = () => process.env.KNOWZ_OPENBOT_APP ?? "/Applications/OpenBot.app";
const program = () => join(app(), "Contents", "MacOS", "OpenBot");
/** Only for tests: a separate OpenBot profile next to the one of the user. */
const profile = () => process.env.KNOWZ_OPENBOT_APP_DATA;
const dataDirectory = () => profile() ?? join(homedir(), "Library", "Application Support", "OpenBot");
const WINDOW = "openbot-app://app/index.html";
const QUIET_MS = 60_000;
const ANSWER_MS = 60_000;
/** While its window loads, OpenBot can lose a question. Asking again is safe then. */
const START_ANSWER_MS = 3_000;

/** OpenBot has agents that work, and a restart would stop them. */
export class OpenBotBusy extends MemoryError {
  constructor() {
    super("config", "OpenBot was busy in the last minute. Wait until its agents finish, or quit OpenBot, then run: knowz-openbot connect");
  }
}

class NoAnswer extends MemoryError {
  constructor() {
    super("config", "OpenBot is open, but it does not answer. Quit it, then try again.");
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
      await opened.#findWindow();
      return opened;
    } catch (error) {
      // The user would not know why this OpenBot is open.
      await opened.quit().catch(() => undefined);
      throw error;
    }
  }

  async #findWindow(): Promise<void> {
    this.#session = await until("the OpenBot window", async () => {
      const { targetInfos } = await this.#send("Target.getTargets", {}, START_ANSWER_MS);
      const target = targetInfos.find((entry: { type: string; url: string }) => entry.type === "page" && entry.url.startsWith(WINDOW));
      return target && (await this.#send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, START_ANSWER_MS)).sessionId;
    });
    await until("OpenBot", () => this.#run("typeof openbot === 'object' && typeof openbot.agent === 'object'", START_ANSWER_MS));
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

  async #run(expression: string, limitMs = ANSWER_MS): Promise<any> {
    const answer = await this.#send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, limitMs);
    const failure = answer.exceptionDetails;
    // The expression can hold the memory key, so only the message of OpenBot is repeated.
    if (failure) throw problem(`OpenBot refused: ${String(failure.exception?.description ?? failure.text).split("\n")[0]}`);
    return answer.result.value;
  }

  async #send(method: string, params: object, limitMs: number): Promise<any> {
    const id = (this.#sent += 1);
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise((resolve, reject) => {
        this.#waiting.set(id, { resolve, reject });
        timer = setTimeout(() => reject(new NoAnswer()), limitMs);
        (this.#child.stdio[3] as Writable).write(`${JSON.stringify({ id, method, params, ...(this.#session ? { sessionId: this.#session } : {}) })}\0`);
      });
    } finally {
      clearTimeout(timer);
      this.#waiting.delete(id);
    }
  }

  #take(answer: { id?: number; result?: unknown; error?: { message: string } }): void {
    const call = answer.id === undefined ? undefined : this.#waiting.get(answer.id);
    if (!call) return;
    if (answer.error) call.reject(problem(`OpenBot refused: ${answer.error.message}`));
    else call.resolve(answer.result);
  }
}

export const openBotInstalled = (): boolean => process.platform === "darwin" && existsSync(program());

export function requireOpenBot(): void {
  if (process.platform !== "darwin") throw problem("This command is for OpenBot on macOS. The README says how to connect an agent by hand.");
  if (!openBotInstalled()) throw problem(`OpenBot is not installed at ${app()}.`);
}

/**
 * Quits OpenBot in the clean way. That stops agents that are working, and OpenBot asks nobody before a
 * quit from outside, so this refuses while OpenBot is still writing to its database.
 */
export async function quitOpenBot(): Promise<void> {
  const pid = runningPid();
  if (pid === null) return;
  const written = statSync(join(dataDirectory(), "openbot.db-wal"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (Date.now() - written < QUIET_MS) {
    throw new OpenBotBusy();
  }
  process.kill(pid, "SIGTERM");
  await until("OpenBot to close", async () => runningPid() === null);
}

export function openOpenBot(): void {
  // Without -n, macOS only shows another copy of OpenBot when one is open, and this one stays closed.
  if (!profile()) execFileSync("open", ["-n", "-a", app()], { stdio: "pipe" });
}

/** OpenBot keeps a link with the name "<computer>-<process ID>" in its data folder while it runs. */
function runningPid(): number | null {
  try {
    const pid = Number(readlinkSync(join(dataDirectory(), "SingletonLock")).split("-").at(-1));
    const command = execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { stdio: "pipe" }).toString().trim();
    return command === program() ? pid : null;
  } catch {
    return null;
  }
}

async function until<T>(what: string, attempt: () => Promise<T | null | undefined | false>, limitMs = 60_000): Promise<T> {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    const value = await attempt().catch((error: unknown) => {
      if (error instanceof NoAnswer) return null;
      throw error;
    });
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw problem(`Waited ${limitMs / 1_000} s for ${what}.`);
}

function problem(message: string): MemoryError {
  return new MemoryError("config", message);
}
