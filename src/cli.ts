#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { accountNamed, type Accounts, addAccount, listAccounts, openAccount } from "./accounts.ts";
import { ICON_NAME, installIcon, removeIcon } from "./app-icon.ts";
import { runToolsBridge } from "./bridge.ts";
import {
  type AdapterConfig,
  AgentName,
  configExists,
  configReader,
  loadConfig,
  madeFrom,
  MOST_SUMMARY_FROM,
  newAgent,
  newAgentKey,
  type Processing,
  profilesOf,
  protectVault,
  removeAdapterFiles,
  saveConfig,
  shortenLog,
  type VaultConfig,
  VaultName,
} from "./config.ts";
import { type Embeddings, entryOf, expectPerson, forgetSignIn, keychainWaits, profiles, type Route, routeOf, saveAccount, serverOf } from "./credentials.ts";
import { adapterState, runDoctor } from "./doctor.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { oneLine } from "./helpers.ts";
import { cancelLater, connectWhenQuiet } from "./later.ts";
import { addressOf, addVault, agentNamed, checkProcessing, checkVaults, connect, disconnect, firstAccess, readOldMemories, renewAccount, vaultNamed } from "./manage.ts";
import { runMarketplaceServer } from "./marketplace.ts";
import { MemoryService } from "./memory.ts";
import { addNewVaults } from "./new-vaults.ts";
import { busyCheck, openBotInstalled, OpenBotBusy } from "./openbot-app.ts";
import { OpenBotWork } from "./openbot-work.ts";
import { processNotes } from "./process.ts";
import { createAdapterServer, listen } from "./server.ts";
import { installService, removeJob, uninstallService } from "./service.ts";
import { openInBrowser } from "./sign-in.ts";
import { newSettingsLink } from "./settings.ts";
import { installSkills, removeSkills, setupGuide } from "./skills.ts";
import { connectOrLater, continueInstalled, Questions, start } from "./start.ts";
import { ROUTE_TEXT, ROUTES, storeFor } from "./store.ts";
import { checkEmbeddings, localFile } from "./store-local.ts";
import { type OldNote, Sync } from "./sync.ts";
import { VERSION } from "./tools.ts";
import { tryByHand } from "./try.ts";

/** What stays in Knowz when a sign-in is gone from this computer. */
const STAYS: Record<Route, string> = {
  api: " Its key still works until you revoke it in the settings of your Knowz account, where it is called \"Knowz memory for OpenBot\".",
  mcp: " Knowz does not list a sign-in by MCP, and ends it by itself after 90 days at most.",
  local: "",
};

const USAGE = `knowz-openbot ${VERSION}: Knowz as the memory of OpenBot agents

  start                                  Set everything up, step by step. A second run updates and repairs
    --account <account>                  The Knowz account: a sign-in name, an email or a workspace
    --vault <id> | --private             One Knowz vault for all agents, or a new one for each agent
    --yes                                Ask nothing
    --ask                                For agents: ask the user in a window of macOS
    --manual [--port <n>] [--allow-host <name>]   Only write the settings, for OpenBot in a container
  install                                Install this command, or update it. With npx, start does that too
  settings                               Open the page where you choose vaults and rules for each agent

  show                                   Show agents, vaults and rules
  accounts                               Show the Knowz accounts on this computer
  account add [--api-url <address>]      Sign in to one more account, in the browser
              [--route api|mcp|local]    Knowz by its API, by MCP, or a file on this computer without an account
  account renew [<account>]              Sign in again when a sign-in ended, and keep its vaults
  account set <account>                  Search a local account by meaning, with a model server on this computer:
              --embeddings <address> --model <name>    Without them, it searches by words
  account remove <account>               Remove a sign-in that this program made
  vaults [--account <account>]           Show the Knowz vaults that an agent could use
  try [--route api|mcp|local]            Save and search by hand, without OpenBot. It leaves the settings alone
      [--account <account>] [--log <file>]     Use a sign-in of the Knowz CLI. Add a line about the try to a file

  vault add <name> [--account <account>] (--vault <id> | --create <title>) [--save <rule>] [--search <rule>] [--children] [--protect | --no-protect]
  vault set <name> [--save <rule>] [--search <rule>] [--children | --no-children] [--protect | --no-protect] [--rename <name>]
                                         A protected vault can be read by agents, and never changed
    [--graph] [--summary] [--no-index]   What Knowz makes from new memories, for add and set. Usual: only chunks and the search index.
                                         --graph is entity extraction and the graph, and a search then also follows people and places.
                                         --no-graph, --no-summary and --index take a choice back
    [--summary-from <characters>]        A summary only of memories with this length or more. Usual: 2000. For all of them: 0
  vault process <name> [--yes]           Let Knowz do the same with the memories of agents that are there already
  vault remove <name>                    The vault and its memories stay in Knowz
  agent set <agent>... | --all [--like <agent>] [--main <vault>] [--also <vault>] [--read <vault>] [--drop <vault>]
                                         --also can write, --read cannot, --like copies the access of another agent
    --new-vaults read | write | none [--account <account>]   Vaults that somebody makes later at the top of the account
  agent add <name> [--main <vault>]      Add an agent by hand, and make its key
  agent key <name>                       Make a new key; the old key stops working
  agent remove <name>
  new-agents [<vault> | private]         The main vault of agents that you make later. It takes the options of agent set too

  connect | disconnect                   Switch all OpenBot agents to Knowz, or back (macOS, restarts OpenBot)
  connect --later | --cancel             Connect in the background when no agent works, or stop waiting for that
  sync [--yes] [--similar] [--json]      Bring what OpenBot remembered before into Knowz, without duplicates (macOS, restarts OpenBot)
                                         It shows the list first. --similar also copies what is nearly the same as a note
  doctor [--read-only]                   Check everything, with one test memory
  service install | uninstall            Keep the adapter running (macOS)
  serve                                  Run the adapter in this terminal
  tools                                  The /tools address as a local MCP command (key in KNOWZ_OPENBOT_KEY)
  marketplace                            What the OpenBot Marketplace starts: tools with which an agent sets this up
  icon install | uninstall               Put an icon in the Applications folder that opens the settings (macOS)
  skill install | uninstall              Add the Knowz skills to ~/.agents/skills
  guide                                  Print the instructions for an AI agent that sets this up for you
  --version                              Print the version of this command
  uninstall                              Remove the service, the skills and the settings

show, accounts and vaults also take --json. A new key goes to the clipboard. Use --print-key to print it instead.`;

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

/** How long a new vault in Knowz waits until the agents that may use later vaults have it. */
const NEW_VAULTS_MS = 5 * 60_000;
const GROUPS = ["account", "vault", "agent", "service", "icon", "skill"];

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    allowNegative: true,
    options: {
      account: { type: "string" },
      vault: { type: "string" },
      private: { type: "boolean", default: false },
      manual: { type: "boolean", default: false },
      port: { type: "string" },
      "allow-host": { type: "string", multiple: true },
      yes: { type: "boolean", short: "y", default: false },
      ask: { type: "boolean", default: false },
      "api-url": { type: "string" },
      "mcp-url": { type: "string" },
      route: { type: "string" },
      embeddings: { type: "string" },
      model: { type: "string" },
      log: { type: "string" },
      create: { type: "string" },
      save: { type: "string" },
      search: { type: "string" },
      children: { type: "boolean" },
      protect: { type: "boolean" },
      index: { type: "boolean" },
      summary: { type: "boolean" },
      "summary-from": { type: "string" },
      graph: { type: "boolean" },
      rename: { type: "string" },
      main: { type: "string" },
      also: { type: "string", multiple: true, default: [] },
      read: { type: "string", multiple: true, default: [] },
      drop: { type: "string", multiple: true, default: [] },
      all: { type: "boolean", default: false },
      like: { type: "string" },
      "new-vaults": { type: "string" },
      later: { type: "boolean", default: false },
      cancel: { type: "boolean", default: false },
      wait: { type: "boolean", default: false },
      "begun-by-agent": { type: "boolean", default: false },
      "read-only": { type: "boolean", default: false },
      similar: { type: "boolean", default: false },
      "print-key": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", default: false },
    },
  });
  if (values.version) return print(VERSION);
  // A bare `npx @knowzai/openbot-memory` is a person who wants to begin.
  const [command = process.stdin.isTTY && !configExists() ? "start" : undefined, ...rest] = positionals;
  if (values.help || !command) return print(USAGE);
  const grouped = GROUPS.includes(command);
  const name = grouped ? rest[1] : rest[0];

  const route = grouped ? `${command} ${rest[0]}` : command;
  // A word too many is a mistake, and a success message would hide it.
  const words = route === "agent set" ? rest.length : command === "agent" || command === "vault" || ["account renew", "account remove", "account set"].includes(route) ? 2 : grouped || command === "new-agents" ? 1 : 0;
  if (rest.length > words) throw usage(`"${rest[words]}" does not belong there. A name with a space needs quotes. See: knowz-openbot --help`);

  if (command !== "serve") expectPerson((line) => process.stderr.write(`${line}\n`));
  switch (route) {
    case "start": {
      const code = await continueInstalled(argv.includes("start") ? argv : ["start", ...argv], print);
      if (code !== null) process.exitCode = code;
      else if (!(await start({ ...values, allowHosts: values["allow-host"] }, print))) process.exitCode = 1;
      return;
    }
    case "install": {
      const code = await continueInstalled(["--version"], print);
      if (code === null) return print(`This is the installed command, version ${VERSION}.`);
      process.exitCode = code;
      return;
    }
    case "settings": {
      const config = loadConfig();
      await adapterState(config);
      const link = newSettingsLink(config.port);
      if (!openInBrowser(link)) return print(`Open this link in the next two minutes. It works once:\n${link}`);
      return print("The settings are open in your browser. The link works once. Run this again to open them again.");
    }
    case "show":
      return show(loadConfig(), values.json);
    case "accounts": {
      const known = await listAccounts(configExists() ? profilesOf(loadConfig()) : []);
      const { accounts, broken, others } = known;
      if (values.json) {
        return print(JSON.stringify({ accounts: accounts.map(({ profile, workspace, email }) => ({ account: profile, workspace, email })), broken, not_opened: others }, null, 2));
      }
      for (const { profile, label } of accounts) print(`${profile}  ${label}`);
      printRest(known);
      if (accounts.length + broken.length + others.length === 0) print("No Knowz sign-in. Run: knowz-openbot account add");
      return;
    }
    case "account add": {
      const route = await chosenRoute(values);
      const main = configExists() ? loadConfig().profile : undefined;
      // A second account is most often on the same server.
      const usual = main !== undefined && routeOf(main) === route ? serverOf(main) : undefined;
      const embeddings = embeddingsIn(values);
      if (embeddings) await checkEmbeddings(embeddings);
      const profile = await addAccount(print, route, { url: values[route === "mcp" ? "mcp-url" : "api-url"] ?? usual, ...(embeddings && { embeddings }) });
      if (route === "local") {
        print(`Added the account "${profile}": memories in a file on this computer, ${localFile(profile)}`);
        return print(`Nobody makes a backup of it. Make a vault in it with: knowz-openbot vault add <name> --account ${profile} --create "<title>" --save "<rule>"`);
      }
      const [{ label }, vaults] = await Promise.all([openAccount(profile), storeFor(profile).listVaults()]);
      print(`Added the account "${profile}": ${label}. It can open ${vaults.length === 1 ? "one vault" : `${vaults.length} vaults`}. Use it with --account ${profile}, or on the settings page.`);
      if (vaults.length === 0) print("That is normal for a new account: the setup makes the first vault, so go on. Only if you know that the account has vaults, the choice on the Knowz page was No vaults, and a new sign-in is needed.");
      return;
    }
    case "account renew": {
      const profile = await renewAccount(rest[1], (old) => {
        if (routeOf(old) === "local") throw usage(`"${old}" is a file on this computer. It has no sign-in that can end.`);
        return addAccount(print, routeOf(old), { url: values["api-url"] ?? values["mcp-url"] ?? serverOf(old) });
      });
      return print(`Signed in again. The vaults use the account "${profile}" now, and no restart is needed.`);
    }
    case "try": {
      const { account, log } = values;
      const embeddings = embeddingsIn(values);
      if (embeddings) await checkEmbeddings(embeddings);
      const route = account === undefined ? await chosenRoute(values) : "api";
      const begin = { url: values[route === "mcp" ? "mcp-url" : "api-url"], ...(embeddings && { embeddings }) };
      const questions = new Questions();
      try {
        return await tryByHand({ route, begin, ...(account && { account }), ...(log && { log: resolve(log) }) }, questions, print);
      } finally {
        questions.close();
      }
    }
    case "account set": {
      const wanted = required(rest[1], "account set <account> --embeddings <address> --model <name>");
      if (!profiles().some((profile) => profile.name === wanted) || routeOf(wanted) !== "local") throw usage(`"${wanted}" is not an account on this computer. A Knowz account searches by meaning by itself.`);
      const embeddings = embeddingsIn(values);
      if (embeddings) await checkEmbeddings(embeddings);
      const { embeddings: _old, ...entry } = entryOf(wanted);
      await saveAccount(wanted, { ...entry, ...(embeddings && { embeddings }) });
      return print(embeddings ? `"${wanted}" searches by meaning now, with ${embeddings.model}.` : `"${wanted}" searches by words now.`);
    }
    case "account remove": {
      const wanted = required(rest[1], "account remove <account>");
      const used = configExists() ? profilesOf(loadConfig()) : [];
      if (used.includes(wanted)) throw usage(`The settings use the account "${wanted}". First remove its vaults, and access to later vaults with --new-vaults none. For a new sign-in, run: knowz-openbot account renew ${wanted}`);
      const route = profiles().some(({ name }) => name === wanted) ? routeOf(wanted) : "api";
      const file = localFile(wanted);
      forgetSignIn(wanted);
      if (route === "local") return print(`Removed the account "${wanted}". Its memories stay in ${file}`);
      return print(`Removed the sign-in "${wanted}" from this computer.${STAYS[route]}`);
    }
    case "vaults": {
      const known = await listAccounts(configExists() ? profilesOf(loadConfig()) : []);
      const wanted = values.account ? [await openAccount(accountNamed(known, values.account))] : known.accounts;
      const lists = await Promise.all(wanted.map(async ({ profile, label }) => ({ profile, label, vaults: await storeFor(profile).listVaults() })));
      if (values.json) return print(JSON.stringify(lists.map(({ profile, vaults }) => ({ account: profile, vaults })), null, 2));
      for (const { profile, label, vaults } of lists) {
        print(`${label}, --account ${profile}`);
        for (const vault of vaults) print(`  ${vault.id}  ${oneLine(vault.name)}${vault.canWrite ? "" : " (read only)"}${vault.description ? `: ${short(vault.description)}` : ""}`);
      }
      if (!values.account) printRest(known);
      return;
    }
    case "vault add": {
      const config = loadConfig();
      const wanted = checkedName(VaultName, name, "vault add <name>");
      if (config.vaults.some((vault) => vault.name === wanted)) throw usage(`The vault name "${wanted}" is in use.`);
      if (!values.vault === !values.create) throw usage("Use --vault <id>, or --create <title> for a new Knowz vault.");
      const profile = values.account ? accountNamed(await listAccounts(profilesOf(config)), values.account) : config.profile;
      const { vault, create, save, search, children } = values;
      const chosen = processingIn(values);
      const added = await addVault(config, { name: wanted, profile, vaultId: vault, title: create, description: save, save, search, children, protected: values.protect, processing: chosen }, print);
      saveConfig(config);
      print(`Added "${added.name}". Belongs here: ${added.save || "no rule yet"}`);
      if (Object.keys(chosen).length > 0) printMade(added);
      return print(`No agent uses it yet. Next: knowz-openbot agent set <agent> ${added.protected ? "--read" : "--also"} ${added.name}`);
    }
    case "vault set": {
      const config = loadConfig();
      const vault = vaultNamed(config, required(name, "vault set <name>"));
      const { save, search, children, rename, protect } = values;
      Object.assign(vault, { ...(save !== undefined && { save }), ...(search !== undefined && { search }), ...(children !== undefined && { children }) });
      if (rename !== undefined) renameVault(config, vault.name, checkedName(VaultName, rename, "vault set <name> --rename <name>"));
      const limited = protect ? protectVault(config, vault) : [];
      if (protect === false) vault.protected = false;
      const chosen = processingIn(values);
      Object.assign(vault.processing, chosen);
      const { lacks } = storeFor(vault.profile);
      checkProcessing(vault, lacks);
      saveConfig(config);
      if (limited.length > 0) print(`These agents could change it, and can only read it now: ${limited.join(", ")}.`);
      print(`Changed "${vault.name}". Agents use it from their next chat.`);
      if (Object.keys(chosen).length === 0) return;
      printMade(vault);
      return print(`The memories that are there already stay as they are.${lacks.includes("origins") ? "" : ` To do the same with them: knowz-openbot vault process ${vault.name}`}`);
    }
    case "vault process":
      return processVault(vaultNamed(loadConfig(), required(name, "vault process <name>")), values.yes);
    case "vault remove": {
      const config = loadConfig();
      const vault = vaultNamed(config, required(name, "vault remove <name>"));
      const users = config.agents.filter((agent) => agent.main === vault.name).map((agent) => agent.name);
      if (users.length > 0) throw usage(`"${vault.name}" is the main vault of: ${users.join(", ")}. First give them another one with: knowz-openbot agent set <agent> --main <vault>`);
      if (config.newAgents.main === vault.name) throw usage(`New agents get "${vault.name}". First run: knowz-openbot new-agents <vault> | private`);
      config.vaults = config.vaults.filter((entry) => entry !== vault);
      for (const access of [...config.agents, config.newAgents]) access.also = access.also.filter((entry) => entry.vault !== vault.name);
      saveConfig(config);
      return print(`Removed "${vault.name}" from the list. The Knowz vault ${vault.vaultId} and its memories stay.`);
    }
    case "agent set": {
      const before = loadConfig();
      const config = structuredClone(before);
      if (!values.all) required(name, "agent set <agent>... | --all");
      const agents = values.all ? config.agents : [...new Set(rest.slice(1).map((entry) => agentNamed(config, entry)))];
      const wanted = await accessOf(config, values);
      for (const agent of agents) {
        const main = wanted.main ?? agent.main;
        if (wanted.drop.includes(main)) throw usage(`"${main}" is the main vault of "${agent.name}". Choose another one with --main.`);
        Object.assign(agent, changedAccess(agent, wanted, main));
      }
      await checkVaults(before, config, storeFor);
      saveConfig(config);
      return agents.forEach(showAgent);
    }
    case "agent add": {
      const config = loadConfig();
      const wanted = checkedName(AgentName, name, "agent add <name>");
      if (config.agents.some((agent) => agent.name === wanted)) throw usage(`The agent name "${wanted}" is in use.`);
      const main = values.main && vaultNamed(config, values.main).name;
      const { agent, key } = main ? newAgent(wanted, main) : await firstAccess(config, wanted, null, print);
      config.agents.push(agent);
      saveConfig(config);
      showAgent(agent);
      return giveKey(config, wanted, key, values["print-key"]);
    }
    case "agent key": {
      const config = loadConfig();
      const agent = agentNamed(config, required(name, "agent key <name>"));
      if (agent.openbotId !== null) throw usage('OpenBot has the key of this agent. To make new keys for all agents, run: knowz-openbot connect');
      const { key, keyHash } = newAgentKey();
      agent.keyHash = keyHash;
      saveConfig(config);
      print(`The old key of "${agent.name}" does not work any more.`);
      return giveKey(config, agent.name, key, values["print-key"]);
    }
    case "agent remove": {
      const config = loadConfig();
      const agent = agentNamed(config, required(name, "agent remove <name>"));
      saveConfig({ ...config, agents: config.agents.filter((entry) => entry !== agent) });
      return print(`Removed "${agent.name}". Its key stops working. Its memories stay in Knowz. In OpenBot, set its Memory to OpenBot.`);
    }
    case "new-agents": {
      const before = loadConfig();
      const config = structuredClone(before);
      if (name && name !== "private") values.main = name;
      const wanted = await accessOf(config, values);
      config.newAgents = changedAccess(config.newAgents, wanted, name === "private" ? null : (wanted.main ?? config.newAgents.main));
      await checkVaults(before, config, storeFor);
      saveConfig(config);
      return showAgent({ ...config.newAgents, name: "New agents", main: config.newAgents.main ?? "a new vault for each" });
    }
    case "connect":
      if (values.cancel) return print(cancelLater() ? "Stopped. OpenBot does not restart, and nothing was changed." : "No background step was waiting.");
      // This is the background step.
      if (values.wait) return connectWhenQuiet({ busy: busyCheck(values["begun-by-agent"]), connect: (line) => connect(line, true) }).then(removeJob);
      if ((await (values.later ? connectOrLater(print) : connect(print).catch(nameLater))) === false) process.exitCode = 1;
      return;
    case "disconnect":
      return disconnect(print);
    case "sync":
      return syncMemories(values);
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
    case "marketplace":
      return runMarketplaceServer();
    case "icon install":
      return print(`Added: ${installIcon()}. It opens the settings page.`);
    case "icon uninstall":
      return print(removeIcon() ? `Removed "${ICON_NAME}" from the Applications folder.` : "There was no icon.");
    case "skill install":
      return print(`Installed in ~/.agents/skills: ${installSkills().join(", ")}. Agents see them in a new chat.`);
    case "skill uninstall":
      return print(`Removed: ${removeSkills().join(", ") || "nothing"}.`);
    case "guide":
      return print(setupGuide());
    case "doctor":
      if (!(await runDoctor({ readOnly: values["read-only"], print }))) process.exitCode = 1;
      return;
    case "uninstall": {
      cancelLater();
      uninstallService();
      removeSkills();
      let left = "";
      try {
        removeIcon();
      } catch (error) {
        left = toMemoryError(error).message;
      }
      const { vaults, agents } = configExists() ? loadConfig() : { vaults: [], agents: [] };
      const files = profiles().filter(({ name }) => routeOf(name) === "local").map(({ name }) => localFile(name));
      const own = profiles().filter(({ name, own }) => own && routeOf(name) !== "local").map(({ name }) => ({ name, route: routeOf(name) }));
      const onServer = vaults.filter(({ profile }) => routeOf(profile) !== "local");
      for (const profile of own) forgetSignIn(profile.name);
      removeAdapterFiles();
      print("Removed the service, the skills, the settings and all agent keys. The sign-ins of your other Knowz programs were not changed.");
      print(left || "The icon in the Applications folder is gone too.");
      if (own.length > 0) print(`Removed the Knowz sign-ins of this program: ${own.map((profile) => profile.name).join(", ")}.`);
      for (const { name, route } of own) print(`${name}:${STAYS[route]}`);
      const connected = agents.filter((agent) => agent.openbotId !== null).map((agent) => agent.name);
      if (connected.length > 0) print(`OpenBot still sends the memory of these agents here: ${connected.join(", ")}. In OpenBot, choose another memory in the settings of each one.`);
      for (const { name: vault, vaultId } of onServer) print(`The memories of "${vault}" stay in the Knowz vault ${vaultId}.`);
      for (const file of files) print(`The memories on this computer stay in ${file}. Delete the file yourself if you do not want them any more.`);
      return;
    }
    default:
      throw usage("Unknown command. Run: knowz-openbot --help");
  }
}

/** Only what the person named. A length for the summary also asks for the summary. */
function processingIn({ index, summary, graph, "summary-from": from }: { index?: boolean; summary?: boolean; graph?: boolean; "summary-from"?: string }): Partial<Processing> {
  if (from !== undefined && summary === false) throw usage("--no-summary and --summary-from do not go together.");
  if (from !== undefined && !(/^\d{1,5}$/u.test(from) && Number(from) <= MOST_SUMMARY_FROM)) throw usage(`--summary-from needs a number of characters from 0 to ${MOST_SUMMARY_FROM}.`);
  return {
    ...(index !== undefined && { index }),
    ...(summary !== undefined && { summary }),
    ...(from !== undefined && { summary: true, summaryFrom: Number(from) }),
    ...(graph !== undefined && { graph }),
  };
}

function printMade({ profile, processing }: VaultConfig): void {
  print(`Knowz makes from new memories: ${madeFrom(processing, routeOf(profile) === "mcp") || "nothing"}.${processing.index ? "" : " Agents find them by words only."}`);
  if (processing.summary || processing.graph) print("Entities, the graph and summaries use the AI of your Knowz plan. A plan without AI leaves them out.");
  if (processing.graph && !processing.index) print("Without the search index, a search does not follow the people and places.");
}

/** Notes of people stay as they are. Without a person at the terminal, the yes is the option --yes. */
async function processVault(vault: VaultConfig, yes: boolean): Promise<void> {
  const store = storeFor(vault.profile);
  if (store.lacks.includes("processing")) throw usage(`"${vault.name}" is in a file on this computer, and Knowz does nothing with it.`);
  const ids = await store.listOwn(vault.vaultId);
  if (ids.length === 0) return print(`There is no memory of an OpenBot agent in "${vault.name}". Notes that people wrote stay as they are.`);
  const memories = ids.length === 1 ? "one memory" : `${ids.length} memories`;
  print(`There ${ids.length === 1 ? "is" : "are"} ${memories} of OpenBot agents in "${vault.name}". Knowz would make: ${madeFrom(vault.processing) || "nothing"}. Notes that people wrote stay as they are, and so does what Knowz made before.`);
  if (vault.processing.summary || vault.processing.graph) print("This uses the AI of your Knowz plan for each of them.");
  const questions = process.stdin.isTTY && process.stdout.isTTY && !yes ? new Questions() : null;
  try {
    if (!yes && !(await questions?.yes("Continue?"))) return print(`Nothing was changed.${questions ? "" : " To do it, run this again with --yes."}`);
  } finally {
    questions?.close();
  }
  const { done, failed } = await processNotes(store, ids, vault.processing, (count) => void (count % 10 === 0 && process.stderr.write(`Asked for ${count} of ${ids.length}\n`)));
  print(`Knowz works on ${done === 1 ? "one memory" : `${done} memories`} now. That can take some minutes.`);
  for (const { id, reason } of failed) print(`NOT DONE: ${id}. ${reason}`);
  if (failed.length > 0) process.exitCode = 1;
}

interface WantedAccess {
  main: string | undefined;
  /** The access of another agent, to begin with. */
  like: Access | undefined;
  also: Access["also"];
  drop: string[];
  later: { profile: string; level: string } | undefined;
}
type Access = Pick<AdapterConfig["agents"][number], "also" | "later">;
interface AccessOptions {
  account?: string | undefined;
  main?: string | undefined;
  like?: string | undefined;
  also: string[];
  read: string[];
  drop: string[];
  "new-vaults"?: string | undefined;
}

async function accessOf(config: AdapterConfig, values: AccessOptions): Promise<WantedAccess> {
  const named = (names: string[]) => names.map((name) => vaultNamed(config, name).name);
  const like = values.like === undefined ? undefined : agentNamed(config, values.like);
  const level = values["new-vaults"];
  if (level !== undefined && !["read", "write", "none"].includes(level)) throw usage("--new-vaults needs one of: read, write, none.");
  return {
    main: values.main === undefined ? like?.main : named([values.main])[0],
    like: like && structuredClone({ also: like.also, later: like.later }),
    also: [...named(values.also).map((vault) => ({ vault, write: true })), ...named(values.read).map((vault) => ({ vault, write: false }))],
    drop: named(values.drop),
    later: level === undefined ? undefined : { level, profile: values.account ? accountNamed(await listAccounts(profilesOf(config)), values.account) : config.profile },
  };
}

function changedAccess<Main extends string | null>(old: Access, { like, also, drop, later }: WantedAccess, main: Main): Access & { main: Main } {
  const from = structuredClone(like ?? old);
  const changed = new Set([main, ...also.map((entry) => entry.vault), ...drop]);
  return {
    main,
    also: [...from.also.filter((entry) => !changed.has(entry.vault)), ...also.filter((entry) => entry.vault !== main)],
    later: later ? [...from.later.filter((entry) => entry.profile !== later.profile), ...(later.level === "none" ? [] : [{ profile: later.profile, write: later.level === "write" }])] : from.later,
  };
}

function printRest({ broken, others }: Accounts): void {
  for (const { profile, reason } of broken) print(`${profile}  NOT USABLE: ${reason}`);
  if (others.length > 0) print(`Other sign-ins on this computer, not opened: ${others.join(", ")}. To use one, name it with --account.`);
}

function show(config: AdapterConfig, json: boolean): void {
  if (json) {
    const { vaults, newAgents } = config;
    const agents = config.agents.map(({ name, main, also, later }) => ({ name, main, also, later }));
    return print(JSON.stringify({ new_vaults_in_account: config.profile, vaults: vaults.map(({ profile, ...vault }) => ({ ...vault, account: profile })), agents, new_agents: { ...newAgents, main: newAgents.main ?? "private" } }, null, 2));
  }
  print("Vaults");
  for (const { name, profile, vaultId, children, protected: closed, processing, save, search } of config.vaults) {
    print(`  ${name}${closed ? " (protected)" : ""}  account ${profile}, Knowz vault ${vaultId}${children ? " and the ones below it" : ""}`);
    print(`    Belongs here: ${save || "no rule"}`);
    if (search) print(`    Look here for: ${search}`);
    if (routeOf(profile) !== "local") print(`    Knowz makes: ${madeFrom(processing, routeOf(profile) === "mcp") || "nothing"}`);
  }
  print("Agents");
  for (const agent of config.agents) showAgent(agent);
  showAgent({ ...config.newAgents, name: "New agents", main: config.newAgents.main ?? "a new vault for each" });
}

function showAgent({ name, main, also, later }: Omit<AdapterConfig["agents"][number], "id" | "keyHash" | "openbotId">): void {
  const others = also.map(({ vault, write }) => `${vault}${write ? "" : " (read only)"}`);
  others.push(...later.map(({ profile, write }) => `vaults made later in ${profile}${write ? "" : " (read only)"}`));
  print(`  ${name}: saves to ${main}${others.length > 0 ? `, also uses ${others.join(", ")}` : ""}`);
}

/** Shows the list, and copies only after a yes. Without a person at the terminal, the yes is the option --yes. */
async function syncMemories({ yes, similar, json }: { yes: boolean; similar: boolean; json: boolean }): Promise<void> {
  const questions = process.stdin.isTTY && process.stdout.isTTY && !yes && !json ? new Questions() : null;
  const say = (line: string) => void process.stderr.write(`${line}\n`);
  try {
    if (questions && !(await questions.yes("OpenBot closes and opens again, because only its own window can read its memories. Continue?"))) return;
    const old = await readOldMemories(say);
    const sync = new Sync(new MemoryService(storeFor));
    const every = (doing: string, total: number) => (done: number) => void (done > 0 && done % 10 === 0 && say(`${doing} ${done} of ${total}`));
    if (old.length > 0) say(`OpenBot is open again. Looking in Knowz for ${old.length} memories.`);
    const notes = await sync.preview(loadConfig(), old, every("Looked for", old.length));
    if (!json) printNotes(notes, similar);
    const wanted = notes.filter((note) => note.state === "new" || (similar && note.state === "similar"));
    const go = wanted.length > 0 && (yes || Boolean(questions && (await questions.yes(`\nCopy ${wanted.length} into Knowz? They also stay in OpenBot.`))));
    const result = go ? await sync.copy(loadConfig(), wanted, every("Copied", wanted.length)) : null;
    if (json) return print(JSON.stringify({ memories: notes, result }, null, 2));
    if (!result) return print(wanted.length === 0 ? "Nothing to copy." : `Nothing was copied.${questions ? "" : " To copy them, run this again with --yes."}`);
    print(`Copied ${result.copied}.${result.there > 0 ? ` ${result.there} were in Knowz in the meantime.` : ""}`);
    for (const { agent, text, reason } of result.failed) print(`NOT COPIED: ${agent}: "${short(text)}". ${reason}`);
    if (result.failed.length === 0) return;
    print("Run this again to copy the rest.");
    process.exitCode = 1;
  } finally {
    questions?.close();
  }
}

function printNotes(notes: OldNote[], similar: boolean): void {
  const fresh = notes.filter((note) => note.state === "new");
  const alike = notes.filter((note) => note.state === "similar");
  print(`${notes.length} memories in OpenBot: ${fresh.length} new, ${notes.length - fresh.length - alike.length} already in Knowz, ${alike.length} nearly the same as a note.`);
  for (const vault of new Set(fresh.map((note) => note.vault))) {
    print(`\nNew, for "${vault}"`);
    for (const { agent, text } of fresh.filter((note) => note.vault === vault)) print(`  ${agent}: ${short(text)}`);
  }
  if (alike.length === 0) return;
  print(`\nNearly the same as a note${similar ? "" : ". These are left out. To copy them too, use --similar"}`);
  for (const { agent, text, like } of alike) print(`  ${agent}: ${short(text)}\n    is like: ${short(like ?? "")}`);
}

/** A person in a terminal is asked. A script or an AI agent that says nothing gets the usual route. */
async function chosenRoute(values: { route?: string; "api-url"?: string; "mcp-url"?: string; embeddings?: string }): Promise<Route> {
  const names = Object.keys(ROUTES) as Route[];
  if (values.route !== undefined) {
    const route = names.find((name) => name === values.route);
    if (!route) throw usage(`--route is one of: ${names.join(", ")}`);
    return route;
  }
  if (values["mcp-url"] !== undefined) return "mcp";
  if (values.embeddings !== undefined) return "local";
  if (values["api-url"] !== undefined || !process.stdin.isTTY) return "api";
  const questions = new Questions();
  try {
    return names[await questions.choose("Where should the memories of this account be?", names.map((name) => `${ROUTE_TEXT[name].name}. ${ROUTE_TEXT[name].about}`))]!;
  } finally {
    questions.close();
  }
}

function embeddingsIn({ embeddings: url, model }: { embeddings?: string; model?: string }): Embeddings | undefined {
  if (url === undefined && model === undefined) return undefined;
  if (!url || !model) throw usage("--embeddings <address> and --model <name> go together.");
  return { url, model };
}

function renameVault(config: AdapterConfig, from: string, to: string): void {
  const renamed = (name: string) => (name === from ? to : name);
  for (const vault of config.vaults) vault.name = renamed(vault.name);
  for (const agent of config.agents) agent.main = renamed(agent.main);
  if (config.newAgents.main !== null) config.newAgents.main = renamed(config.newAgents.main);
  for (const { also } of [...config.agents, config.newAgents]) for (const entry of also) entry.vault = renamed(entry.vault);
}

async function serve(): Promise<void> {
  const readConfig = configReader();
  const config = readConfig();
  shortenLog();
  const memory = new MemoryService(storeFor);
  const log = (line: string) => print(`${new Date().toISOString()} ${line}`);
  const mac = process.platform === "darwin" ? { openLink: (link: string) => void openInBrowser(link) } : {};
  const work = openBotInstalled() ? { work: new OpenBotWork({ connect, readOldMemories }, memory) } : {};
  const server = createAdapterServer({ readConfig, memory, log, ...mac, ...work });
  const port = await listen(server, config.port).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRINUSE") throw error;
    throw new MemoryError("config", `Port ${config.port} is in use. Stop the other program, or run start with --port.`);
  });
  log(`knowz-openbot ${VERSION} listens on http://127.0.0.1:${port}/mcp`);
  const look = () => addNewVaults(memory, log).catch((error: unknown) => log(`new vaults failed:${toMemoryError(error).kind}`));
  void look();
  const looking = setInterval(() => (shortenLog(), look()), NEW_VAULTS_MS);
  const stop = () => {
    clearInterval(looking);
    server.close();
    server.closeIdleConnections();
    setTimeout(() => server.closeAllConnections(), 5_000).unref();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

function giveKey(config: AdapterConfig, agent: string, key: string, printKey: boolean): void {
  print("In OpenBot, open the settings of this agent, choose Memory > Hindsight > Local server, and use:");
  print(`  Server address: ${addressOf(config)}/mcp`);
  if (printKey) return print(`  API key: ${key}`);
  if (process.platform === "darwin") {
    execFileSync("pbcopy", { input: key });
    return print("  API key: it is on the clipboard now, and it is not shown again");
  }
  print(`  API key: run "knowz-openbot agent key ${agent} --print-key" in a private terminal`);
}

function checkedName(schema: typeof VaultName | typeof AgentName, value: string | undefined, form: string): string {
  const result = schema.safeParse(required(value, form));
  if (result.success) return result.data;
  throw usage(result.error.issues[0]!.message);
}

function required(value: string | undefined, form: string): string {
  if (value) return value;
  throw usage(`Use: knowz-openbot ${form}`);
}

function nameLater(error: unknown): never {
  if (error instanceof OpenBotBusy) error.message += " To connect without waiting for it here: knowz-openbot connect --later";
  throw error;
}

function short(text: string): string {
  const line = oneLine(text);
  return line.length > 100 ? `${line.slice(0, 99)}…` : line;
}

function usage(message: string): MemoryError {
  return new MemoryError("invalid", message);
}

/**
 * Node.js does not end while macOS still shows its question, and `process.exit` waits for it too.
 * So a command that gave up ends itself with a signal. Its message is already written.
 */
const end = (): void => {
  if (process.exitCode && keychainWaits()) process.kill(process.pid, "SIGKILL");
};

main(process.argv.slice(2)).then(end, (error: unknown) => {
  const known = error instanceof MemoryError || (error instanceof Error && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS"));
  process.stderr.write(`${known ? (error as Error).message : toMemoryError(error).message}\n`);
  if (!known && process.env.KNOWZ_OPENBOT_DEBUG === "1") process.stderr.write(`${(error as Error).stack}\n`);
  process.exitCode = 1;
  end();
});
