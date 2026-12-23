import { type AdapterConfig, type AgentConfig, readPins, writePin } from "./config.ts";
import { MemoryError } from "./errors.ts";

export const PRIVATE_SCOPE = "private";
/** What the own memory is called when every agent uses it, so that no agent calls it private. */
export const EVERY_AGENT_SCOPE = "all-agents";

export interface Scope {
  /** "private", "all-agents", or the name of a shared memory. */
  name: string;
  vaultId: string;
  write: boolean;
}

/** What one agent key may touch. The key decides this. A bank_id only selects from it. */
export interface Access {
  agent: AgentConfig;
  own: Scope;
  shared: Scope[];
}

export function accessOf(config: AdapterConfig, agent: AgentConfig): Access {
  return {
    agent,
    own: { name: agent.everyAgent ? EVERY_AGENT_SCOPE : PRIVATE_SCOPE, vaultId: agent.vaultId, write: true },
    shared: config.shared.flatMap((entry) => {
      const grant = entry.grants.find((candidate) => candidate.agentId === agent.id);
      return grant ? [{ name: entry.name, vaultId: entry.vaultId, write: grant.write }] : [];
    }),
  };
}

/** Finds a memory by its name. "private" always means the own memory of the key. */
export function scopeNamed(access: Access, name: string): Scope | undefined {
  return name === PRIVATE_SCOPE ? access.own : [access.own, ...access.shared].find((scope) => scope.name === name);
}

/** OpenBot makes this ID from its own agent ID when the user does not type a bank ID. */
const OPENBOT_BANK = /^memory-[A-Za-z0-9_-]{1,64}$/u;

/**
 * Selects the scopes for a bank_id. No bank_id, "private", the agent's name and OpenBot's automatic ID
 * all mean this agent: its private memory and, for a search, the shared memories that it may read.
 */
export function scopesFor(config: AdapterConfig, access: Access, bankId: string | undefined): Scope[] {
  const bank = bankId?.trim();
  const shared = access.shared.find((scope) => scope.name === bank);
  if (shared) return [shared];
  if (bank && ![PRIVATE_SCOPE, access.own.name, access.agent.name].includes(bank)) pinBank(config, access.agent, bank);
  return [access.own, ...access.shared];
}

/**
 * The first automatic bank ID that arrives with a key belongs to that key. A second one means that
 * the same key was given to two OpenBot agents, which would mix their private memories.
 * A key for every agent is made to be in many agents, so nothing is pinned for it.
 */
function pinBank(config: AdapterConfig, agent: AgentConfig, bank: string): void {
  if (!OPENBOT_BANK.test(bank)) {
    throw new MemoryError("forbidden", `This agent has no access to a memory bank with the name "${bank.slice(0, 80)}".`);
  }
  if (agent.everyAgent) return;
  const pinned = readPins()[agent.keyHash];
  if (pinned === undefined) writePin(config, agent.keyHash, bank);
  else if (pinned !== bank) {
    throw new MemoryError(
      "forbidden",
      `This key is in use by a different OpenBot agent. The user can give this agent its own key with: knowz-openbot agent add <name>. If this agent replaced the other one, use: knowz-openbot agent key ${agent.name}`,
    );
  }
}
