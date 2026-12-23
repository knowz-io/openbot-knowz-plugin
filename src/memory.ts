import type { AdapterConfig } from "./config.ts";
import { MemoryError } from "./errors.ts";
import type { Item, KnowzApi } from "./knowz-api.ts";
import { type Access, PRIVATE_SCOPE, type Scope, scopesFor } from "./scopes.ts";

export const MAX_MEMORY_CHARS = 8_000;
const MAX_QUERY_CHARS = 1_000;
const MAX_TITLE_CHARS = 120;
const MEANING_HITS = 8;
const WORD_HITS = 3;
const DUPLICATE_CANDIDATES = 20;
export const LIST_PAGE_SIZE = 20;

export interface Memory {
  id: string;
  scope: string;
  updatedAt: string;
  text: string;
}

export interface SaveResult {
  memory: Memory;
  /** False when the same text was already saved, so nothing new was made. */
  created: boolean;
}

export interface RecallResult {
  memories: Memory[];
  /** False when search by meaning did not cover everything. */
  complete: boolean;
}

/** Memory operations for one authenticated agent. Knowz is the only store: nothing is cached or queued here. */
export class MemoryService {
  readonly #api: KnowzApi;
  readonly #vaultLocks = new Map<string, Promise<unknown>>();

  constructor(api: KnowzApi) {
    this.#api = api;
  }

  async save(config: AdapterConfig, access: Access, content: string, bankId?: string): Promise<SaveResult> {
    const text = checkedText(content);
    const scope = writable(scopesFor(config, access, bankId)[0]);
    return this.#inVault(scope.vaultId, async () => {
      const existing = await this.#findSame(scope, text);
      if (existing) return { memory: existing, created: false };
      const id = await this.#api.createItem(scope.vaultId, titleOf(text), text);
      return { memory: await this.#confirm(id, scope, text), created: true };
    });
  }

  async recall(config: AdapterConfig, access: Access, query: string, bankId?: string): Promise<RecallResult> {
    const wanted = query.trim().slice(0, MAX_QUERY_CHARS);
    if (!wanted) throw new MemoryError("invalid", "The search text is empty.");
    const found = await Promise.all(
      scopesFor(config, access, bankId).map(async (scope) => {
        const [meaning, words] = await Promise.all([
          this.#api.semanticSearch(scope.vaultId, wanted, MEANING_HITS),
          this.#api.wordSearch(scope.vaultId, wanted, WORD_HITS),
        ]);
        const ids = [...new Set([...meaning.ids, ...words])];
        const memories = await Promise.all(ids.map((id) => this.#read(id, scope)));
        // Knowz also reports an empty vault as incomplete, and there is nothing to miss in one.
        const complete = meaning.complete || (await this.#api.listItems(scope.vaultId, 1, 1)).total === 0;
        return { memories: memories.filter((memory) => memory !== null), complete };
      }),
    );
    return {
      memories: interleave(found.map((entry) => entry.memories)),
      complete: found.every((entry) => entry.complete),
    };
  }

  async correct(access: Access, id: string, content: string): Promise<Memory> {
    const text = checkedText(content);
    const { scope } = await this.#owned(access, id);
    return this.#inVault(scope.vaultId, async () => {
      await this.#api.updateItem(id, {
        title: titleOf(text),
        content: text,
        changeReason: "Corrected by an OpenBot agent",
      });
      return this.#confirm(id, scope, text);
    });
  }

  async forget(access: Access, id: string): Promise<Memory> {
    const { memory } = await this.#owned(access, id);
    await this.#api.deleteItem(id);
    if (await this.#api.getItem(id)) throw new MemoryError("server", "Knowz still has this memory. It is not deleted.");
    return memory;
  }

  /** Moves the memory, so there is one copy to correct or forget. */
  async share(access: Access, id: string, target: string): Promise<Memory> {
    const { memory, scope: from } = await this.#owned(access, id);
    const to = [access.own, ...access.shared].find((scope) => scope.name === target);
    if (!to) throw new MemoryError("forbidden", `This agent has no access to a shared memory with the name "${target}".`);
    writable(to);
    if (to.vaultId === from.vaultId) return memory;
    await this.#api.updateItem(id, { vaultId: to.vaultId, changeReason: `Moved to ${to.name} by an OpenBot agent` });
    return this.#confirm(id, to, memory.text);
  }

  async list(access: Access, scopeName: string, page: number): Promise<{ memories: Memory[]; total: number }> {
    const scope = [access.own, ...access.shared].find((candidate) => candidate.name === scopeName);
    if (!scope) throw new MemoryError("forbidden", `This agent has no access to a memory with the name "${scopeName}".`);
    const { items, total } = await this.#api.listItems(scope.vaultId, page, LIST_PAGE_SIZE);
    const memories = await Promise.all(items.map((item) => this.#read(item.id, scope)));
    return { memories: memories.filter((memory) => memory !== null), total };
  }

  async status(access: Access): Promise<{ scope: string; vault: string; write: boolean; memories: number }[]> {
    return Promise.all(
      [access.own, ...access.shared].map(async (scope) => {
        const [vault, page] = await Promise.all([
          this.#api.getVault(scope.vaultId),
          this.#api.listItems(scope.vaultId, 1, 1),
        ]);
        return { scope: scope.name, vault: vault.name, write: scope.write && vault.canWrite, memories: page.total };
      }),
    );
  }

  /**
   * Reads the saved item, not the search index. The index can be behind for a moment, so a corrected
   * memory gives its new text, and a forgotten or moved memory gives nothing.
   */
  async #read(id: string, scope: Scope): Promise<Memory | null> {
    const item = await this.#api.getItem(id);
    return item && sameId(item.vaultId, scope.vaultId) ? toMemory(item, scope) : null;
  }

  /** Finds a memory by ID, but only inside the scopes of this agent. Another agent's ID looks like no ID. */
  async #owned(access: Access, id: string): Promise<{ memory: Memory; scope: Scope }> {
    const item = await this.#api.getItem(id).catch((error: unknown) => {
      if (error instanceof MemoryError && (error.kind === "forbidden" || error.kind === "not-found")) return null;
      throw error;
    });
    const scope = [access.own, ...access.shared].find((entry) => item && sameId(entry.vaultId, item.vaultId));
    if (!item || !scope) throw new MemoryError("not-found", "This agent has no memory with this ID.");
    return { memory: toMemory(item, scope), scope: writable(scope) };
  }

  async #findSame(scope: Scope, text: string): Promise<Memory | null> {
    // An item with the same title ranks first, so equal text is always among the candidates.
    const ids = await this.#api.wordSearch(scope.vaultId, titleOf(text), DUPLICATE_CANDIDATES);
    const candidates = await Promise.all(ids.map((id) => this.#read(id, scope)));
    return candidates.find((memory) => memory !== null && sameText(memory.text, text)) ?? null;
  }

  /** Reads a write back. A save counts only after Knowz returns it from the right vault. */
  async #confirm(id: string, scope: Scope, text: string): Promise<Memory> {
    const memory = await this.#read(id, scope);
    if (!memory || !sameText(memory.text, text)) {
      throw new MemoryError("server", "Knowz did not return the memory as it was sent.");
    }
    return memory;
  }

  /** One write at a time in each vault, so two equal saves at the same moment make one memory. */
  #inVault<T>(vaultId: string, run: () => Promise<T>): Promise<T> {
    const previous = this.#vaultLocks.get(vaultId) ?? Promise.resolve();
    const next = previous.then(run, run);
    const settled = next.catch(() => undefined);
    this.#vaultLocks.set(vaultId, settled);
    void settled.then(() => {
      if (this.#vaultLocks.get(vaultId) === settled) this.#vaultLocks.delete(vaultId);
    });
    return next;
  }
}

function checkedText(content: string): string {
  const text = content.trim();
  if (!text) throw new MemoryError("invalid", "The memory text is empty.");
  if (text.length > MAX_MEMORY_CHARS) {
    throw new MemoryError("invalid", `The memory text is longer than ${MAX_MEMORY_CHARS} characters. Save one short fact.`);
  }
  return text;
}

function writable(scope: Scope | undefined): Scope {
  if (scope?.write) return scope;
  throw new MemoryError("forbidden", `This agent can read "${scope?.name ?? PRIVATE_SCOPE}" but cannot change it.`);
}

function titleOf(text: string): string {
  const line = text.replace(/\s+/gu, " ");
  if (line.length <= MAX_TITLE_CHARS) return line;
  const cut = line.slice(0, MAX_TITLE_CHARS);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 60)).trimEnd()}…`;
}

/** Knowz tidies white space, quotes, long dashes and bullets when it saves. Nothing else may differ. */
function sameText(left: string, right: string): boolean {
  const tidy = (value: string) =>
    value
      .normalize("NFC")
      .replace(/[\u201C\u201D]/gu, '"')
      .replace(/[\u2018\u2019]/gu, "'")
      .replace(/[·○●▪▫◦‣⁃]/gu, "•")
      .replace(/\s*[-\u2013\u2014]\s*/gu, "-")
      .replace(/\s+/gu, " ")
      .trim();
  return tidy(left) === tidy(right);
}

function sameId(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function toMemory(item: Item, scope: Scope): Memory {
  return { id: item.id, scope: scope.name, updatedAt: item.updatedAt, text: item.content };
}

/** Ranks of different vaults cannot be compared, so the best of each comes first. */
function interleave<T>(lists: T[][]): T[] {
  const longest = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, rank) => lists.flatMap((list) => list.slice(rank, rank + 1))).flat();
}
