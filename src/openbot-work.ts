import { loadConfig } from "./config.ts";
import type { OldMemory } from "./connect.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import type { MemoryService } from "./memory.ts";
import { OpenBotBusy } from "./openbot-app.ts";
import { type OldNote, Sync, type SyncResult } from "./sync.ts";

/** What needs a restart of the OpenBot app. Only the memory program on a Mac has it. */
export interface OpenBotControl {
  connect(print: (line: string) => void): Promise<boolean>;
  readOldMemories(): Promise<OldMemory[]>;
}

export interface Work {
  kind: "connect" | "look" | "copy";
  state: "running" | "done" | "failed";
  /** What it says while it runs, and why it failed. */
  message: string;
  done: number;
  total: number;
  copied?: SyncResult;
}

/** Runs the long steps of the settings page, one at a time, while the page asks how far they are. */
export class OpenBotWork {
  readonly #openbot: OpenBotControl;
  readonly #sync: Sync;
  #work: Work | null = null;
  /** The old memories of OpenBot. They stay in this program only, and a new look replaces them. */
  #notes: OldNote[] | null = null;

  constructor(openbot: OpenBotControl, memory: MemoryService, sync = new Sync(memory)) {
    this.#openbot = openbot;
    this.#sync = sync;
  }

  state(): { work: Work | null; notes: OldNote[] | null } {
    return { work: this.#work, notes: this.#notes };
  }

  connect(): void {
    this.#start("connect", "OpenBot closes and opens again.", async (work) => {
      const lines: string[] = [];
      const worked = await this.#openbot.connect((line) => lines.push(line));
      work.message = lines.join("\n");
      if (!worked) work.state = "failed";
    });
  }

  look(): void {
    this.#start("look", "OpenBot closes and opens again.", async (work) => {
      const old = await this.#openbot.readOldMemories();
      Object.assign(work, { total: old.length, message: "Looking for them in Knowz." });
      this.#notes = await this.#sync.preview(loadConfig(), old, (done) => (work.done = done));
      work.message = "";
    });
  }

  /** Copies the notes that the user marked. The vault can be another one that the agent can write to. */
  copy(wanted: { id: string; vault: string }[]): void {
    const chosen = new Map(wanted.map(({ id, vault }) => [id, vault]));
    const notes = (this.#notes ?? []).flatMap((note) => (chosen.has(note.id) && note.state !== "there" ? [{ ...note, vault: chosen.get(note.id)! }] : []));
    if (notes.length === 0) throw new MemoryError("invalid", "Look for the old memories first, then choose some.");
    this.#start("copy", "Copying to Knowz.", async (work) => {
      work.total = notes.length;
      work.copied = await this.#sync.copy(loadConfig(), notes, (done) => (work.done = done));
      const left = new Set(work.copied.failed.map((entry) => entry.id));
      const vaults = new Map(notes.filter((note) => !left.has(note.id)).map((note) => [note.id, note.vault]));
      this.#notes = this.#notes!.map((note) => (vaults.has(note.id) ? { ...note, vault: vaults.get(note.id)!, state: "there" as const } : note));
      work.message = "";
    });
  }

  #start(kind: Work["kind"], message: string, run: (work: Work) => Promise<void>): void {
    if (this.#work?.state === "running") throw new MemoryError("busy", "Another step still runs. Wait until it ends.");
    const work: Work = { kind, state: "running", message, done: 0, total: 0 };
    this.#work = work;
    run(work).then(
      () => {
        if (work.state === "running") work.state = "done";
      },
      (error: unknown) => {
        const busy = error instanceof OpenBotBusy;
        Object.assign(work, { state: "failed", message: busy ? "An agent works in OpenBot, or worked a short time ago, and a restart would stop it. When your agents are done, quit OpenBot, then try again." : toMemoryError(error).message });
      },
    );
  }
}
