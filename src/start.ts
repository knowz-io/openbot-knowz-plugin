import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { accountNamed, addAccount, listAccounts, openAccount, type SavedAccount } from "./accounts.ts";
import { ICON_NAME, installIcon } from "./app-icon.ts";
import { askOnScreen } from "./ask.ts";
import { configExists, loadConfig, newConfig, profilesOf, saveConfig } from "./config.ts";
import { routeOf } from "./credentials.ts";
import { adapterState, runDoctor } from "./doctor.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { pause, sameId } from "./helpers.ts";
import { connectLater } from "./later.ts";
import { addressOf, addVault, connect, type Print } from "./manage.ts";
import { COMMAND_MS, installCommand, run } from "./npm.ts";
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
  /** An agent runs this, so the user agrees in a window of macOS. */
  ask: boolean;
}

const SHARED_TITLE = "OpenBot memory";

/** One command from nothing to agents that remember in Knowz. A second run repairs and updates, and keeps the settings. */
export async function start(options: StartOptions, print: Print): Promise<boolean> {
  const manual = options.manual || process.platform !== "darwin";
  if (!manual) requireOpenBot();
  if (options.vault && options.private) throw new MemoryError("invalid", "Use --vault or --private, not both.");
  const questions = process.stdin.isTTY && process.stdout.isTTY && !options.yes && !options.ask ? new Questions() : null;
  try {
    const known = configExists();
    const config = known ? loadConfig() : newConfig("none");
    if (options.port) config.port = Number(options.port);
    if (options.allowHosts) config.allowedHosts = options.allowHosts;
    // Until an agent is connected, a new answer replaces the one before.
    const open = !known || (config.agents.length === 0 && options.account !== undefined);
    const plan: string[] = [];
    if (!known || options.account) {
      const { profile, label } = await chooseAccount(options.account, known ? profilesOf(config) : [], questions, print);
      config.profile = profile;
      plan.push(routeOf(profile) === "local" ? "The memories are in a file on this computer. Nobody makes a backup of it" : `Knowz account: ${label}`);
    }
    let makeVault: (() => Promise<void>) | null = null;
    if (open || options.vault || options.private) {
      const vaultId = options.private ? null : (options.vault ?? (await chooseVault(config.profile, questions)));
      if (vaultId === null) {
        config.newAgents.main = null;
        plan.push("Each agent gets its own new vault");
      } else {
        // Without agents, a vault that is listed already comes from an earlier answer.
        const usable = config.vaults.filter((vault) => vault.profile === config.profile && !vault.protected);
        const listed = vaultId === "" ? (usable.find(({ name }) => name === config.newAgents.main) ?? usable[0]) : config.vaults.find((vault) => sameId(vault.vaultId, vaultId));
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
      plan.push("OpenBot restarts when no agent works: it opens, closes once more, and opens again. Wait for the second time");
      plan.push('What OpenBot remembers now stays in OpenBot, and connected agents do not see it. You can copy it to Knowz later. "knowz-openbot disconnect" brings it back');
    }
    const steps = plan.map((line) => `  - ${line}`).join("\n");
    if (options.ask) await askOnScreen(steps);
    print(`\nThis happens now:\n${steps}`);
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
  - Quit OpenBot when your agents are done, and it happens at once. OpenBot opens, closes once more, and opens again. Wait for the second time.
  - If you do not quit it, it restarts about 10 minutes after the last agent has finished, or 30 minutes with some agents such as Codex.
  - After that, run this, or ask an agent in a new chat to run it: knowz-openbot doctor
  - If agents work until ${until}, nothing is changed. To stop it before: knowz-openbot connect --cancel
If you are an OpenBot agent, send the user these four points word for word, and end your turn now. OpenBot stays busy as long as you wait or check.`);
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

/** Where npx, bunx, and dlx of pnpm or Yarn put a package that they run once. */
const FOR_ONE_RUN = /[\\/](?:_npx|bunx-[^\\/]*|dlx[^\\/]*)[\\/]/u;

/**
 * Such a place can be cleared at any time, and the background program needs one that stays.
 * So the first step installs the package and goes on from there. Null when this copy is already in such a place.
 */
export async function continueInstalled(args: string[], print: Print): Promise<number | null> {
  const here = fileURLToPath(new URL("..", import.meta.url));
  if (!FOR_ONE_RUN.test(here)) return null;
  print("Installing the command knowz-openbot with npm.");
  const directory = mkdtempSync(join(tmpdir(), "knowz-openbot-"));
  try {
    const packed = await run("npm", ["pack", here, "--ignore-scripts", "--pack-destination", directory], process.env, COMMAND_MS);
    if (packed.code !== 0) throw new MemoryError("config", `npm could not install the command. ${packed.out}`);
    const command = await installCommand(join(directory, readdirSync(directory)[0]!), process.env);
    print(`Installed: ${command}`);
    return spawnSync(command, args, { stdio: "inherit" }).status ?? 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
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
