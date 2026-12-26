import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { ICON_NAME, installIcon } from "./app-icon.ts";
import { accountNamed, addAccount, listAccounts, openAccount, type SavedAccount } from "./accounts.ts";
import { configExists, loadConfig, newConfig, profilesOf, saveConfig } from "./config.ts";
import { routeOf } from "./credentials.ts";
import { adapterState, runDoctor } from "./doctor.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { pause } from "./helpers.ts";
import { connectLater, WHEN } from "./later.ts";
import { addressOf, addVault, connect, type Print } from "./manage.ts";
import { OpenBotBusy, requireOpenBot } from "./openbot-app.ts";
import { installService } from "./service.ts";
import { installSkills } from "./skills.ts";
import { storeFor } from "./store.ts";

export interface StartOptions {
  account?: string;
  /** The Knowz vault that all agents use. */
  vault?: string;
  /** A new vault for each agent. */
  private: boolean;
  port?: string;
  allowHosts?: string[];
  /** Only write the settings. For OpenBot in a container or on another system. */
  manual: boolean;
  yes: boolean;
}

const SHARED_TITLE = "OpenBot memory";

/** One command from nothing to agents that remember in Knowz. A second run repairs and updates, and keeps the settings. */
export async function start(options: StartOptions, print: Print): Promise<boolean> {
  const manual = options.manual || process.platform !== "darwin";
  if (!manual) requireOpenBot();
  if (options.vault && options.private) throw new MemoryError("invalid", "Use --vault or --private, not both.");
  const questions = process.stdin.isTTY && process.stdout.isTTY && !options.yes ? new Questions() : null;
  try {
    const known = configExists();
    const config = known ? loadConfig() : newConfig("none");
    if (options.port) config.port = Number(options.port);
    if (options.allowHosts) config.allowedHosts = options.allowHosts;
    const plan: string[] = [];
    if (!known || options.account) {
      const { profile, label } = await chooseAccount(options.account, known ? profilesOf(config) : [], questions, print);
      config.profile = profile;
      plan.push(routeOf(profile) === "local" ? "The memories are in a file on this computer. Nobody makes a backup of it" : `Knowz account: ${label}`);
    }
    let makeVault: (() => Promise<void>) | null = null;
    if (!known || options.vault || options.private) {
      const vaultId = options.private ? null : (options.vault ?? (await chooseVault(config.profile, questions)));
      if (vaultId === null) {
        config.newAgents.main = null;
        plan.push("Each agent gets its own new vault");
      } else {
        const listed = config.vaults.find((vault) => vault.vaultId.toLowerCase() === vaultId.toLowerCase());
        const title = listed?.name ?? (vaultId === "" ? `new vault "${SHARED_TITLE}"` : `vault "${(await storeFor(config.profile).getVault(vaultId)).name}"`);
        plan.push(`Agents without a vault use one memory together: ${title}`);
        makeVault = async () => {
          const wanted = { profile: config.profile, vaultId, title: SHARED_TITLE, description: "Memory that OpenBot agents use together." };
          config.newAgents.main = (listed ?? (await addVault(config, wanted, print))).name;
        };
      }
    } else {
      plan.push(`The settings stay as they are: ${config.agents.length} agent(s), ${config.vaults.length} vault(s)`);
    }
    if (!manual) {
      plan.push("The memory program of Knowz runs in the background and starts when you log in");
      plan.push("Two skills go to ~/.agents/skills. They tell AI agents on this computer how to use this memory, and how to change it for you");
      plan.push(`The icon "${ICON_NAME}" goes to the Applications folder. It opens the settings`);
      plan.push("OpenBot restarts when no agent works: it opens, closes once more, and opens again. Chats, and memories that OpenBot has now, stay in OpenBot");
    }
    print("\nThis happens now:");
    for (const line of plan) print(`  - ${line}`);
    if (questions && !(await questions.yes("\nContinue?"))) throw new MemoryError("invalid", "Stopped. No setting was changed.");

    await makeVault?.();
    saveConfig(config);
    if (manual) {
      print(`\nSaved. Keep this running: knowz-openbot serve\nThen add each agent: knowz-openbot agent add <name>`);
      return true;
    }
    installSkills();
    try {
      installIcon();
    } catch (error) {
      // The settings also open without it.
      print(`No icon in the Applications folder: ${toMemoryError(error).message}`);
    }
    installService();
    await untilReady(config.port);
    print("\nConnecting your agents.");
    const connected = await connectOrLater(print);
    if (connected === null) return true;
    print("");
    const healthy = await runDoctor({ readOnly: false, print });
    print(`\nTo choose accounts, vaults and rules for each agent, open "${ICON_NAME}" in your Applications folder, or run: knowz-openbot settings`);
    return connected && healthy;
  } finally {
    questions?.close();
  }
}

async function chooseAccount(wanted: string | undefined, inUse: string[], questions: Questions | null, print: Print): Promise<SavedAccount> {
  const known = await listAccounts(inUse);
  if (wanted) return openAccount(accountNamed(known, wanted));
  const { accounts, broken, others } = known;
  for (const { profile, reason } of broken) print(`Not usable now: the sign-in "${profile}". ${reason}`);
  if (!questions) {
    const list = [...accounts.map(({ profile, label }) => `  --account ${profile}   ${label}`), ...others.map((name) => `  --account ${name}`)];
    throw new MemoryError(
      "signin",
      list.length > 0
        ? `Choose the Knowz account with one of these options:\n${list.join("\n")}\nTo sign in to another one, run: knowz-openbot account add`
        : "This computer has no Knowz sign-in. Run this in a terminal, and approve it in the browser: knowz-openbot account add\nFor memories on this computer only, without an account: knowz-openbot account add --route local",
    );
  }
  const names = [...accounts.map(({ profile }) => profile), ...others];
  const texts = [...accounts.map(({ label }) => label), ...others.map((name) => `The sign-in "${name}" of the Knowz command line`)];
  for (;;) {
    const add = [`Sign in to ${names.length > 0 ? "another" : "a"} Knowz account in the browser`, ...(accounts.some(({ route }) => route === "local") ? [] : ["No account. Keep the memories in a file on this computer"])];
    const chosen = await questions.choose("Where should your agents remember? You can add more accounts for single agents later.", [...texts, ...add]);
    const name = names[chosen];
    const route = chosen > names.length ? "local" : "api";
    if (!name && route === "api") print("\nSign in to Knowz. The browser opens now.");
    try {
      return await openAccount(name ?? (await questions.pause(() => addAccount(print, route))));
    } catch (error) {
      if (!name || !(error instanceof MemoryError)) throw error;
      print(`\nThe sign-in "${name}" does not work now. ${error.message}`);
    }
  }
}

/** The ID of a vault, "" for a new one that all agents use, or null for one vault for each agent. */
async function chooseVault(profile: string, questions: Questions | null): Promise<string | null> {
  if (!questions) return "";
  const kinds = [
    "One memory for all agents. What one agent learns, the others know too",
    "A private memory for each agent",
    "A vault that I already have, for all agents",
  ];
  const kind = await questions.choose("How should your agents remember? You can change this for each agent later.", kinds);
  if (kind === 1) return null;
  const vaults = await storeFor(profile).listVaults();
  if (kind === 0) {
    const old = vaults.find((vault) => vault.name.toLowerCase() === SHARED_TITLE.toLowerCase());
    if (!old) return "";
    if (await questions.yes(`\nYou already have a vault "${old.name}". Use it again, with its memories?`)) return old.id;
    process.stdout.write("Then choose one of the other two.\n");
    return chooseVault(profile, questions);
  }
  const writable = vaults.filter((vault) => vault.canRead && vault.canWrite);
  if (writable.length === 0) {
    process.stdout.write("This account has no vault that you can write to. Then choose one of the other two.\n");
    return chooseVault(profile, questions);
  }
  return writable[await questions.choose("Which vault?", writable.map((vault) => vault.name))]!.id;
}

/** Connects now, or in the background when an agent works at the moment. Null means later. */
export async function connectOrLater(print: Print): Promise<boolean | null> {
  try {
    return await connect(print);
  } catch (error) {
    if (!(error instanceof OpenBotBusy)) throw error;
  }
  const until = await connectLater();
  print(`
NOT FINISHED YET. An agent works in OpenBot, or worked a short time ago, and a restart would stop it. So the last step waits in the background:
  - ${WHEN}
  - If agents work until ${until}, nothing is changed. To stop it before: knowz-openbot connect --cancel
  - You see the result with: knowz-openbot doctor
If you are an OpenBot agent, tell the user this and end your turn now. OpenBot stays busy as long as you wait or check.
After OpenBot has opened again, the user can ask you in a new chat to run: knowz-openbot doctor`);
  return null;
}

/** Waits longer than the 10 seconds after which macOS starts a service again that ended at once. */
async function untilReady(port: number): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await adapterState({ ...loadConfig(), port });
      return;
    } catch (error) {
      if (attempt === 120) throw error;
      await pause(250);
    }
  }
}

/**
 * `npx` runs this from a cache that npm can clear at any time, and the background program needs a place that stays.
 * So the first step installs the package and goes on from there. Null when this copy is already in such a place.
 */
export function continueInstalled(args: string[], print: Print): number | null {
  const here = fileURLToPath(new URL("..", import.meta.url));
  if (!here.includes(`${sep}_npx${sep}`)) return null;
  print("Installing the command knowz-openbot with npm.");
  const directory = mkdtempSync(join(tmpdir(), "knowz-openbot-"));
  try {
    const quiet = { stdio: "pipe" } as const;
    execFileSync("npm", ["pack", here, "--ignore-scripts", "--pack-destination", directory], quiet);
    execFileSync("npm", ["install", "--global", "--no-fund", "--no-audit", join(directory, readdirSync(directory)[0]!)], quiet);
  } catch (error) {
    const said = String((error as { stderr?: Buffer }).stderr ?? "").split("\n").find((line) => /EACCES|npm error/u.test(line));
    throw new MemoryError("config", `npm could not install the command. ${said ?? ""}`.trim(), { cause: error });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const command = join(execFileSync("npm", ["prefix", "--global"]).toString().trim(), "bin", "knowz-openbot");
  print(`Installed: ${command}`);
  return spawnSync(command, args, { stdio: "inherit" }).status ?? 1;
}

/** Asks a person in the terminal. */
export class Questions {
  #lines: Interface = this.#open();

  async choose(question: string, choices: string[]): Promise<number> {
    process.stdout.write(`\n${question}\n${choices.map((choice, index) => `  ${index + 1}. ${choice}`).join("\n")}\n`);
    for (;;) {
      const number = Number((await this.ask(`Number [1]: `)) || "1");
      if (Number.isInteger(number) && number >= 1 && number <= choices.length) return number - 1;
      process.stdout.write(`Type a number from 1 to ${choices.length}.\n`);
    }
  }

  async yes(question: string): Promise<boolean> {
    return !/^n/iu.test(await this.ask(`${question} [Y/n] `));
  }

  /** Lets another program use the terminal. */
  async pause<T>(run: () => Promise<T>): Promise<T> {
    this.#lines.close();
    try {
      return await run();
    } finally {
      this.#lines = this.#open();
    }
  }

  close(): void {
    this.#lines.close();
  }

  #open(): Interface {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    return lines.on("SIGINT", () => lines.close());
  }

  async ask(question: string): Promise<string> {
    const lines = this.#lines;
    return new Promise((resolve, reject) => {
      const end = () => reject(new MemoryError("invalid", "Stopped."));
      lines.once("close", end);
      lines.question(question).then((answer) => {
        lines.removeListener("close", end);
        resolve(answer.trim());
      }, reject);
    });
  }
}
