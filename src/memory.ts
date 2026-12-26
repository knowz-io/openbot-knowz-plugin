import { type AdapterConfig, madeFrom, type Steps, stepsFor, type VaultConfig } from "./config.ts";
import { versionOf } from "./credentials.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { pause, sameId } from "./helpers.ts";
import type { Hit, Item, Origin } from "./knowz-api.ts";
import type { MemoryStore } from "./store.ts";
import { type Access, type Scope, scopeForSave, scopeNamed, scopesForSearch, type Selection } from "./scopes.ts";

export const MAX_MEMORY_CHARS = 8_000;
const MAX_QUERY_CHARS = 1_000;
const MAX_TITLE_CHARS = 120;
const MEANING_HITS = 8;
const WORD_HITS = 3;
/** The best hits whose names a search follows, and what that can add to its answer. */
const FOLLOWED_HITS = 2;
const FOLLOWED_NAMES = 3;
const LINKED_HITS = 5;
/** The memories behind a name are an extra, and an agent waits for the answer. */
const FOLLOW_MS = 2_500;
const DUPLICATE_CANDIDATES = 20;
const SIMILAR_CANDIDATES = 3;
/** A search answer has at least this much of a note. */
const SAME_START = 200;
/** An answer always has a note of this length in full. A longer one can be shortened, so it is only changed in parts. */
export const WHOLE_NOTE_CHARS = 1_500;
/** OpenBot cuts a result at 16,000 characters, so a long note is read in parts. */
const PART_CHARS = 10_000;
export const LIST_PAGE_SIZE = 20;
/** How long the adapter trusts what it knows about the vaults below a vault. */
const TREE_MS = 30_000;

export interface Memory {
  id: string;
  /** The name of the vault in the rules of the agent. */
  vault: string;
  updatedAt: string;
  /** Only for a note with a title of its own. A memory has its first words as the title. */
  title?: string;
  text: string;
}

export interface NotePart extends Memory {
  part: number;
  parts: number;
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
  /** Searched vaults without search by meaning, because their store has none or the user switched the index off. */
  byWords: string[];
  /** Names from the best hits that the question does not have. The last memories are there because of them. */
  followed: string[];
  searched: string[];
  left: Scope[];
  /** Vaults that did not answer. The other vaults can still have the memory. */
  failed: { vault: string; reason: string }[];
}

export interface VaultStatus {
  vault: string;
  write: boolean;
  /** Absent when Knowz did not answer for this vault. */
  knowz_vault?: string;
  /** Only for a vault that is not on a Knowz server. */
  kept?: "in a file on this computer";
  /** What Knowz makes from new memories there. Only for a vault on a Knowz server. */
  knowz_makes?: string;
  memories?: number;
  problem?: string;
  save: string;
  search: string;
}

interface Owned {
  memory: Memory;
  /** This program made it, and no person did. */
  own: boolean;
  scope: Scope;
}

/** Memory operations for one authenticated agent. Each vault is in one store, and nothing is cached or queued here. */
export class MemoryService {
  readonly #storeFor: (profile: string) => MemoryStore;
  readonly #stores = new Map<string, { version: string; store: MemoryStore }>();
  readonly #vaultLocks = new Map<string, Promise<unknown>>();
  readonly #trees = new Map<string, { until: number; parents: Promise<Map<string, string | null>> }>();

  /** `storeFor` opens the store of one account. It is called again when the name belongs to another account. */
  constructor(storeFor: (profile: string) => MemoryStore) {
    this.#storeFor = storeFor;
  }

  api(profile: string): MemoryStore {
    const version = versionOf(profile);
    const known = this.#stores.get(profile);
    if (known?.version === version) return known.store;
    const store = this.#storeFor(profile);
    this.#stores.set(profile, { version, store });
    this.#trees.delete(profile);
    return store;
  }

  /** Saves to the named vault, else to the main vault of the agent. */
  async save(config: AdapterConfig, access: Access, content: string, to: { bankId?: string; vault?: string } = {}): Promise<SaveResult> {
    const text = checkedText(content);
    const scope = to.vault === undefined ? scopeForSave(config, access, to.bankId) : scopeNamed(access, to.vault);
    return this.#saveIn(writable(scope), text);
  }

  async recall(config: AdapterConfig, access: Access, query: string, where: { bankId?: string; vaults?: string[] } = {}): Promise<RecallResult> {
    const wanted = query.trim().slice(0, MAX_QUERY_CHARS);
    if (!wanted) throw new MemoryError("invalid", "The search text is empty.");
    const { scopes, left }: Selection = where.vaults?.length
      ? { scopes: [...new Set(where.vaults)].map((name) => scopeNamed(access, name)), left: [] }
      : scopesForSearch(config, access, wanted, where.bankId);
    const answers = await Promise.allSettled(
      scopes.map(async (scope) => {
        const api = this.api(scope.profile);
        const [meaning, words] = await Promise.all([
          api.semanticSearch(scope.vaultId, wanted, MEANING_HITS, scope.children),
          api.wordSearch(scope.vaultId, wanted, WORD_HITS, scope.children),
        ]);
        const hits = [...meaning.hits, ...words].filter((hit, index, all) => all.findIndex(({ id }) => id === hit.id) === index);
        const read = async (some: Hit[]) => (await Promise.all(some.map(({ id }) => this.#readFor(access, id, scope.profile)))).filter((memory) => memory !== null);
        const [direct, linked] = await Promise.all([
          read(hits),
          inTime(FOLLOW_MS, { names: [], memories: [] }, async () => {
            const { names, hits: more } = await this.#follow(scope, wanted, hits);
            return { names, memories: await read(more) };
          }),
        ]);
        const byWords = api.lacks.includes("meaning") || !scope.processing.index;
        // Knowz also reports an empty vault as incomplete, and there is nothing to miss in one.
        const complete = meaning.complete || byWords || (await api.listItems(scope.vaultId, 1, 1, scope.children)).total === 0;
        return { memories: [...direct, ...linked.memories], complete, byWords: byWords ? [scope.name] : [], followed: linked.memories.length > 0 ? linked.names : [] };
      }),
    );
    const found = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
    const errors = answers.map((answer) => (answer.status === "rejected" ? answer.reason : null));
    if (found.length === 0) throw errors[0];
    // A vault can be below another one of the same agent, so the same memory can come twice.
    const seen = new Set<string>();
    return {
      memories: interleave(found.map((entry) => entry.memories)).filter(({ id }) => !seen.has(id) && Boolean(seen.add(id))),
      complete: found.every((entry) => entry.complete),
      byWords: found.flatMap((entry) => entry.byWords),
      followed: [...new Set(found.flatMap((entry) => entry.followed))],
      searched: scopes.filter((_, index) => !errors[index]).map((scope) => scope.name),
      left,
      failed: scopes.flatMap((scope, index) => (errors[index] ? [{ vault: scope.name, reason: toMemoryError(errors[index]).message }] : [])),
    };
  }

  /**
   * The step from one memory to the next, over the people and places that Knowz found in the best hits. A question
   * about "the guest on Friday" finds who comes, and only that name leads to what the guest cannot eat.
   */
  async #follow({ profile, vaultId, children, processing }: Scope, question: string, hits: Hit[]): Promise<{ names: string[]; hits: Hit[] }> {
    const api = this.api(profile);
    if (!processing.graph || !processing.index || api.lacks.includes("names")) return { names: [], hits: [] };
    const best = hits.slice(0, FOLLOWED_HITS);
    const found = await Promise.all(best.map(({ id }) => api.namesIn(id)));
    const asked = question.toLowerCase();
    const unasked = found.map((names) => names.filter((name) => !asked.includes(name.toLowerCase())).slice(0, FOLLOWED_NAMES));
    const from = unasked.findIndex((names) => names.length > 0);
    if (from === -1) return { names: [], hits: [] };
    const names = unasked[from]!;
    // What the first memory says already would only find that memory again.
    const known = new Set(wordsOf(best[from]!.start.toLowerCase()));
    const rest = wordsOf(question).filter((word) => !known.has(word.toLowerCase()));
    const linked = await api.semanticSearch(vaultId, `${names.join(", ")}: ${rest.join(" ")}`.slice(0, MAX_QUERY_CHARS), MEANING_HITS, children);
    const seen = new Set(hits.map(({ id }) => id));
    return { names, hits: linked.hits.filter(({ id }) => !seen.has(id)).slice(0, LINKED_HITS) };
  }

  async read(access: Access, id: string, part: number): Promise<NotePart> {
    const { memory } = await this.#owned(access, id);
    const parts = Math.max(1, Math.ceil(memory.text.length / PART_CHARS));
    if (part > parts) throw new MemoryError("invalid", `This note has ${parts} part(s).`);
    return { ...memory, text: memory.text.slice((part - 1) * PART_CHARS, part * PART_CHARS), part, parts };
  }

  /** Replaces the whole text of a short memory, or the piece `old` of a note of any length. */
  async correct(access: Access, id: string, content: string, old?: string): Promise<Memory> {
    const { scope, own } = await this.#writable(access, id);
    const change = async () => {
      const api = this.api(scope.profile);
      // Read here, so two changes at the same moment do not undo each other.
      const item = await api.getItem(id);
      if (!item) throw new MemoryError("not-found", "Knowz has no such vault or memory.");
      const text = old === undefined ? wholeText(item.content, content) : withPiece(item.content, old, content);
      const title = ownTitle(item) ? {} : { title: titleOf(text) };
      const steps = stepsFor(scope.processing, text);
      // The note was too short for a summary until now.
      const grown = own && steps.summary && !stepsFor(scope.processing, item.content).summary;
      await api.updateItem(id, { ...title, content: text, changeReason: "Corrected by an OpenBot agent" }, steps, grown);
      return this.#confirm(id, scope, text);
    };
    return this.#inVault(scope.vaultId, () => settled(change));
  }

  async forget(access: Access, id: string): Promise<Memory> {
    const { memory, scope } = await this.#writable(access, id);
    await this.#delete(id, scope);
    return memory;
  }

  /** Moves the memory, so there is one copy to correct or forget. */
  async move(access: Access, id: string, target: string): Promise<Memory> {
    const { memory, own, scope: from } = await this.#writable(access, id);
    const to = writable(scopeNamed(access, target));
    if (sameId(to.vaultId, from.vaultId)) return memory;
    if (to.profile === from.profile) {
      const api = this.api(to.profile);
      await settled(() => api.updateItem(id, { vaultId: to.vaultId, changeReason: `Moved to ${to.name} by an OpenBot agent` }));
      const moved = await this.#confirm(id, to, memory.text);
      // The memory is moved also when this fails, as with a sign-in that is limited to some vaults.
      const steps = stepsFor(to.processing, memory.text);
      if (own && adds(steps, stepsFor(from.processing, memory.text))) await api.process(id, steps).catch(() => undefined);
      return moved;
    }
    // Asked before anything is saved, because a copy that stays behind could not be corrected or forgotten together with the new one.
    if (this.api(from.profile).lacks.includes("forget")) {
      throw new MemoryError("unsupported", `A memory cannot leave "${from.name}", because that vault is connected by MCP, and nothing can be deleted there. Nothing was changed.`);
    }
    // Knowz cannot move between accounts. The old one goes only after the new one is confirmed.
    const { memory: saved } = await this.#saveIn(to, memory.text, memory.title);
    await this.#delete(id, from).catch((error: unknown) => {
      const reason = error instanceof MemoryError ? error.message : "";
      throw new MemoryError("server", `It is saved in "${to.name}" now, but the old copy in "${from.name}" is still there. ${reason}`.trim(), { cause: error });
    });
    return saved;
  }

  async list(access: Access, vault: string | undefined, page: number): Promise<{ vault: string; memories: Memory[]; total: number }> {
    const scope = vault === undefined ? access.scopes[0] : scopeNamed(access, vault);
    const { items, total } = await this.api(scope.profile).listItems(scope.vaultId, page, LIST_PAGE_SIZE, scope.children);
    const memories = await Promise.all(items.map((item) => this.#readFor(access, item.id, scope.profile)));
    return { vault: scope.name, memories: memories.filter((memory) => memory !== null), total };
  }

  async status(access: Access): Promise<VaultStatus[]> {
    return Promise.all(
      access.scopes.map(async (scope) => {
        const { name, save, search } = scope;
        try {
          const api = this.api(scope.profile);
          const [vault, page] = await Promise.all([api.getVault(scope.vaultId), api.listItems(scope.vaultId, 1, 1, scope.children)]);
          const place = api.lacks.includes("processing") ? { kept: "in a file on this computer" as const } : { knowz_makes: madeFrom(scope.processing, api.lacks.includes("steps")) || "nothing" };
          return { vault: name, write: scope.write && vault.canWrite, knowz_vault: vault.name, ...place, memories: page.total, save, search };
        } catch (error) {
          return { vault: name, write: false, problem: toMemoryError(error).message, save, search };
        }
      }),
    );
  }

  /** The IDs of the OpenBot memories that already have a note in this account. */
  async originsIn(profile: string): Promise<Set<string>> {
    const api = this.api(profile);
    return new Set(api.lacks.includes("origins") ? [] : (await api.listOrigins()).keys());
  }

  /** Looks for the same text in the vault, and gives the texts that come nearest. */
  async compare(scope: Scope, text: string): Promise<{ same: boolean; others: string[] }> {
    const api = this.api(scope.profile);
    const [words, meaning] = await Promise.all([
      api.wordSearch(scope.vaultId, titleOf(text), DUPLICATE_CANDIDATES),
      api.semanticSearch(scope.vaultId, text.slice(0, MAX_QUERY_CHARS), SIMILAR_CANDIDATES),
    ]);
    if (await this.#sameAmong(words, scope, text)) return { same: true, others: [] };
    const near = [...words.slice(0, SIMILAR_CANDIDATES), ...meaning.hits].map((hit) => hit.start);
    return { same: false, others: near.filter((other) => other !== "") };
  }

  /** Saves a memory of OpenBot, unless its note exists. That note can be corrected or in another vault now, so it is not touched. */
  async copyIn(scope: Scope, content: string, origin: Origin): Promise<SaveResult> {
    const text = checkedText(content);
    if (this.api(scope.profile).lacks.includes("origins")) {
      throw new MemoryError("unsupported", `Old memories cannot go to "${scope.name}", because that vault is connected by MCP, and a second copy could not be told from the first. Choose another vault. Nothing was changed.`);
    }
    const [note] = (await this.api(scope.profile).listOrigins(origin.id)).values();
    const memory = note === undefined ? null : await this.api(scope.profile).getItem(note);
    if (memory) return { memory: toMemory(memory, scope), created: false };
    return this.#saveIn(writable(scope), text, titleOf(text), origin);
  }

  async #saveIn(scope: Scope, text: string, title = titleOf(text), origin?: Origin): Promise<SaveResult> {
    return this.#inVault(scope.vaultId, async () => {
      const api = this.api(scope.profile);
      // A note with the same title ranks first, so equal text is always among the candidates.
      const existing = await this.#sameAmong(await api.wordSearch(scope.vaultId, titleOf(text), DUPLICATE_CANDIDATES), scope, text);
      if (existing) return { memory: existing, created: false };
      const id = await api.createItem(scope.vaultId, title, text, origin, stepsFor(scope.processing, text));
      const memory = await this.#read(id, scope).catch((error: unknown) => {
        throw new MemoryError("unconfirmed", `Knowz accepted the memory, and then did not show it. ${toMemoryError(error).message}`, { cause: error });
      });
      if (!memory) throw new MemoryError("unconfirmed", "Knowz accepted the memory, and then did not show it.");
      if (sameText(memory.text, text)) return { memory, created: true };
      // Knowz leaves out some lines, such as "Page 2". Half a fact is worse than none, so it goes away again.
      await this.#delete(id, scope).catch((error: unknown) => {
        throw new MemoryError("unconfirmed", `Knowz has this memory now with a changed text, under the id ${id}.`, { cause: error });
      });
      throw new MemoryError("invalid", "Knowz does not keep this text as it is. It leaves out lines such as a page number alone. Write the fact in full sentences, without line breaks.");
    });
  }

  async #delete(id: string, scope: Scope): Promise<void> {
    const api = this.api(scope.profile);
    await settled(() => api.deleteItem(id));
    if (await api.getItem(id)) throw new MemoryError("server", "Knowz still has this memory. It is not deleted.");
  }

  /**
   * Reads the saved item, not the search index. The index can be behind for a moment, so a corrected
   * memory gives its new text, and a forgotten or moved memory gives nothing.
   */
  async #read(id: string, scope: Scope): Promise<Memory | null> {
    const item = await this.api(scope.profile).getItem(id);
    return item && sameId(item.vaultId, scope.vaultId) ? toMemory(item, scope) : null;
  }

  /** The same, for a note that can be in any vault of the agent, or below one. */
  async #readFor(access: Access, id: string, profile: string): Promise<Memory | null> {
    const item = await this.api(profile).getItem(id);
    const scope = item && (await this.#scopeOf(access, item.vaultId, profile));
    return scope ? toMemory(item, scope) : null;
  }

  /**
   * The vault of the agent that decides about a Knowz vault. A vault with a line of its own follows that line,
   * also when the line gives this agent nothing. Any other vault follows the nearest one above it that has a
   * line, if that one includes the vaults below it.
   */
  async #scopeOf({ scopes, listed }: Access, vaultId: string, profile: string): Promise<Scope | undefined> {
    const own = listed.find((entry) => sameId(entry.vaultId, vaultId));
    const above = async () => (await this.#listedAbove(listed, vaultId, profile))[0];
    const line = own ?? (scopes.some((scope) => scope.children) ? await above() : undefined);
    if (!line || !(own || line.children)) return undefined;
    return scopes.find((scope) => scope.name === line.name && scope.profile === profile);
  }

  /** The vaults above this one that have a line, the nearest first. */
  async #listedAbove(listed: VaultConfig[], vaultId: string, profile: string): Promise<VaultConfig[]> {
    const parents = await this.#tree(profile);
    const above: string[] = [];
    for (let at = parents.get(vaultId.toLowerCase()) ?? null; at && !above.includes(at); at = parents.get(at) ?? null) above.push(at);
    return above.flatMap((id) => listed.filter((entry) => sameId(entry.vaultId, id)));
  }

  #tree(profile: string): Promise<Map<string, string | null>> {
    const known = this.#trees.get(profile);
    if (known && known.until > Date.now()) return known.parents;
    const parents = this.api(profile)
      .listVaults()
      .then((vaults) => new Map(vaults.map((vault) => [vault.id.toLowerCase(), vault.parentId?.toLowerCase() ?? null])));
    this.#trees.set(profile, { until: Date.now() + TREE_MS, parents });
    parents.catch(() => this.#trees.delete(profile));
    return parents;
  }

  /** Finds a memory by ID, but only inside the vaults of this agent. Another agent's ID looks like no ID. */
  async #owned(access: Access, id: string): Promise<Owned> {
    let failure: unknown = null;
    for (const profile of new Set(access.scopes.map((scope) => scope.profile))) {
      const item = await this.api(profile)
        .getItem(id)
        .catch((error: unknown) => {
          const elsewhere = error instanceof MemoryError && (error.kind === "forbidden" || error.kind === "not-found");
          if (!elsewhere) failure = error;
          return null;
        });
      if (!item) continue;
      const scope = await this.#scopeOf(access, item.vaultId, profile);
      if (scope) return { memory: toMemory(item, scope), own: item.own === true, scope: { ...scope, vaultId: item.vaultId } };
    }
    if (failure) throw failure;
    throw new MemoryError("not-found", "This agent has no memory with this ID.");
  }

  async #writable(access: Access, id: string): Promise<Owned> {
    const owned = await this.#owned(access, id);
    writable(owned.scope);
    const guard = await this.#guardOf(access, owned.scope);
    if (guard) throw protectedVault(guard.name);
    return owned;
  }

  /** The protected vault that this one is or is below, however far. A vault with a line of its own follows that line. */
  async #guardOf({ listed }: Access, { vaultId, profile }: Scope): Promise<VaultConfig | undefined> {
    const own = listed.find((entry) => sameId(entry.vaultId, vaultId));
    if (own) return own.protected ? own : undefined;
    if (!listed.some((entry) => entry.protected)) return undefined;
    return (await this.#listedAbove(listed, vaultId, profile)).find((entry) => entry.protected);
  }

  /** Reads only the hits that begin like the text, because each one costs a request. */
  async #sameAmong(hits: Hit[], scope: Scope, text: string): Promise<Memory | null> {
    const alike = hits.filter(({ start }) => tidy(text).startsWith(tidy(start).slice(0, SAME_START)));
    const candidates = await Promise.all(alike.map(({ id }) => this.#read(id, scope)));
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

/** Knowz refuses a change while it still works on a note, for example just after the save. Nothing is changed then. */
export async function settled<T>(change: () => Promise<T>): Promise<T> {
  for (const waitMs of [300, 600, 1_200, 2_400]) {
    try {
      return await change();
    } catch (error) {
      if (!(error instanceof MemoryError && error.kind === "busy")) throw error;
    }
    await pause(waitMs);
  }
  return change();
}

const wordsOf = (line: string): string[] => line.match(/[\p{L}\p{N}]+/gu) ?? [];

/** The result of the job, or `without` when it fails or takes too long. */
async function inTime<T>(ms: number, without: T, job: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(resolve, ms, without);
  });
  try {
    return await Promise.race([job().catch(() => without), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a vault asks for something that the other one does not. */
function adds(to: Steps, from: Steps): boolean {
  return (to.index && !from.index) || (to.summary && !from.summary) || (to.graph && !from.graph);
}

/** A shortened note could come back without its end, so the whole text can only be replaced for a short one. */
function wholeText(current: string, content: string): string {
  if (current.length <= WHOLE_NOTE_CHARS) return checkedText(content);
  throw new MemoryError(
    "invalid",
    `This note has ${current.length} characters, so change it in parts: give the exact old text of one part in old_text, and its new text in content. knowz_memory_read shows the whole note.`,
  );
}

function withPiece(current: string, old: string, content: string): string {
  const places = old ? current.split(old).length - 1 : 0;
  if (places === 0) throw new MemoryError("invalid", "The note does not have this old_text. Read it with knowz_memory_read, and copy the text exactly.");
  if (places > 1) throw new MemoryError("invalid", `The note has this old_text ${places} times. Give a longer piece that is there once.`);
  const text = current.replace(old, () => content).trim();
  if (text) return text;
  throw new MemoryError("invalid", "The note would be empty. To delete it, use knowz_memory_forget.");
}

function writable(scope: Scope): Scope {
  if (scope.write) return scope;
  if (scope.protected) throw protectedVault(scope.name);
  throw new MemoryError("forbidden", `This agent can read "${scope.name}" but cannot change it.`);
}

function titleOf(text: string): string {
  const line = text.replace(/\s+/gu, " ");
  if (line.length <= MAX_TITLE_CHARS) return line;
  const cut = line.slice(0, MAX_TITLE_CHARS);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 60)).trimEnd()}…`;
}

/** Knowz tidies white space, quotes, long dashes and bullets when it saves. Nothing else may differ. */
function tidy(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\u201C\u201D]/gu, '"')
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/\s*[•·○●▪▫◦‣⁃]\s*/gu, "•")
    .replace(/\s*[-\u2013\u2014]\s*/gu, "-")
    .replace(/\s+/gu, " ")
    .trim();
}

export function sameText(left: string, right: string): boolean {
  return tidy(left) === tidy(right);
}

/** An agent with a terminal looked for another way after a short refusal, so this one names it. */
function protectedVault(name: string): MemoryError {
  return new MemoryError(
    "forbidden",
    `The user protected "${name}": agents can read it but not change it. Do not change it in another way, such as with the knowz command or a script. Tell the user what should change.`,
  );
}

function ownTitle({ title, content }: Item): boolean {
  return title !== "" && !sameText(title, titleOf(content));
}

function toMemory(item: Item, scope: Scope): Memory {
  return { id: item.id, vault: scope.name, updatedAt: item.updatedAt, ...(ownTitle(item) ? { title: item.title } : {}), text: item.content };
}

/** Ranks of different vaults cannot be compared, so the best of each comes first. */
function interleave<T>(lists: T[][]): T[] {
  const longest = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, rank) => lists.flatMap((list) => list.slice(rank, rank + 1))).flat();
}
