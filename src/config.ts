import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { knowzCliDirectory } from "./credentials.ts";
import { MemoryError } from "./errors.ts";
import { writePrivateFile } from "./files.ts";

export const DEFAULT_PORT = 8791;

const Name = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,47}$/u, "Use lowercase letters, digits and hyphens, at most 48 characters.");

const Config = z.strictObject({
  version: z.literal(1),
  profile: z.string().min(1).max(64),
  port: z.number().int().min(1024).max(65535),
  /** Extra Host names that callers may use, such as host.docker.internal for OpenBot in a container. */
  allowedHosts: z.array(z.string().min(1)).default([]),
  agents: z.array(
    z.strictObject({
      id: z.uuid(),
      name: Name,
      keyHash: z.string().regex(/^[0-9a-f]{64}$/u),
      vaultId: z.uuid(),
      /** One memory for every OpenBot agent: all of them use this key and see the same memories. */
      everyAgent: z.boolean().default(false),
    }),
  ),
  shared: z.array(
    z.strictObject({
      name: Name,
      vaultId: z.uuid(),
      grants: z.array(z.strictObject({ agentId: z.uuid(), write: z.boolean() })),
    }),
  ),
});

export type AdapterConfig = z.infer<typeof Config>;
export type AgentConfig = AdapterConfig["agents"][number];

/** The bank that OpenBot chose for each agent key, by key hash. Only the server writes this file. */
const Pins = z.record(z.string(), z.string());

export function adapterDirectory(): string {
  return process.env.KNOWZ_OPENBOT_DIR ?? join(knowzCliDirectory(), "openbot-memory");
}

const configPath = () => join(adapterDirectory(), "config.json");
const pinsPath = () => join(adapterDirectory(), "banks.json");

export const logPath = () => join(adapterDirectory(), "adapter.log");

/** Removes only the files of the adapter, because the user can choose a folder that has other files. */
export function removeAdapterFiles(): void {
  for (const path of [configPath(), pinsPath(), logPath()]) rmSync(path, { force: true });
  if (existsSync(adapterDirectory()) && readdirSync(adapterDirectory()).length === 0) rmdirSync(adapterDirectory());
}

export function configExists(): boolean {
  return existsSync(configPath());
}

export function newConfig(profile: string, port = DEFAULT_PORT): AdapterConfig {
  return { version: 1, profile, port, allowedHosts: [], agents: [], shared: [] };
}

export function loadConfig(): AdapterConfig {
  if (!configExists()) {
    throw new MemoryError("config", "The adapter is not set up. Run: knowz-openbot setup --profile <profile>");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(configPath(), "utf8"));
  } catch (error) {
    throw new MemoryError("config", `${configPath()} is not valid JSON.`, { cause: error });
  }
  const parsed = Config.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new MemoryError("config", `${configPath()} is not valid: ${issue?.path.join(".")}: ${issue?.message}`);
  }
  checkVaultsAreSeparate(parsed.data);
  return parsed.data;
}

export function saveConfig(config: AdapterConfig): void {
  const parsed = Config.safeParse(config);
  if (!parsed.success) throw new MemoryError("invalid", parsed.error.issues[0]?.message ?? "The setting is not valid.");
  checkVaultsAreSeparate(parsed.data);
  writePrivateFile(configPath(), `${JSON.stringify(parsed.data, null, 2)}\n`);
}

/** Reads the configuration again only after it changed, so new agents work without a restart. */
export function configReader(): () => AdapterConfig {
  let cached: { stamp: string; config: AdapterConfig } | null = null;
  return () => {
    const stat = statSync(configPath(), { throwIfNoEntry: false });
    const stamp = stat ? `${stat.ino}:${stat.mtimeMs}:${stat.size}` : "";
    if (!cached || cached.stamp !== stamp) cached = { stamp, config: loadConfig() };
    return cached.config;
  };
}

/** Two agents on one vault would read each other's private memory, whatever their keys are. */
function checkVaultsAreSeparate(config: AdapterConfig): void {
  const seen = new Map<string, string>();
  const names = new Set<string>();
  for (const entry of [...config.agents, ...config.shared]) {
    const vault = entry.vaultId.toLowerCase();
    const other = seen.get(vault);
    if (other) throw new MemoryError("config", `"${entry.name}" and "${other}" use the same vault. Give each its own.`);
    if (names.has(entry.name)) throw new MemoryError("config", `The name "${entry.name}" is used twice.`);
    seen.set(vault, entry.name);
    names.add(entry.name);
  }
}

export function newAgentKey(): { key: string; keyHash: string } {
  const key = `kob_${randomBytes(32).toString("base64url")}`;
  return { key, keyHash: hashKey(key) };
}

export function newAgent(name: string, vaultId: string, everyAgent = false): { agent: AgentConfig; key: string } {
  const { key, keyHash } = newAgentKey();
  return { agent: { id: randomUUID(), name, keyHash, vaultId, everyAgent }, key };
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

export function readPins(): Record<string, string> {
  if (!existsSync(pinsPath())) return {};
  try {
    return Pins.parse(JSON.parse(readFileSync(pinsPath(), "utf8")));
  } catch (error) {
    throw new MemoryError("config", `${pinsPath()} is damaged. Delete it, then try again.`, { cause: error });
  }
}

export function writePin(config: AdapterConfig, keyHash: string, bankId: string): void {
  const current = new Set(config.agents.map((agent) => agent.keyHash));
  const kept = Object.entries(readPins()).filter(([hash]) => current.has(hash));
  writePrivateFile(pinsPath(), `${JSON.stringify({ ...Object.fromEntries(kept), [keyHash]: bankId }, null, 2)}\n`);
}
