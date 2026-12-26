import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { MemoryError } from "./errors.ts";
import { adapterDirectory, ownAccountsDirectory, writePrivateFile } from "./files.ts";
import { oneLine } from "./helpers.ts";

export const DEFAULT_PORT = 8791;
export const MAX_RULE_CHARS = 300;
const MAX_LOG_BYTES = 4_000_000;

/** The short name of a vault, which agents and people use. */
export const VaultName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,47}$/u, "Use lowercase letters, digits and hyphens for a vault name, at most 48 characters.");
/** Goes into the log and into lists, so it is one line too. */
export const AgentName = z.string().transform(oneLine).pipe(z.string().min(1).max(120));
/** A rule goes to the model on one line of a list, so it cannot look like a new section. */
export const Rule = z
  .string()
  .transform(oneLine)
  .pipe(z.string().max(MAX_RULE_CHARS, `A rule has at most ${MAX_RULE_CHARS} characters.`));

const Profile = z.string().min(1).max(64);

/** A memory has at most this many characters, so a higher limit would mean no summary at all. */
export const MOST_SUMMARY_FROM = 8_000;

/** What Knowz makes from a new memory. The note itself is always there, and search by words always finds it. */
const Processing = z.strictObject({
  /** Chunks and the search index, which search by meaning needs. */
  index: z.boolean().default(true),
  summary: z.boolean().default(false),
  /** In characters. A shorter memory gets no summary. */
  summaryFrom: z.number().int().min(0).max(MOST_SUMMARY_FROM).default(2_000),
  /** Entity extraction: the people, places and events in a memory, and their links to other notes. A search follows them. */
  graph: z.boolean().default(false),
});
export type Processing = z.infer<typeof Processing>;

/** What Knowz makes from one memory. */
export type Steps = Omit<Processing, "summaryFrom">;

export function stepsFor({ index, summary, summaryFrom, graph }: Processing, text: string): Steps {
  return { index, summary: summary && text.length >= summaryFrom, graph };
}

/** What a vault gets when nobody chooses. A memory is a fact in one or two sentences, so a summary of it says nothing new. */
export const USUAL: Readonly<Processing> = Processing.parse({});

/** In words, for people and for agents. Empty when Knowz makes nothing. By MCP, `together`, every memory gets a summary with the graph. */
export function madeFrom({ index, summary, summaryFrom, graph }: Processing, together = false): string {
  const from = summaryFrom > 0 && !together ? `summary from ${summaryFrom} characters` : "summary";
  return [index && "chunks and search index", graph && "entities and graph", summary && from].filter(Boolean).join(", ");
}

/** The parts of the settings that the settings page also uses. */
export const ConfigParts = {
  /** The Knowz account for new vaults, as the name of a profile of the Knowz command line. */
  profile: Profile,
  vaultName: VaultName,
  vaults: z.array(
    z.strictObject({
      name: VaultName,
      profile: Profile,
      vaultId: z.uuid(),
      /** Also read the vaults below this one in Knowz. */
      children: z.boolean().default(false),
      /** No agent can change this vault, whatever its own line says. */
      protected: z.boolean().default(false),
      processing: Processing.prefault({}),
      /** What belongs in this vault, and when to look in it. Agents read both. */
      save: Rule.default(""),
      search: Rule.default(""),
    }),
  ),
  /** Vaults that an agent uses besides its main vault. */
  also: z.array(z.strictObject({ vault: VaultName, write: z.boolean() })).default([]),
  /** What an agent may do in vaults that somebody makes later in an account. Nothing for an account that is not here. */
  later: z.array(z.strictObject({ profile: Profile, write: z.boolean() })).default([]),
};

/** What an agent gets that `connect` sees for the first time. Without a main vault, each one gets a new vault. */
const NewAgents = z.strictObject({ main: VaultName.nullable().default(null), also: ConfigParts.also, later: ConfigParts.later });
/** Before version 0.6, this was only the name of the main vault. */
export const AnyNewAgents = z.preprocess((value) => (typeof value === "string" || value === null ? { main: value } : value), NewAgents);

const Config = z.strictObject({
  version: z.literal(2),
  profile: ConfigParts.profile,
  port: z.number().int().min(1024).max(65535),
  /** Extra Host names that callers may use, such as host.docker.internal for OpenBot in a container. */
  allowedHosts: z.array(z.string().min(1)).default([]),
  vaults: ConfigParts.vaults,
  agents: z.array(
    z.strictObject({
      id: z.uuid(),
      name: AgentName,
      /** Set by `connect`. The key then works for this one OpenBot agent only. */
      openbotId: z.string().min(1).max(128).nullable().default(null),
      keyHash: z.string().regex(/^[0-9a-f]{64}$/u),
      /** Where a save goes when the agent names no vault. */
      main: VaultName,
      also: ConfigParts.also,
      later: ConfigParts.later,
    }),
  ),
  newAgents: AnyNewAgents.default({ main: null, also: [], later: [] }),
});

export type AdapterConfig = z.infer<typeof Config>;
export type AgentConfig = AdapterConfig["agents"][number];
export type VaultConfig = AdapterConfig["vaults"][number];

/** The bank that OpenBot chose for each key of `agent add`, by key hash. Only the server writes this file. */
const Pins = z.record(z.string(), z.string());

/** The Knowz vaults that were there when the user chose access to later ones, by account. */
const Seen = z.record(z.string(), z.array(z.string()));

/** The IDs of the OpenBot memories that were copied to Knowz, so one that was forgotten there does not come back. */
const Copied = z.array(z.string());

const configPath = () => join(adapterDirectory(), "config.json");
const pinsPath = () => join(adapterDirectory(), "banks.json");
const copiedPath = () => join(adapterDirectory(), "copied.json");
const seenPath = () => join(adapterDirectory(), "vaults-seen.json");

export const logPath = () => join(adapterDirectory(), "adapter.log");
export const ticketPath = () => join(adapterDirectory(), "settings-ticket.json");

/** Removes only the files of the adapter, because the user can choose a folder that has other files. */
export function removeAdapterFiles(): void {
  for (const path of [configPath(), pinsPath(), copiedPath(), seenPath(), logPath(), ticketPath()]) rmSync(path, { force: true });
  rmSync(ownAccountsDirectory(), { recursive: true, force: true });
  if (existsSync(adapterDirectory()) && readdirSync(adapterDirectory()).length === 0) rmdirSync(adapterDirectory());
}

/** Keeps the end of a long log. The login service appends to the file, so this may cut it while it is open. */
export function shortenLog(): void {
  if (!existsSync(logPath()) || statSync(logPath()).size <= MAX_LOG_BYTES) return;
  const text = readFileSync(logPath(), "utf8");
  writeFileSync(logPath(), text.slice(text.indexOf("\n", text.length / 2) + 1));
}

/** All sign-ins that the settings use, also one that agents get only later vaults from. */
export function profilesOf(config: AdapterConfig): string[] {
  return [...new Set([config.profile, ...[...config.vaults, ...[...config.agents, config.newAgents].flatMap(({ later }) => later)].map(({ profile }) => profile)])];
}

export function configExists(): boolean {
  return existsSync(configPath());
}

export function newConfig(profile: string, port = DEFAULT_PORT): AdapterConfig {
  return { version: 2, profile, port, allowedHosts: [], vaults: [], agents: [], newAgents: { main: null, also: [], later: [] } };
}

export function loadConfig(): AdapterConfig {
  if (!configExists()) {
    throw new MemoryError("config", "Knowz memory is not set up. Run: knowz-openbot start");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(configPath(), "utf8"));
  } catch (error) {
    throw new MemoryError("config", `${configPath()} is not valid JSON.`, { cause: error });
  }
  if ((raw as { version?: unknown } | null)?.version === 1) {
    const vault = (raw as { agents?: { vaultId?: string }[] }).agents?.[0]?.vaultId;
    const again = `knowz-openbot start${vault ? ` --vault ${vault}` : ""}`;
    throw new MemoryError("config", `${configPath()} is from version 0.2. Delete it, then run: ${again}. The memories stay in Knowz.`);
  }
  return checked(raw, configPath());
}

export function saveConfig(config: AdapterConfig): void {
  writePrivateFile(configPath(), `${JSON.stringify(checked(config, "The setting"), null, 2)}\n`);
}

/** Reads the configuration again only after it changed, so new rules work without a restart. */
export function configReader(): () => AdapterConfig {
  let cached: { stamp: string; config: AdapterConfig } | null = null;
  return () => {
    const stat = statSync(configPath(), { throwIfNoEntry: false });
    const stamp = stat ? `${stat.ino}:${stat.mtimeMs}:${stat.size}` : "";
    if (!cached || cached.stamp !== stamp) cached = { stamp, config: loadConfig() };
    return cached.config;
  };
}

function checked(value: unknown, what: string): AdapterConfig {
  const parsed = Config.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new MemoryError("config", `${what} is not valid: ${issue?.path.join(".")}: ${issue?.message}`);
  }
  const problem = mistakeIn(parsed.data);
  if (problem) throw new MemoryError("config", problem);
  return parsed.data;
}

/** A name that points nowhere would send a memory to the wrong place or lose it. */
function mistakeIn(config: AdapterConfig): string | null {
  const vaults = new Set(config.vaults.map((vault) => vault.name));
  const twice = (names: string[]) => names.find((name, index) => names.indexOf(name) !== index);
  const vault = twice(config.vaults.map((entry) => entry.name));
  if (vault) return `The vault name "${vault}" is used twice.`;
  const id = twice(config.vaults.map((entry) => entry.vaultId.toLowerCase()));
  if (id) return `The Knowz vault ${id} is in the list twice.`;
  const agent = twice(config.agents.map((entry) => entry.name));
  if (agent) return `The agent name "${agent}" is used twice.`;
  const closed = new Set(config.vaults.filter((entry) => entry.protected).map((entry) => entry.name));
  const everyone = [...config.agents.map(({ name, ...access }) => ({ who: `the agent "${name}"`, ...access })), { who: "new agents", ...config.newAgents }];
  for (const { who, main, also, later } of everyone) {
    const used = [...(main === null ? [] : [main]), ...also.map((entry) => entry.vault)];
    const missing = used.find((entry) => !vaults.has(entry));
    if (missing) return `The vault "${missing}" of ${who} is not in the list.`;
    const double = twice(used);
    if (double) return `The vault "${double}" is there twice for ${who}.`;
    if (main !== null && closed.has(main)) return `"${main}" is the main vault of ${who}, so it cannot be protected. First choose another main vault.`;
    const open = also.find((entry) => entry.write && closed.has(entry.vault));
    if (open) return `"${open.vault}" is protected, so it is read only for ${who}.`;
    if (twice(later.map((entry) => entry.profile))) return `The access to later vaults is there twice for ${who}.`;
  }
  return null;
}

/** Protects a vault. The agents that could write to it can read it from then on, and their names come back. */
export function protectVault(config: AdapterConfig, vault: VaultConfig): string[] {
  vault.protected = true;
  const changed: string[] = [];
  for (const { also, name } of [...config.agents, { ...config.newAgents, name: "new agents" }]) {
    const entry = also.find((candidate) => candidate.vault === vault.name && candidate.write);
    if (!entry) continue;
    entry.write = false;
    changed.push(name);
  }
  return changed;
}

export function newAgentKey(): { key: string; keyHash: string } {
  const key = `kob_${randomBytes(32).toString("base64url")}`;
  return { key, keyHash: hashKey(key) };
}

export function newAgent(name: string, main: string, openbotId: string | null = null): { agent: AgentConfig; key: string } {
  const { key, keyHash } = newAgentKey();
  return { agent: { id: randomUUID(), name, openbotId, keyHash, main, also: [], later: [] }, key };
}

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function agentForKey(config: AdapterConfig, key: string): AgentConfig | null {
  const given = Buffer.from(hashKey(key), "hex");
  let found: AgentConfig | null = null;
  for (const agent of config.agents) {
    if (timingSafeEqual(given, Buffer.from(agent.keyHash, "hex"))) found = agent;
  }
  return found;
}

/** The text in lowercase letters, digits and hyphens. */
export function slugOf(text: string, longest: number): string {
  const plain = text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/gu, "-");
  return plain.replace(/^-+/u, "").slice(0, longest).replace(/-+$/u, "");
}

/** The name, with a number after it when the name is in use. */
export function freeName(name: string, used: Iterable<string>, separator = "-"): string {
  const taken = new Set(used);
  let free = name;
  for (let count = 2; taken.has(free); count += 1) free = `${name}${separator}${count}`;
  return free;
}

export function freeVaultName(config: AdapterConfig, text: string): string {
  return freeName(slugOf(text, 40) || "vault", config.vaults.map((vault) => vault.name));
}

export const readPins = (): Record<string, string> => readList(pinsPath(), Pins, {});
export const readCopied = (): Set<string> => new Set(readList(copiedPath(), Copied, []));

export const readSeen = (): Record<string, string[]> => readList(seenPath(), Seen, {});
export const writeSeen = (seen: Record<string, string[]>): void => writePrivateFile(seenPath(), `${JSON.stringify(seen)}\n`);

export function addCopied(id: string): void {
  writePrivateFile(copiedPath(), `${JSON.stringify([...readCopied().add(id)])}\n`);
}

function readList<T>(path: string, schema: z.ZodType<T>, empty: T): T {
  if (!existsSync(path)) return empty;
  try {
    return schema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    throw new MemoryError("config", `${path} is damaged. Delete it, then try again.`, { cause: error });
  }
}

export function writePin(config: AdapterConfig, keyHash: string, bankId: string): void {
  const current = new Set(config.agents.map((agent) => agent.keyHash));
  const kept = Object.entries(readPins()).filter(([hash]) => current.has(hash));
  writePrivateFile(pinsPath(), `${JSON.stringify({ ...Object.fromEntries(kept), [keyHash]: bankId }, null, 2)}\n`);
}
