#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runToolsBridge } from "./bridge.ts";
import {
  type AdapterConfig,
  configExists,
  configReader,
  loadConfig,
  newAgent,
  newAgentKey,
  newConfig,
  removeAdapterFiles,
  saveConfig,
} from "./config.ts";
import { connectEveryAgent, disconnectEveryAgent } from "./connect.ts";
import { readSignIn } from "./credentials.ts";
import { adapterState, runDoctor } from "./doctor.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { KnowzApi } from "./knowz-api.ts";
import { MemoryService } from "./memory.ts";
import { OpenBotApp, openOpenBot, quitOpenBot, requireOpenBot } from "./openbot-app.ts";
import { EVERY_AGENT_SCOPE, PRIVATE_SCOPE } from "./scopes.ts";
import { createAdapterServer, listen } from "./server.ts";
import { installService, uninstallService } from "./service.ts";
import { VERSION } from "./tools.ts";

const USAGE = `knowz-openbot ${VERSION}: Knowz as the memory of OpenBot agents

  setup --profile <knowz profile> [--port <port>]   Choose the Knowz sign-in to use
  connect [--vault <id>]                            Give all OpenBot agents one Knowz memory (macOS, restarts OpenBot)
  disconnect                                        Give all OpenBot agents their OpenBot memory back
  agent add <name> --create-vault | --vault <id>    Or: give one OpenBot agent a private memory and a key
  agent key <name>                                  Make a new key; the old key stops working
  agent list
  agent remove <name>                               The vault and its memories stay in Knowz
  shared add <name> --create-vault | --vault <id>   Add a memory that agents can share
  shared grant <name> <agent> [--read-only]
  shared revoke <name> <agent>
  shared remove <name>
  service install | uninstall                       Keep the adapter running (macOS)
  serve                                             Run the adapter in this terminal
  tools                                             The /tools address as a local MCP command (key in KNOWZ_OPENBOT_KEY)
  skill install | uninstall                         Add the Knowz memory skill to ~/.agents/skills
  doctor [--read-only]                              Check everything, with one test memory
  uninstall                                         Remove the service, the skill and the settings

A new key goes to the clipboard. Use --print-key to print it instead.`;

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      profile: { type: "string" },
      port: { type: "string" },
      vault: { type: "string" },
      "create-vault": { type: "boolean", default: false },
      "allow-host": { type: "string", multiple: true },
      "read-only": { type: "boolean", default: false },
      "print-key": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", default: false },
    },
  });
  if (values.version) return print(VERSION);
  const [command, action, name, agentName] = positionals;
  if (values.help || !command) return print(USAGE);

  switch (command === "agent" || command === "shared" || command === "service" || command === "skill" ? `${command} ${action}` : command) {
    case "setup": {
      if (!values.profile) throw usage("Name the Knowz profile: knowz-openbot setup --profile <profile>");
      const config = configExists() ? loadConfig() : newConfig(values.profile);
      if (config.profile !== values.profile && config.agents.length > 0) {
        throw usage(`The agents use vaults of the profile "${config.profile}". Remove them before you change the profile.`);
      }
      config.profile = values.profile;
      if (values.port) config.port = Number(values.port);
      if (values["allow-host"]) config.allowedHosts = values["allow-host"];
      const vaults = await new KnowzApi({ signIn: () => readSignIn(config.profile) }).listVaults();
      saveConfig(config);
      return print(`Signed in with the Knowz profile "${config.profile}" (${vaults.length} vaults). Next: knowz-openbot service install`);
    }
    case "connect":
      return connect(values.vault);
    case "disconnect": {
      const { port } = loadConfig();
      requireOpenBot();
      const changed = await inOpenBot((openbot) => disconnectEveryAgent(openbot, `http://127.0.0.1:${port}`));
      return print(`OpenBot memory is back for: ${changed.join(", ") || "no agent"}. What was saved in Knowz stays in Knowz.`);
    }
    case "agent add": {
      const config = loadConfig();
      const wanted = required(name, "agent add <name>");
      checkNameIsFree(config, wanted);
      const vaultId = await vaultFor(config, values, `OpenBot memory: ${wanted}`, `Private memory of the OpenBot agent ${wanted}.`);
      const { agent, key } = newAgent(wanted, vaultId);
      saveConfig({ ...config, agents: [...config.agents, agent] });
      print(`Added the agent "${wanted}" with its private vault ${vaultId}.`);
      return giveKey(config, wanted, key, values["print-key"]);
    }
    case "agent key": {
      const config = loadConfig();
      const agent = findAgent(config, required(name, "agent key <name>"));
      const { key, keyHash } = newAgentKey();
      agent.keyHash = keyHash;
      saveConfig(config);
      print(`The old key of "${agent.name}" does not work any more.`);
      return giveKey(config, agent.name, key, values["print-key"]);
    }
    case "agent list": {
      const config = loadConfig();
      for (const agent of config.agents) {
        const shared = config.shared.flatMap((entry) => {
          const grant = entry.grants.find((candidate) => candidate.agentId === agent.id);
          return grant ? [`${entry.name} (${grant.write ? "read and write" : "read only"})`] : [];
        });
        print(`${agent.name}  vault ${agent.vaultId}  shared: ${shared.join(", ") || "none"}`);
      }
      if (config.agents.length === 0) print("No agents.");
      return;
    }
    case "agent remove": {
      const config = loadConfig();
      const agent = findAgent(config, required(name, "agent remove <name>"));
      saveConfig({
        ...config,
        agents: config.agents.filter((entry) => entry.id !== agent.id),
        shared: config.shared.map((entry) => ({ ...entry, grants: entry.grants.filter((grant) => grant.agentId !== agent.id) })),
      });
      return print(`Removed "${agent.name}". Its memories stay in the Knowz vault ${agent.vaultId}.`);
    }
    case "shared add": {
      const config = loadConfig();
      const wanted = required(name, "shared add <name>");
      checkNameIsFree(config, wanted);
      const vaultId = await vaultFor(config, values, `OpenBot shared memory: ${wanted}`, "Memory that OpenBot agents share.");
      saveConfig({ ...config, shared: [...config.shared, { name: wanted, vaultId, grants: [] }] });
      return print(`Added the shared memory "${wanted}". No agent can use it yet. Next: knowz-openbot shared grant ${wanted} <agent>`);
    }
    case "shared grant":
    case "shared revoke": {
      const config = loadConfig();
      const shared = findShared(config, required(name, `shared ${action} <name> <agent>`));
      const agent = findAgent(config, required(agentName, `shared ${action} <name> <agent>`));
      shared.grants = shared.grants.filter((grant) => grant.agentId !== agent.id);
      if (action === "grant") shared.grants.push({ agentId: agent.id, write: !values["read-only"] });
      saveConfig(config);
      const can = action === "revoke" ? "cannot use" : values["read-only"] ? "can read" : "can read and write";
      return print(`"${agent.name}" ${can} the shared memory "${shared.name}".`);
    }
    case "shared remove": {
      const config = loadConfig();
      const shared = findShared(config, required(name, "shared remove <name>"));
      saveConfig({ ...config, shared: config.shared.filter((entry) => entry !== shared) });
      return print(`Removed "${shared.name}". Its memories stay in the Knowz vault ${shared.vaultId}.`);
    }
    case "service install":
      loadConfig();
      installService();
      return print("The adapter runs now, and it starts when you log in. Check it with: knowz-openbot doctor");
    case "service uninstall":
      return print(uninstallService() ? "The adapter is stopped and does not start again." : "The service was not installed.");
    case "serve":
      return serve();
    case "tools":
      return runToolsBridge(loadConfig().port, process.env.KNOWZ_OPENBOT_KEY);
    case "skill install":
      if (existsSync(skillPath()) && !isOurSkill()) throw usage(`${skillPath()} is a different skill. Move it, then try again.`);
      cpSync(fileURLToPath(new URL("../skills/knowz-memory", import.meta.url)), skillPath(), { recursive: true });
      return print(`Installed ${skillPath()}. Agents see it in a new chat.`);
    case "skill uninstall":
      return print(removeSkill() ? "Removed the skill." : "The skill was not installed.");
    case "doctor":
      if (!(await runDoctor({ readOnly: values["read-only"], print }))) process.exitCode = 1;
      return;
    case "uninstall": {
      uninstallService();
      removeSkill();
      const vaults = configExists() ? loadConfig() : null;
      removeAdapterFiles();
      print("Removed the service, the skill, the settings and all agent keys. The Knowz sign-in was not changed.");
      for (const entry of [...(vaults?.agents ?? []), ...(vaults?.shared ?? [])]) {
        print(`The memories of "${entry.name}" stay in the Knowz vault ${entry.vaultId}.`);
      }
      return;
    }
    default:
      throw usage(`Unknown command. Run: knowz-openbot --help`);
  }
}

/** One memory in place of OpenBot's own, for all agents at once. Run it again after a new agent is made. */
async function connect(vault: string | undefined): Promise<void> {
  requireOpenBot();
  const config = loadConfig();
  const own = config.agents.filter((agent) => !agent.everyAgent).map((agent) => agent.name);
  if (own.length > 0) {
    throw usage(`These agents have a private memory: ${own.join(", ")}. "connect" gives one memory to all agents. Remove them first with: knowz-openbot agent remove <name>`);
  }
  await adapterState(config);
  let entry = config.agents[0];
  if (entry && vault && entry.vaultId.toLowerCase() !== vault.toLowerCase()) {
    throw usage(`The agents already use the vault ${entry.vaultId}. To change it, first run: knowz-openbot agent remove ${entry.name}`);
  }
  if (!entry) {
    const vaultId = await vaultFor(config, { vault, "create-vault": !vault }, "OpenBot memory", "Memory that all OpenBot agents use.");
    entry = newAgent(EVERY_AGENT_SCOPE, vaultId, true).agent;
    config.agents.push(entry);
  }
  // Only a hash of the key is kept, so every run gives all agents a new one.
  const { key, keyHash } = newAgentKey();
  entry.keyHash = keyHash;
  saveConfig(config);
  const result = await inOpenBot((openbot) => connectEveryAgent(openbot, `http://127.0.0.1:${config.port}`, key));
  print(`These agents now remember in the Knowz vault ${entry.vaultId}: ${result.connected.join(", ") || "none"}.`);
  for (const agent of result.left) print(`Not changed: ${agent.name}. Its memory is set to "${agent.memory}".`);
  if (result.olderMemories > 0) print(`${result.olderMemories} older memories stay in OpenBot. The agents do not see them now. "disconnect" brings them back.`);
  for (const agent of result.failed) print(`FAILED: ${agent.name}: ${agent.reason}`);
  if (result.failed.length > 0) process.exitCode = 1;
}

/** Restarts OpenBot to change its settings, and always opens it again in the normal way. */
async function inOpenBot<T>(run: (openbot: OpenBotApp) => Promise<T>): Promise<T> {
  await quitOpenBot();
  try {
    const openbot = await OpenBotApp.start();
    try {
      return await run(openbot);
    } finally {
      await openbot.quit();
    }
  } finally {
    openOpenBot();
  }
}

async function serve(): Promise<void> {
  const readConfig = configReader();
  const config = readConfig();
  const memory = new MemoryService(new KnowzApi({ signIn: () => readSignIn(readConfig().profile) }));
  const log = (line: string) => print(`${new Date().toISOString()} ${line}`);
  const server = createAdapterServer({ readConfig, memory, log });
  const port = await listen(server, config.port).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRINUSE") throw error;
    throw new MemoryError("config", `Port ${config.port} is in use. Stop the other program, or run setup with --port.`);
  });
  log(`knowz-openbot ${VERSION} listens on http://127.0.0.1:${port}/mcp`);
  const stop = () => {
    server.close();
    server.closeIdleConnections();
    setTimeout(() => server.closeAllConnections(), 5_000).unref();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

async function vaultFor(
  config: AdapterConfig,
  values: { vault?: string; "create-vault": boolean },
  title: string,
  description: string,
): Promise<string> {
  if (Boolean(values.vault) === values["create-vault"]) throw usage("Use --create-vault, or --vault <id> of an empty vault.");
  const api = new KnowzApi({ signIn: () => readSignIn(config.profile) });
  if (values["create-vault"]) {
    const old = (await api.listVaults()).find((vault) => vault.name.toLowerCase() === title.toLowerCase());
    if (old) {
      throw usage(`Knowz already has a vault "${old.name}". To use it with its memories, replace --create-vault with: --vault ${old.id}`);
    }
  }
  const vault = values.vault ? await api.getVault(values.vault) : await api.createVault(title, description);
  const { total } = await api.listItems(vault.id, 1, 1);
  if (total > 0) {
    print(`Note: the vault "${vault.name}" already has ${total} note(s). Its agents can read, change and delete all of them.`);
  }
  if (!vault.canRead || !vault.canWrite) throw new MemoryError("forbidden", `The sign-in cannot write to the vault "${vault.name}".`);
  return vault.id;
}

function giveKey(config: AdapterConfig, agent: string, key: string, printKey: boolean): void {
  print(`In OpenBot, open the settings of this agent, choose Memory > Hindsight > Local server, and use:`);
  print(`  Server address: http://127.0.0.1:${config.port}/mcp`);
  if (printKey) return print(`  API key: ${key}`);
  if (process.platform === "darwin") {
    execFileSync("pbcopy", { input: key });
    return print(`  API key: it is on the clipboard now, and it is not shown again`);
  }
  print(`  API key: run "knowz-openbot agent key ${agent} --print-key" in a private terminal`);
}

function findAgent(config: AdapterConfig, name: string) {
  const agent = config.agents.find((entry) => entry.name === name);
  if (!agent) throw usage(`There is no agent "${name}". Run: knowz-openbot agent list`);
  return agent;
}

function findShared(config: AdapterConfig, name: string) {
  const shared = config.shared.find((entry) => entry.name === name);
  if (!shared) throw usage(`There is no shared memory "${name}".`);
  return shared;
}

function checkNameIsFree(config: AdapterConfig, name: string): void {
  // Checked before a vault is made, so a wrong name leaves nothing behind.
  checkName(name);
  if ([...config.agents, ...config.shared].some((entry) => entry.name === name)) throw usage(`The name "${name}" is in use.`);
}

function checkName(name: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/u.test(name) || name === PRIVATE_SCOPE || name === EVERY_AGENT_SCOPE) {
    throw usage(`Use lowercase letters, digits and hyphens for a name. "${PRIVATE_SCOPE}" and "${EVERY_AGENT_SCOPE}" are reserved.`);
  }
}

function skillPath(): string {
  return join(homedir(), ".agents", "skills", "knowz-memory");
}

function isOurSkill(): boolean {
  const file = join(skillPath(), "SKILL.md");
  return existsSync(file) && readFileSync(file, "utf8").includes("knowz_memory_correct");
}

function removeSkill(): boolean {
  if (!isOurSkill()) return false;
  rmSync(skillPath(), { recursive: true });
  return true;
}

function required(value: string | undefined, form: string): string {
  if (value) return value;
  throw usage(`Use: knowz-openbot ${form}`);
}

function usage(message: string): MemoryError {
  return new MemoryError("invalid", message);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const known = error instanceof MemoryError || (error instanceof Error && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS"));
  process.stderr.write(`${known ? (error as Error).message : toMemoryError(error).message}\n`);
  if (!known && process.env.KNOWZ_OPENBOT_DEBUG === "1") process.stderr.write(`${(error as Error).stack}\n`);
  process.exitCode = 1;
});
