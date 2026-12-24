import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { MemoryError, toMemoryError } from "./errors.ts";
import { adapterDirectory, writePrivateFile } from "./files.ts";
import type { Print } from "./manage.ts";
import { OpenBotBusy } from "./openbot-app.ts";
import { removeJob, startJob } from "./service.ts";

/**
 * Connects the agents in the background, as soon as no agent works. An agent of OpenBot that sets this up
 * needs it: the restart would stop that agent, and OpenBot is busy as long as the agent waits for anything.
 */

/** Longer than OpenBot keeps the program of an agent that has finished. */
const LIMIT_MS = 2 * 60 * 60_000;
const PAUSE_MS = 5_000;

export const WHEN = "To do it now, the user quits OpenBot when the agents are done, and it opens again by itself. Without that, it restarts about 10 minutes after the last agent has finished, or 30 minutes with Codex.";

interface Result {
  state: "waiting" | "connecting" | "done" | "failed";
  /** The process that waits and connects. */
  pid: number;
  /** When it gives up, or when it ended. */
  time: number;
  lines: string[];
}

export interface Waiting {
  busy: () => boolean;
  connect: (print: Print) => Promise<boolean>;
  limitMs?: number;
  pauseMs?: number;
}

const resultPath = () => join(adapterDirectory(), "connect.json");

/** Starts the background step, and returns when it gives up at the latest. */
export async function connectLater(): Promise<string> {
  cancelLater();
  startJob(["connect", "--wait"]);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const result = readResult();
    if (result) return clock(result.time);
    await sleep(250);
  }
  throw new MemoryError("config", "The background step did not start. When no agent works, run in a terminal: knowz-openbot connect");
}

/** The background step itself. Its result goes to a file, because nobody sees what it prints. */
export async function connectWhenQuiet({ busy, connect, limitMs = LIMIT_MS, pauseMs = PAUSE_MS }: Waiting): Promise<void> {
  const until = Date.now() + limitMs;
  const lines: string[] = [];
  const save = (state: Result["state"], time = Date.now()) => writeResult({ state, pid: process.pid, time, lines });
  save("waiting", until);
  for (;;) {
    try {
      if (busy()) throw new OpenBotBusy();
      save("connecting", until);
      return save((await connect((line) => lines.push(line))) ? "done" : "failed");
    } catch (error) {
      if (!(error instanceof OpenBotBusy)) {
        lines.push(toMemoryError(error).message);
        return save("failed");
      }
      if (Date.now() >= until) {
        lines.push("Agents worked in OpenBot again and again, so it was not restarted and nothing was changed. To try again: knowz-openbot connect --later");
        return save("failed");
      }
      save("waiting", until);
    }
    await sleep(pauseMs);
    if (!readResult()) return;
  }
}

/** Stops a background step that still waits, and forgets the result of an old one. */
export function cancelLater(): boolean {
  const result = readResult();
  if (result?.state === "connecting" && isAlive(result)) {
    throw new MemoryError("config", "The background step is connecting your agents right now. Wait a minute, then run: knowz-openbot doctor");
  }
  rmSync(resultPath(), { force: true });
  removeJob();
  return result?.state === "waiting";
}

/** What the doctor says about the background step. Null when there was none. */
export function laterReport(): { mark: "ok   " | "wait " | "FAIL "; text: string } | null {
  const result = readResult();
  if (!result) return null;
  const { state, time } = result;
  const more = result.lines.map((line) => `\n      ${line}`).join("");
  if (state === "done") return { mark: "ok   ", text: `OpenBot restarted, and your agents were connected at ${clock(time)}${more}` };
  if (state === "failed") return { mark: "FAIL ", text: `The background step ended at ${clock(time)} without success${more}` };
  if (!isAlive(result)) {
    return { mark: "FAIL ", text: "The background step ended too early. To try again: knowz-openbot connect --later" };
  }
  if (state === "connecting") return { mark: "wait ", text: "OpenBot restarts and gets its new memory right now. Look again in a minute" };
  return {
    mark: "wait ",
    text: `not connected yet, because an agent works in OpenBot, or worked a short time ago. ${WHEN} It tries until ${clock(time)}. If you are an OpenBot agent, end your turn now`,
  };
}

function isAlive({ pid, time }: Result): boolean {
  // After a restart of the computer, another program can have the same number.
  if (Date.now() > time + 5 * 60_000) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readResult(): Result | null {
  return existsSync(resultPath()) ? (JSON.parse(readFileSync(resultPath(), "utf8")) as Result) : null;
}

function writeResult(result: Result): void {
  writePrivateFile(resultPath(), `${JSON.stringify(result, null, 2)}\n`);
}

function clock(time: number): string {
  return new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}
