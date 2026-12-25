import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { MemoryError, toMemoryError } from "./errors.ts";
import { adapterDirectory, writePrivateFile } from "./files.ts";
import { oneLine, parseJson, pause } from "./helpers.ts";
import type { Print } from "./manage.ts";
import { OpenBotBusy, openOpenBot } from "./openbot-app.ts";
import { removeJob, startJob } from "./service.ts";

/**
 * Connects the agents in the background, as soon as no agent works. An agent of OpenBot that sets this up
 * needs it: the restart would stop that agent, and OpenBot is busy as long as the agent waits for anything.
 */

/** Longer than OpenBot keeps the program of an agent that has finished. */
const LIMIT_MS = 2 * 60 * 60_000;
const PAUSE_MS = 5_000;

const AGAIN = "To try again: knowz-openbot connect --later";
export const WHEN = "To do it now, the user quits OpenBot when the agents are done. Without that, it restarts about 10 minutes after the last agent has finished, or 30 minutes with some agents such as Codex. OpenBot opens, closes once more, and opens again. The user waits for the second time.";

const Result = z.object({
  state: z.enum(["waiting", "connecting", "done", "failed"]),
  /** The process that waits and connects. */
  pid: z.number(),
  /** When it gives up, or when it ended. */
  time: z.number(),
  lines: z.array(z.string()),
});
type Result = z.infer<typeof Result>;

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
  startJob(["connect", "--wait", ...(process.env.OPENBOT_AGENT_PROCESS === "1" ? ["--begun-by-agent"] : [])]);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const result = readResult();
    if (result) return clock(result.time);
    await pause(250);
  }
  removeJob();
  throw new MemoryError("config", "The background step did not start. When no agent works, run in a terminal: knowz-openbot connect");
}

/** The background step itself. Its result goes to a file, because nobody sees what it prints. */
export async function connectWhenQuiet({ busy, connect, limitMs = LIMIT_MS, pauseMs = PAUSE_MS }: Waiting): Promise<void> {
  const until = Date.now() + limitMs;
  const lines: string[] = [];
  let saved = "";
  const save = (state: Result["state"], time = Date.now()) => {
    if (state !== saved) writePrivateFile(resultPath(), `${JSON.stringify({ state, pid: process.pid, time, lines } satisfies Result, null, 2)}\n`);
    saved = state;
  };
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
        lines.push("Agents worked in OpenBot again and again, so it was not restarted and nothing was changed.");
        return save("failed");
      }
      save("waiting", until);
    }
    await pause(pauseMs);
    if (!readResult()) return;
  }
}

/** Stops a background step that still waits, and forgets the result of an old one. */
export function cancelLater(open = openOpenBot): boolean {
  const state = runningState();
  if (state === "connecting") {
    throw new MemoryError("config", "The background step is connecting your agents right now. Wait a minute, then run: knowz-openbot doctor");
  }
  removeJob();
  const begun = state === "waiting" && readResult()?.state === "connecting";
  rmSync(resultPath(), { force: true });
  if (begun) {
    open();
    throw new MemoryError("config", "The background step had just begun to connect your agents when it was stopped. OpenBot opens again if it was closed. Some agents may be connected. To see it: knowz-openbot doctor. To connect them all: knowz-openbot connect");
  }
  return state === "waiting";
}

/** For another step that restarts OpenBot: both at the same time would close it for each other. */
export function refuseWhileWaiting(): void {
  if (runningState() === null) return;
  throw new MemoryError("config", "A background step is there to connect your agents, and it restarts OpenBot too. Wait until it is done. To see it: knowz-openbot doctor. To stop it while it waits: knowz-openbot connect --cancel");
}

/** What the doctor says about the background step. Null when there was none. */
export function laterReport(): { mark: "ok   " | "wait " | "FAIL "; text: string } | null {
  const result = readResult();
  if (!result) return null;
  const { state, time } = result;
  const more = (state === "failed" ? [...result.lines, AGAIN] : result.lines).map((line) => `\n      ${oneLine(line)}`).join("");
  if (state === "done") return { mark: "ok   ", text: `OpenBot restarted, and your agents were connected ${day(time)}${more}` };
  if (state === "failed") return { mark: "FAIL ", text: `The background step ended ${day(time)} without success${more}` };
  if (!isAlive(result)) return { mark: "FAIL ", text: `The background step ended too early. ${AGAIN}` };
  if (state === "connecting") return { mark: "wait ", text: "OpenBot restarts and gets its new memory right now. Look again in a minute" };
  return {
    mark: "wait ",
    text: `not connected yet, because an agent works in OpenBot, or worked a short time ago. ${WHEN} It tries until ${clock(time)}. If you are an OpenBot agent, end your turn now`,
  };
}

/** "waiting" or "connecting" while the step runs, else null. */
function runningState(): Result["state"] | null {
  const result = readResult();
  return result && ["waiting", "connecting"].includes(result.state) && isAlive(result) ? result.state : null;
}

/** By its command, because another program can have the number of a step that has ended. */
function isAlive({ pid }: Result): boolean {
  return / connect --wait\b/u.test(String(spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)]).stdout));
}

/** A file that cannot be read counts as a step that has ended: no program has the number 0. */
function readResult(): Result | null {
  if (!existsSync(resultPath())) return null;
  return Result.safeParse(parseJson(readFileSync(resultPath(), "utf8"))).data ?? { state: "waiting", pid: 0, time: 0, lines: [] };
}

function clock(time: number): string {
  return new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

function day(time: number): string {
  const date = new Date(time);
  if (date.toDateString() === new Date().toDateString()) return `at ${clock(time)}`;
  return `on ${date.toLocaleDateString("en-GB", { day: "numeric", month: "long" })} at ${clock(time)}`;
}
