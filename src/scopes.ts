import { type AdapterConfig, type AgentConfig, readPins, type VaultConfig, writePin } from "./config.ts";
import { MemoryError } from "./errors.ts";

/** One vault that an agent may use, with the rules for it. */
export interface Scope extends VaultConfig {
  write: boolean;
}

/** What one agent key may touch. The key decides this. A bank_id or a vault name only selects from it. */
export interface Access {
  agent: AgentConfig;
  /** The main vault comes first. */
  scopes: [Scope, ...Scope[]];
  /** All vaults in the settings, because a protected one can be below a vault of this agent. */
  listed: VaultConfig[];
}

export interface Selection {
  scopes: Scope[];
  /** Vaults that the agent may use and that this search left out. */
  left: Scope[];
}

/** Each vault costs one search by meaning, and results of unrelated vaults hide the right one. */
const MAX_SEARCHED = 4;
/** The name of a vault says more than one word of its rule. */
const NAME_WEIGHT = 3;

export function accessOf(config: AdapterConfig, agent: AgentConfig): Access {
  const vault = (name: string, write: boolean): Scope => {
    const entry = config.vaults.find((candidate) => candidate.name === name);
    if (!entry) throw new MemoryError("config", `The vault "${name}" of the agent "${agent.name}" is not in the list.`);
    return { ...entry, write: write && !entry.protected };
  };
  return { agent, scopes: [vault(agent.main, true), ...agent.also.map((entry) => vault(entry.vault, entry.write))], listed: config.vaults };
}

export function scopeNamed(access: Access, name: string): Scope {
  const wanted = name.trim();
  const found = access.scopes.find((scope) => scope.name === wanted);
  if (found) return found;
  const names = access.scopes.map((scope) => scope.name).join(", ");
  throw new MemoryError("forbidden", `This agent has no vault with the name "${wanted.slice(0, 80)}". It has: ${names}.`);
}

/** Where a save goes when the agent names no vault: the main vault, or the vault in the bank_id. */
export function scopeForSave(config: AdapterConfig, access: Access, bankId: string | undefined): Scope {
  return bankScope(config, access, bankId) ?? access.scopes[0];
}

/** The vault for a saved fact when the words of the fact fit its name or rule clearly better than the vault that has it. */
export function betterScope(access: Access, used: string, fact: string): Scope | undefined {
  const fits = new Map(access.scopes.filter((scope) => scope.write || scope.name === used).map((scope) => [scope, fitOf(scope, fact)]));
  const [best] = [...fits].sort(([, left], [, right]) => right - left);
  const now = [...fits].find(([scope]) => scope.name === used)?.[1] ?? 0;
  return best && best[1] >= NAME_WEIGHT && best[1] > now ? best[0] : undefined;
}

/** How many words of a text are in the name and the rules of a vault. */
function fitOf(scope: Scope, text: string): number {
  const words = new Set(wordsOf(text, 2));
  const hits = (rule: string, shortest = 4) => [...new Set(wordsOf(rule, shortest))].filter((word) => words.has(word)).length;
  return hits(scope.name, 2) * NAME_WEIGHT + hits(scope.search) + hits(scope.save);
}

/**
 * Where a search looks when the agent names no vault. With a few vaults: in all of them. With many:
 * in the main vault and in the ones whose name or rule fits the words of the question best.
 */
export function scopesForSearch(config: AdapterConfig, access: Access, query: string, bankId: string | undefined): Selection {
  const only = bankScope(config, access, bankId);
  if (only) return { scopes: [only], left: [] };
  const [main, ...others] = access.scopes.map((scope, order) => ({ scope, order, fit: fitOf(scope, query) }));
  const best = others.sort((left, right) => right.fit - left.fit || left.order - right.order);
  const searched = [main!, ...best.slice(0, MAX_SEARCHED - 1)].sort((left, right) => right.fit - left.fit || left.order - right.order);
  return { scopes: searched.map((entry) => entry.scope), left: best.slice(MAX_SEARCHED - 1).map((entry) => entry.scope) };
}

/** Short words in a rule are mostly glue. In a vault name they can be the name of a customer. */
export function wordsOf(text: string, shortest: number): string[] {
  return (text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length >= shortest);
}

/** OpenBot makes this ID from its own agent ID when the user does not type a bank ID. */
const OPENBOT_BANK = /^memory-[A-Za-z0-9_-]{1,64}$/u;

/** A bank_id is the name of one vault, or the automatic ID of the OpenBot agent that owns the key. */
function bankScope(config: AdapterConfig, access: Access, bankId: string | undefined): Scope | null {
  const bank = bankId?.trim();
  if (!bank) return null;
  const named = access.scopes.find((scope) => scope.name === bank);
  if (named) return named;
  checkOwner(config, access.agent, bank);
  return null;
}

/**
 * A key belongs to one OpenBot agent. `connect` knows which one. For a key of `agent add` it is the
 * first one that uses the key. Another agent with the same key would get vaults that are not its own.
 */
function checkOwner(config: AdapterConfig, agent: AgentConfig, bank: string): void {
  if (!OPENBOT_BANK.test(bank)) {
    throw new MemoryError("forbidden", `This agent has no access to a memory bank with the name "${bank.slice(0, 80)}".`);
  }
  const owner = agent.openbotId === null ? readPins()[agent.keyHash] : `memory-${agent.openbotId}`;
  if (owner === undefined) return writePin(config, agent.keyHash, bank);
  if (owner === bank) return;
  throw new MemoryError(
    "forbidden",
    agent.openbotId === null
      ? `This key is in use by a different OpenBot agent. The user can give this agent its own key with: knowz-openbot agent add <name>. If this agent replaced the other one, use: knowz-openbot agent key "${agent.name}"`
      : "This key belongs to a different OpenBot agent. The user can repair this with: knowz-openbot connect",
  );
}
