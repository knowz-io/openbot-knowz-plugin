import { type AdapterConfig, addCopied, readCopied } from "./config.ts";
import type { OldMemory } from "./connect.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { type MemoryService, sameText } from "./memory.ts";
import { accessOf, wordsOf } from "./scopes.ts";

/** A memory that OpenBot saved itself, and where it goes in Knowz. */
export interface OldNote {
  id: string;
  agent: string;
  /** The main vault of the agent, or its first vault that can take old memories. */
  vault: string;
  text: string;
  writtenAt: string;
  /** "there": Knowz has it, or had it and an agent forgot it. "similar": a person must look at it. */
  state: "new" | "there" | "similar";
  /** The note that says nearly the same. */
  like?: string;
}

export interface SyncResult {
  copied: number;
  there: number;
  failed: { id: string; agent: string; text: string; reason: string }[];
}

/** Two texts are similar when they share this part of the words of the shorter one. */
const SIMILAR = 0.7;
const LEAST_WORDS = 3;
/** After one of these, the next memory would fail too. */
const STOPS = new Set(["signin", "limit", "network", "timeout", "unsupported"]);
const LIMIT_WAITS = 8;

/** Brings the memories of OpenBot into Knowz. It never changes OpenBot, and a second run adds only what is new. */
export class Sync {
  readonly #memory: MemoryService;
  readonly #restMs: number;
  readonly #limitWaitMs: number;

  /** One memory takes four requests, so the rest between two leaves nearly half of the Knowz limit for the agents. */
  constructor(memory: MemoryService, { restMs = 1_000, limitWaitMs = 15_000 } = {}) {
    this.#memory = memory;
    this.#restMs = restMs;
    this.#limitWaitMs = limitWaitMs;
  }

  /** Says what a copy would do, the newest first, and saves nothing. Memories of an agent without a vault here are left out. */
  async preview(config: AdapterConfig, old: OldMemory[], progress: (done: number) => void = () => undefined): Promise<OldNote[]> {
    const copied = readCopied();
    const known = new Map<string, Promise<Set<string>>>();
    const notes: OldNote[] = [];
    // Of two memories that say something different about one thing, the newer one is more likely to be right.
    const newest = [...old].sort((left, right) => right.writtenAt.localeCompare(left.writtenAt));
    for (const [index, { id, agentId, text, writtenAt }] of newest.entries()) {
      progress(index);
      const agent = config.agents.find((entry) => entry.openbotId === agentId);
      if (!agent) continue;
      const { scopes } = accessOf(config, agent);
      const scope = scopes.find((entry) => entry.write && !this.#memory.api(entry.profile).lacks.includes("origins")) ?? scopes[0];
      if (!known.has(scope.profile)) known.set(scope.profile, this.#patiently(() => this.#memory.originsIn(scope.profile)));
      const note = { id, agent: agent.name, vault: scope.name, text, writtenAt };
      const add = (state: OldNote["state"], like?: string) => notes.push({ ...note, state, ...(like !== undefined && { like }) });
      if (copied.has(id) || (await known.get(scope.profile)!).has(id)) {
        add("there");
        continue;
      }
      const mates = notes.filter((entry) => entry.vault === scope.name);
      const twin = mates.find((entry) => sameText(entry.text, text));
      if (twin) {
        add(twin.state === "similar" ? "similar" : "there", twin.like);
        continue;
      }
      const near = await this.#patiently(() => this.#memory.compare(scope, text));
      const like = [...mates.map((entry) => entry.text), ...near.others].find((other) => similar(other, text));
      if (near.same) add("there");
      else add(like === undefined ? "new" : "similar", like);
      await rest(this.#restMs);
    }
    return notes;
  }

  /** Copies the notes that the caller chose, one after the other, and says what happened to each. */
  async copy(config: AdapterConfig, notes: OldNote[], progress: (done: number) => void = () => undefined): Promise<SyncResult> {
    const result: SyncResult = { copied: 0, there: 0, failed: [] };
    let stopped: MemoryError | null = null;
    for (const [index, { id, agent, vault, text, writtenAt }] of notes.entries()) {
      progress(index);
      if (stopped) {
        result.failed.push({ id, agent, text, reason: stopped.message });
        continue;
      }
      try {
        const entry = config.agents.find((candidate) => candidate.name === agent);
        const scope = entry && accessOf(config, entry).scopes.find((candidate) => candidate.name === vault);
        if (!scope) throw new MemoryError("config", `The agent "${agent}" does not have the vault "${vault}" any more.`);
        // Forgotten in Knowz after the copy: it stays forgotten.
        const created = !readCopied().has(id) && (await this.#patiently(() => this.#memory.copyIn(scope, text, { id, writtenAt }))).created;
        addCopied(id);
        if (created) result.copied += 1;
        else result.there += 1;
      } catch (error) {
        const failure = toMemoryError(error);
        result.failed.push({ id, agent, text, reason: failure.message });
        if (STOPS.has(failure.kind)) stopped = failure;
      }
      await rest(this.#restMs);
    }
    return result;
  }

  /** An agent gets an error at the limit of Knowz. This work can wait until the limit is over. */
  async #patiently<T>(run: () => Promise<T>): Promise<T> {
    for (let waits = 0; ; waits += 1) {
      try {
        return await run();
      } catch (error) {
        if (!(error instanceof MemoryError && error.kind === "limit") || waits === LIMIT_WAITS) throw error;
      }
      await rest(this.#limitWaitMs);
    }
  }
}

function similar(left: string, right: string): boolean {
  const [short, long] = [new Set(wordsOf(left, 3)), new Set(wordsOf(right, 3))].sort((one, other) => one.size - other.size) as [Set<string>, Set<string>];
  return short.size >= LEAST_WORDS && [...short].filter((word) => long.has(word)).length / short.size >= SIMILAR;
}

const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
