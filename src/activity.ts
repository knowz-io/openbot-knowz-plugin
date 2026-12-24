import type { MemoryError } from "./errors.ts";

/** What one agent did with its memory. It has no text of a memory or a search. */
export interface Use {
  saves: number;
  searches: number;
  last: number;
  /** The last call failed. The next one that works removes it. */
  problem: string | null;
}

const SAVES = new Set(["retain", "save", "correct", "forget", "move"]);
const SEARCHES = new Set(["recall", "search", "read", "list"]);

/** Counts the calls since this program started, for the settings page. */
export class Activity {
  readonly since = Date.now();
  readonly #agents = new Map<string, Use>();

  add(agentId: string, operation: string, failure: MemoryError | null): void {
    const use = this.#agents.get(agentId) ?? { saves: 0, searches: 0, last: 0, problem: null };
    if (!failure && SAVES.has(operation)) use.saves += 1;
    if (!failure && SEARCHES.has(operation)) use.searches += 1;
    // A wrong ID or a text that is too long says nothing about the connection.
    const harmless = failure && ["invalid", "forbidden", "not-found"].includes(failure.kind);
    if (!harmless) use.problem = failure?.message ?? null;
    use.last = Date.now();
    this.#agents.set(agentId, use);
  }

  of(agentId: string): Use | null {
    return this.#agents.get(agentId) ?? null;
  }
}
