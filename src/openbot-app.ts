import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readlinkSync, rmSync, statSync } from "node:fs";
import { Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { MemoryError, toMemoryError } from "./errors.ts";
import { pause } from "./helpers.ts";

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
const ANSWER_MS = 60_000;
/** While its window loads, OpenBot can lose a question. Asking again is safe then. */
const START_ANSWER_MS = 3_000;
/** The window can be there before OpenBot takes every question. Such a question did nothing, so asking again is safe. */
const NOT_READY = /No handler registered for/u;
const READY_MS = 20_000;
/** How long OpenBot may work before it stays open. */
const CLOSE_MS = 2 * 60_000;

/** OpenBot cannot be restarted right now. Most of the time it has agents that work, and a restart would stop them. */
export class OpenBotBusy extends MemoryError {
  constructor(reason = "An agent of OpenBot works, or worked a short time ago, and a restart would stop it. When your agents are done, quit OpenBot yourself, then try again.") {
    super("config", reason);
  }
}

class NoAnswer extends MemoryError {
  constructor() {
    super("config", "OpenBot is open, but it does not answer. Quit it, then try again.");
  }
}

export class OpenBotApp {
  readonly #child: ChildProcess;
  readonly #questions: Socket;
  readonly #waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  #sent = 0;
  #session = "";

  private constructor(child: ChildProcess, questions: Socket) {
    this.#child = child;
    this.#questions = questions;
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
      this.#letGo();
    };
    child.on("exit", lost);
    child.on("error", lost);
    // Writing to a program that has ended is reported by the exit above.
    questions.on("error", () => undefined);
  }

  static async start(): Promise<OpenBotApp> {
    const args = ["--remote-debugging-pipe", ...(profile() ? [`--user-data-dir=${profile()}`] : [])];
    const { end, questions } = openPipe();
    // In a group of its own, because launchd ends the programs in the group of a job together with the job.
    const opened = new OpenBotApp(spawn(program(), args, { stdio: ["ignore", "ignore", "ignore", end, "pipe"], detached: true }), questions);
    closeSync(end);
    try {
      await opened.#findWindow();
      return opened;
    } catch (error) {
      // The user would not know why this OpenBot is open.
      await opened.quit().catch(() => undefined);
      // Only one OpenBot can be open. The update of OpenBot, or the user, was faster.
      const other = runningPid();
      if (other !== null && other !== opened.#child.pid) throw new OpenBotBusy("OpenBot was opened again before it was set up, by its own update or by somebody. Nothing was changed. Try again in a few minutes.");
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

  async call(method: string, ...args: unknown[]): Promise<any> {
    for (const end = Date.now() + READY_MS; ; await pause(300)) {
      try {
        return await this.#run(`openbot.${method}(...${JSON.stringify(args)})`);
      } catch (error) {
        if (!NOT_READY.test(toMemoryError(error).message) || Date.now() > end) throw error;
      }
    }
  }

  /** Quits this OpenBot, but not while an agent works: somebody can have begun a chat in it. False when it stays open for that. */
  async close(limitMs = CLOSE_MS): Promise<boolean> {
    for (const end = Date.now() + limitMs; !this.#ended() && (await this.#agentWorks()); await pause(1_000)) {
      if (Date.now() < end) continue;
      this.#letGo();
      return false;
    }
    await this.quit();
    return true;
  }

  /**
   * What OpenBot itself says. The programs below it do not show it here: after each start, OpenBot runs the program
   * of every kind of agent to list its models, and some stay for minutes. Without an answer, an agent may work.
   */
  async #agentWorks(): Promise<boolean> {
    const now = await this.call("agent.getRuntimeSnapshot", "local").catch(() => null);
    if (!Array.isArray(now?.work) || !Array.isArray(now.activeTurns)) return true;
    const running = now.work.filter((entry: { status: string }) => entry.status !== "failed");
    return [running, now.activeTurns, now.subagentTurns, now.backgroundWork].some((list) => list?.length > 0);
  }

  /** From here on, OpenBot runs without this program. */
  #letGo(): void {
    this.#questions.destroy();
    (this.#child.stdio[4] as Readable).destroy();
    this.#child.unref();
  }

  #ended(): boolean {
    return this.#child.exitCode !== null || this.#child.signalCode !== null;
  }

  async quit(): Promise<void> {
    const ended = new Promise((resolve) => this.#child.once("exit", resolve));
    if (this.#ended()) return;
    this.#child.kill("SIGTERM");
    await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 20_000).unref())]);
    if (!this.#ended()) throw problem("OpenBot did not close. Quit it, then open it again.");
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
        this.#questions.write(`${JSON.stringify({ id, method, params, ...(this.#session ? { sessionId: this.#session } : {}) })}\0`);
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

/**
 * The pipe with the questions. OpenBot quits when it ends, also when an agent works. So OpenBot gets both ends of it,
 * and it never ends. It has a name for a moment only, in a folder that only this user can open. The answers go through
 * a usual pipe: macOS would not wake the reader of one with a name before a long answer is written, so both would wait.
 */
function openPipe(): { end: number; questions: Socket } {
  const folder = mkdtempSync(join(tmpdir(), "knowz-openbot-"));
  try {
    const path = join(folder, "questions");
    execFileSync("mkfifo", ["-m", "600", path], { stdio: "pipe" });
    return { end: openSync(path, "r+"), questions: new Socket({ fd: openSync(path, "w"), readable: false, writable: true }) };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

export const openBotInstalled = (): boolean => process.platform === "darwin" && existsSync(program());

export function requireOpenBot(): void {
  if (process.platform !== "darwin") throw problem("This command is for OpenBot on macOS. The README says how to connect an agent by hand.");
  if (!openBotInstalled()) throw problem(`OpenBot is not installed at ${app()}.`);
}

/**
 * True when an agent works, or worked a short time ago. Nothing on the outside of OpenBot shows the difference:
 * an agent can think or wait for a command for a long time and write nothing. But OpenBot ends the program that
 * runs an agent, such as Codex, when no agent has used it for 10 minutes (Codex: 30). So nobody works when
 * OpenBot has no such program. Every program that is not known as a part of OpenBot counts as one.
 */
export function openBotBusy(): boolean {
  const pid = runningPid();
  if (pid === null) return updating();
  // OpenBot sets this for the commands of its agents.
  if (process.env.OPENBOT_AGENT_PROCESS === "1") return true;
  const written = statSync(join(dataDirectory(), "openbot.db-wal"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return Date.now() - written < QUIET_MS || agentPrograms(pid).length > 0;
}

/**
 * The same for the background step. When the command of an agent began it, and no program stayed after that command,
 * the check above does not see this kind of agent. Then only a person can say that it is done, by quitting OpenBot.
 */
export function busyCheck(begunByAgent: boolean): () => boolean {
  let unseen = begunByAgent;
  let before: number[] = [];
  return () => {
    const pid = runningPid();
    if (pid === null) {
      // Whoever closed it said with that that the agent is done. Its own update opens it again.
      unseen = false;
      return updating();
    }
    const now = agentPrograms(pid);
    if (now.some((id) => before.includes(id))) unseen = false;
    before = now;
    return unseen || openBotBusy();
  };
}

const OWN_PROGRAM = /\/OpenBot\.app\/Contents\/|^\/usr\/bin\/caffeinate$/u;
/**
 * What OpenBot starts for our app, with its own Bun or with the npx of the user. It only waits for questions, so it does
 * not mean that an agent works. The whole command counts: an agent can also have these words in a prompt.
 */
const OUR_PROGRAM = /(?:^|\/)(?:npx|bunx|npm exec)(?: -\S+)* @knowzai\/openbot-memory(?:@[\w.-]+)? marketplace *$/u;

/** OpenBot starts it when somebody drags something in its window, and keeps it. It makes the trackpad tap. */
const TRACKPAD_PROGRAM = /^\/usr\/bin\/osascript -l JavaScript -e .*NSHapticFeedbackManager/u;

const processes = (what: "command" | "comm") => execFileSync("ps", ["-axwwo", `pid=,ppid=,${what}=`], { stdio: "pipe" }).toString().matchAll(/^ *(\d+) +(\d+) +(.*)$/gmu);

/** True while OpenBot is closed for its own update. The program that replaces it opens it again. */
function updating(): boolean {
  const installer = join(app(), "Contents", "Frameworks", "Squirrel.framework");
  return [...processes("command")].some(([, , , command]) => command!.startsWith(`${installer}/`));
}

/** The process IDs. */
function agentPrograms(pid: number): number[] {
  const known = new Set([...processes("command")].flatMap(([, own, , command]) => (OUR_PROGRAM.test(command!) || TRACKPAD_PROGRAM.test(command!) ? [Number(own)] : [])));
  const programs = [...processes("comm")].map(([, own, parent, path]) => ({ pid: Number(own), parent: Number(parent), path: path! })).filter((entry) => !known.has(entry.pid));
  const below = (parent: number): typeof programs => programs.filter((entry) => entry.parent === parent).flatMap((entry) => [entry, ...below(entry.pid)]);
  return below(pid).flatMap((entry) => (OWN_PROGRAM.test(entry.path) ? [] : [entry.pid]));
}

/** Quits OpenBot in the clean way. That stops agents that work, and OpenBot asks nobody before a quit from outside. */
export async function quitOpenBot(): Promise<void> {
  const pid = runningPid();
  if (pid === null && updating()) throw new OpenBotBusy("OpenBot installs an update and opens again by itself. Try again in a few minutes.");
  if (pid === null) return;
  if (openBotBusy()) throw new OpenBotBusy();
  process.kill(pid, "SIGTERM");
  await until("OpenBot to close", async () => runningPid() === null).catch((error: unknown) => {
    openOpenBot();
    throw error;
  });
}

/** When OpenBot is slow to close, a small program waits for that up to 10 minutes, because this one can end before. */
export function openOpenBot(): void {
  if (profile()) return;
  // Without -n, macOS only shows another copy of OpenBot when one is open, and this one stays closed.
  const args = ["-n", "-a", app()];
  const pid = runningPid();
  if (pid === null) execFileSync("open", args, { stdio: "pipe" });
  else spawn("/bin/sh", ["-c", `for i in $(seq 600); do kill -0 ${pid} || exec open "$@"; sleep 1; done`, "sh", ...args], { detached: true, stdio: "ignore" }).unref();
}

/** OpenBot keeps a link with the name "<computer>-<process ID>" in its data folder while it runs. */
function runningPid(): number | null {
  // Not in the `try`, so that a test without its own profile fails here.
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
  while (Date.now() < end) {
    const value = await attempt().catch((error: unknown) => {
      if (error instanceof NoAnswer) return null;
      throw error;
    });
    if (value) return value;
    await pause(300);
  }
  throw problem(`Waited ${limitMs / 1_000} s for ${what}.`);
}

function problem(message: string): MemoryError {
  return new MemoryError("config", message);
}
