import {
  type AdapterConfig,
  type AgentConfig,
  freeName,
  freeVaultName,
  loadConfig,
  MAX_RULE_CHARS,
  newAgent,
  newAgentKey,
  type Processing,
  profilesOf,
  readPins,
  readSeen,
  saveConfig,
  USUAL,
  type VaultConfig,
  writeSeen,
} from "./config.ts";
import { type Admission, connectAgents, disconnectAgents, type OldMemory, oldMemories, type OpenBotAgent } from "./connect.ts";
import { forgetSignIn, profiles } from "./credentials.ts";
import { adapterState } from "./doctor.ts";
import { MemoryError } from "./errors.ts";
import { sameId } from "./helpers.ts";
import { cancelLater, refuseWhileWaiting } from "./later.ts";
import { OpenBotApp, OpenBotBusy, openBotBusy, openOpenBot, quitOpenBot, requireOpenBot } from "./openbot-app.ts";
import { type Ability, type MemoryStore, storeFor } from "./store.ts";
import type { Vault } from "./knowz-api.ts";

/** What the commands and the guided setup share. */

export type Print = (line: string) => void;

export const addressOf = (config: AdapterConfig): string => `http://127.0.0.1:${config.port}`;

export interface NewVault {
  profile: string;
  /** An existing Knowz vault. Without it, a new one with this title is made. */
  vaultId?: string;
  title?: string;
  description?: string;
  /** The short name. Made from the Knowz name when absent. */
  name?: string;
  save?: string;
  search?: string;
  children?: boolean;
  /** Without it, a vault below a protected one is protected too. */
  protected?: boolean;
  processing?: Partial<Processing>;
}

/** Puts a Knowz vault in the list of `config`, which the caller saves. */
export async function addVault(config: AdapterConfig, wanted: NewVault, print: Print): Promise<VaultConfig> {
  const api = storeFor(wanted.profile);
  const processing = { ...USUAL, ...wanted.processing };
  checkProcessing({ name: wanted.name ?? wanted.title ?? "", processing }, api.lacks);
  let vault = wanted.vaultId ? await api.getVault(wanted.vaultId) : null;
  if (!vault) {
    const title = wanted.title ?? "";
    const old = (await api.listVaults()).find((entry) => entry.name.toLowerCase() === title.toLowerCase());
    if (old) throw new MemoryError("invalid", `Knowz already has a vault "${old.name}". To use it with its memories, use: --vault ${old.id}`);
    vault = await api.createVault(title, wanted.description ?? "");
  }
  if (!vault.canRead) throw new MemoryError("forbidden", `The Knowz sign-in cannot read the vault "${vault.name}".`);
  const guard = wanted.protected === undefined ? await protectedAbove(config, vault, api) : undefined;
  if (guard) print(`"${vault.name}" is below "${guard.name}", which is protected, so it is protected too. To let agents change it, use --no-protect.`);
  const closed = wanted.protected ?? guard !== undefined;
  const { total } = await api.listItems(vault.id, 1, 1);
  if (total > 0 && !closed) print(`Note: the vault "${vault.name}" already has ${total} note(s). An agent that can write to it can also change and delete them.`);
  const entry: VaultConfig = {
    name: wanted.name ?? freeVaultName(config, vault.name),
    profile: wanted.profile,
    vaultId: vault.id,
    children: wanted.children ?? false,
    protected: closed,
    processing,
    // A copy, so a later change in Knowz by somebody else does not steer the agents.
    save: wanted.save ?? vault.description.slice(0, MAX_RULE_CHARS),
    search: wanted.search ?? "",
  };
  config.vaults.push(entry);
  return entry;
}

/** A vault with an entry of its own no longer follows the one above it, so the protection has to go into the entry. */
async function protectedAbove({ vaults }: AdapterConfig, vault: Vault, api: MemoryStore): Promise<VaultConfig | undefined> {
  if (vault.parentId === null || !vaults.some((entry) => entry.protected)) return undefined;
  const all = await api.listVaults();
  const above = new Set<string>();
  for (let at: string | null = vault.parentId; at && !above.has(at); at = all.find(({ id }) => sameId(id, at!))?.parentId ?? null) above.add(at);
  return vaults.find((entry) => entry.protected && [...above].some((id) => sameId(id, entry.vaultId)));
}

/** The account that a person wants to renew. It can be left out when there is only one. */
export function accountToRenew(name?: string): string {
  const inUse = profilesOf(loadConfig());
  const wanted = name ?? (inUse.length === 1 ? inUse[0] : undefined);
  if (wanted && inUse.includes(wanted)) return wanted;
  throw new MemoryError("invalid", `Name the account to renew. In use: ${inUse.join(", ")}.`);
}

/** Signs in again, and puts the new sign-in in the place of the old one everywhere. Other programs keep their own. */
export async function renewAccount(old: string | undefined, signIn: (old: string) => Promise<string>): Promise<string> {
  const wanted = accountToRenew(old);
  const profile = await signIn(wanted);
  const before = loadConfig();
  const next = (name: string) => (name === wanted ? profile : name);
  const renewed = <T extends { profile: string }>(entries: T[]) => entries.map((entry) => ({ ...entry, profile: next(entry.profile) }));
  const after = {
    ...before,
    profile: next(before.profile),
    vaults: renewed(before.vaults),
    agents: before.agents.map((agent) => ({ ...agent, later: renewed(agent.later) })),
    newAgents: { ...before.newAgents, later: renewed(before.newAgents.later) },
  };
  try {
    await checkVaults(before, after, storeFor);
    saveConfig(after);
  } catch (error) {
    // The old sign-in stays in its place, so this one has no use.
    forgetSignIn(profile);
    throw error;
  }
  writeSeen(Object.fromEntries(Object.entries(readSeen()).map(([name, vaults]) => [next(name), vaults])));
  // Nothing uses the old sign-in now. One of another program stays.
  if (profiles().some(({ name, own }) => own && name === wanted)) forgetSignIn(wanted);
  return profile;
}

/** Refuses a choice that this way to a vault cannot do, because Knowz would do something else without a word. */
export function checkProcessing({ name, processing }: Pick<VaultConfig, "name" | "processing">, lacks: readonly Ability[]): void {
  const { index, summary, summaryFrom, graph } = processing;
  if (lacks.includes("processing") && (!index || summary || graph)) {
    throw new MemoryError("unsupported", `"${name}" is in a file on this computer. A summary, entity extraction with the graph, and the choice of the search index are only there for a vault in Knowz.`);
  }
  if (lacks.includes("steps") && (!index || summary !== graph || summaryFrom !== USUAL.summaryFrom)) {
    throw new MemoryError("unsupported", `"${name}" is connected by MCP. There, the summary and the graph go on or off only together, for memories of any length, and the search index is always on.`);
  }
}

/** Asks Knowz about a new account, and about each vault that is new or that an agent can write to for the first time. */
export async function checkVaults(before: AdapterConfig, after: AdapterConfig, storeFor: (profile: string) => MemoryStore): Promise<void> {
  const written = (config: AdapterConfig) =>
    new Set([...config.agents, config.newAgents].flatMap((agent) => [agent.main, ...agent.also.filter((entry) => entry.write).map((entry) => entry.vault)]));
  const key = (vault: AdapterConfig["vaults"][number], config: AdapterConfig) =>
    `${vault.profile} ${vault.vaultId.toLowerCase()} ${written(config).has(vault.name)}`;
  const known = new Set(before.vaults.map((vault) => key(vault, before)));
  for (const vault of after.vaults) checkProcessing(vault, storeFor(vault.profile).lacks);
  if (after.profile !== before.profile) await storeFor(after.profile).account();
  await Promise.all(
    after.vaults
      .filter((vault) => !known.has(key(vault, after)))
      .map(async (vault) => {
        const { name, canRead, canWrite } = await storeFor(vault.profile).getVault(vault.vaultId);
        const missing = !canRead ? "read" : written(after).has(vault.name) && !canWrite ? "write to" : null;
        if (missing) throw new MemoryError("forbidden", `The Knowz sign-in cannot ${missing} the vault "${name}".`);
      }),
  );
}

export function vaultNamed(config: AdapterConfig, name: string): VaultConfig {
  const vault = config.vaults.find((entry) => entry.name === name.toLowerCase());
  if (vault) return vault;
  throw new MemoryError("invalid", `There is no vault "${name}" in the list. It has: ${config.vaults.map((entry) => entry.name).join(", ") || "none"}.`);
}

export function agentNamed(config: AdapterConfig, name: string): AgentConfig {
  const agent = config.agents.find((entry) => entry.name === name) ?? config.agents.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
  if (agent) return agent;
  throw new MemoryError("invalid", `There is no agent "${name}". It has: ${config.agents.map((entry) => entry.name).join(", ") || "none"}.`);
}

/** A vault that no other agent uses. One from an earlier setup is used again, with its memories. */
export async function privateVault(config: AdapterConfig, agent: string, print: Print): Promise<string> {
  const inUse = new Set(config.agents.flatMap((entry) => [entry.main, ...entry.also.map(({ vault }) => vault)]));
  const all = await storeFor(config.profile).listVaults();
  for (let count = 1; ; count += 1) {
    const title = `OpenBot memory: ${agent}${count > 1 ? ` ${count}` : ""}`;
    const old = all.find((vault) => vault.name.toLowerCase() === title.toLowerCase());
    const listed = old && config.vaults.find((vault) => vault.vaultId.toLowerCase() === old.id.toLowerCase());
    if (listed && inUse.has(listed.name)) continue;
    if (listed) return listed.name;
    const description = `Private memory of the OpenBot agent ${agent}.`;
    return (await addVault(config, { profile: config.profile, vaultId: old?.id, title, description }, print)).name;
  }
}

/** An agent with the access that the user chose for new agents. */
export async function firstAccess(config: AdapterConfig, name: string, openbotId: string | null, print: Print): Promise<ReturnType<typeof newAgent>> {
  const { main, also, later } = structuredClone(config.newAgents);
  const made = newAgent(name, main ?? (await privateVault(config, name, print)), openbotId);
  Object.assign(made.agent, { also: also.filter((entry) => entry.vault !== made.agent.main), later });
  return made;
}

/** Gives an OpenBot agent a new key. An agent that is known keeps its vaults. */
async function admit(agent: OpenBotAgent, print: Print): Promise<Admission> {
  const config = loadConfig();
  const pins = readPins();
  const known =
    config.agents.find((entry) => entry.openbotId === agent.id) ??
    config.agents.find((entry) => entry.openbotId === null && pins[entry.keyHash] === `memory-${agent.id}`);
  const before = config.agents.map((entry) => ({ ...entry }));
  const name = freeName(agent.name.trim() || "Agent", config.agents.filter((entry) => entry !== known).map((entry) => entry.name), " ");
  const { key, keyHash } = newAgentKey();
  if (known) Object.assign(known, { name, keyHash, openbotId: agent.id });
  else config.agents.push({ ...(await firstAccess(config, name, agent.id, print)).agent, keyHash });
  saveConfig(config);
  return { key, vault: (known ?? config.agents.at(-1)!).main, undo: () => saveConfig({ ...loadConfig(), agents: before }) };
}

/** Connects all OpenBot agents. Run it again after a new agent is made. False when one of them failed. */
export async function connect(print: Print, inBackground = false): Promise<boolean> {
  requireOpenBot();
  const config = loadConfig();
  await adapterState(config);
  if (!inBackground) stopWaiting();
  const result = await inOpenBot((openbot) => connectAgents(openbot, addressOf(config), (agent) => admit(agent, print)), print);
  for (const vault of new Set(result.connected.map((agent) => agent.vault))) {
    const names = result.connected.filter((agent) => agent.vault === vault).map((agent) => agent.name);
    print(`Main vault "${vault}": ${names.join(", ")}`);
  }
  for (const agent of result.left) print(`Not changed: ${agent.name}. Its memory is set to "${agent.memory}".`);
  const now = loadConfig();
  const gone = now.agents.filter((agent) => agent.openbotId !== null && !result.agents.includes(agent.openbotId));
  if (gone.length > 0 && result.agents.length > 0) {
    saveConfig({ ...now, agents: now.agents.filter((agent) => !gone.includes(agent)) });
    print(`Removed, because OpenBot does not have them any more: ${gone.map((agent) => agent.name).join(", ")}. Their memories stay in Knowz.`);
  }
  if (result.olderMemories > 0) {
    print(`${result.olderMemories} older memories stay in OpenBot. The agents do not see them now. "knowz-openbot sync" brings them into Knowz.`);
  }
  if (result.connected.length > 0) print('OpenBot calls this memory "Hindsight". It is Knowz. To see which agent has which vault, run: knowz-openbot settings');
  for (const agent of result.failed) print(`FAILED: ${agent.name}: ${agent.reason}`);
  return result.failed.length === 0;
}

export async function disconnect(print: Print): Promise<void> {
  requireOpenBot();
  const address = addressOf(loadConfig());
  stopWaiting();
  const changed = await inOpenBot((openbot) => disconnectAgents(openbot, address), print);
  print(`OpenBot memory is back for: ${changed.join(", ") || "no agent"}. What was saved in Knowz stays in Knowz.`);
}

/** A background step that still waits must not connect a second time. It goes on when OpenBot is busy for this one too. */
function stopWaiting(): void {
  if (openBotBusy()) throw new OpenBotBusy();
  cancelLater();
}

/** OpenBot shows its own memories only to its window, so this restarts it too. */
export async function readOldMemories(print: Print): Promise<OldMemory[]> {
  requireOpenBot();
  refuseWhileWaiting();
  const address = addressOf(loadConfig());
  return inOpenBot((openbot) => oldMemories(openbot, address), print);
}

/** Restarts OpenBot to change its settings, and opens it again in the normal way, or leaves it open for an agent that works. */
async function inOpenBot<T>(run: (openbot: OpenBotApp) => Promise<T>, print: Print): Promise<T> {
  await quitOpenBot();
  let closed = true;
  try {
    const openbot = await OpenBotApp.start();
    try {
      return await run(openbot);
    } finally {
      closed = await openbot.close();
      if (!closed) print("OpenBot stays open, because an agent works in it. When the agent is done, quit OpenBot and open it again.");
    }
  } catch (error) {
    // Another OpenBot is open already.
    if (error instanceof OpenBotBusy) closed = false;
    throw error;
  } finally {
    if (closed) openOpenBot();
  }
}
