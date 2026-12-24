import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addAccount, openAccount } from "./accounts.ts";
import { type AdapterConfig, newAgent, newConfig } from "./config.ts";
import { profiles, type Route, useEncryptedFile } from "./credentials.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { addVault, type Print } from "./manage.ts";
import { type Memory, MemoryService } from "./memory.ts";
import { type Access, accessOf } from "./scopes.ts";
import type { Questions } from "./start.ts";
import { type BeginOptions, ROUTES, storeFor } from "./store.ts";
import { VERSION } from "./tools.ts";

const TITLE = "OpenBot try-out";
const LOG_HEAD = `# Tries by hand

One line for each run of \`knowz-openbot try --log\`. It has no text of a memory.

| Date | Version | Places | Done (middle time) | Failed | Remark |
| --- | --- | --- | --- | --- | --- |
`;
const HELP = `  save <text>                 Save a fact
  search <question>           Search in all places
  list                        Show what is in the first place
  correct <number> <text>     Give a memory a new text
  forget <number>             Delete a memory
  move <number> <vault>       Move a memory to another place
  add api|mcp|local|<account> Add one more place, to try both together
  end                         Delete what you saved here, and stop`;

export interface TryOptions {
  /** A new account by this route. */
  route: Route;
  begin: BeginOptions;
  /** A sign-in of the Knowz CLI in place of a new account. */
  account?: string;
  log?: string;
}

/**
 * Lets a person try a store by hand, as an agent would use it. Everything of this program is in a folder that
 * goes away at the end, so it does not touch the settings, the agents or OpenBot.
 */
export async function tryByHand(options: TryOptions, questions: Questions, print: Print): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "knowz-openbot-try-"));
  process.env.KNOWZ_OPENBOT_DIR = folder;
  useEncryptedFile();
  const run = new Try(questions, print);
  try {
    await run.add(options.account ?? options.route, options.begin);
    print(`\n${HELP}\n`);
    await run.loop();
  } finally {
    await run.cleanUp();
    rmSync(folder, { recursive: true, force: true });
  }
  if (options.log === undefined) return;
  const remark = await questions.ask("One line about it for the log, or Enter: ").catch(() => "");
  if (!existsSync(options.log)) appendFileSync(options.log, LOG_HEAD);
  appendFileSync(options.log, run.logLine(remark));
  print(`Added a line to ${options.log}`);
}

class Try {
  readonly #questions: Questions;
  readonly #print: Print;
  readonly #memory = new MemoryService(storeFor);
  #config: AdapterConfig | null = null;
  /** The numbers that the person sees. */
  readonly #ids: string[] = [];
  /** The notes that this run made. */
  readonly #made = new Set<string>();
  readonly #places: string[] = [];
  readonly #done: { operation: string; ms: number; failed: boolean }[] = [];

  constructor(questions: Questions, print: Print) {
    this.#questions = questions;
    this.#print = print;
  }

  /** Adds an account and one vault of it. The first one is the main vault. */
  async add(wanted: string, begin: BeginOptions = {}): Promise<void> {
    const isRoute = Object.hasOwn(ROUTES, wanted);
    if (!isRoute && !profiles().some(({ name }) => name === wanted)) throw new MemoryError("invalid", `"${wanted}" is not api, mcp, local or the name of an account.`);
    const profile = isRoute ? await addAccount(this.#print, wanted as Route, begin) : wanted;
    const { label, route } = await openAccount(profile);
    const vaults = (await storeFor(profile).listVaults()).filter((vault) => vault.canWrite);
    const old = vaults.find((vault) => vault.name === TITLE);
    const others = vaults.filter((vault) => vault !== old);
    const choice = others.length === 0 ? 0 : await this.#questions.choose(`Which vault of ${label}?`, [`${old ? "The" : "A new"} vault "${TITLE}"`, ...others.map((vault) => vault.name)]);
    const vaultId = choice === 0 ? old?.id : others[choice - 1]!.id;
    const config = this.#config ?? newConfig(profile);
    const vault = await addVault(config, { profile, ...(vaultId ? { vaultId } : { title: TITLE }) }, this.#print);
    if (config.agents[0]) config.agents[0].also.push({ vault: vault.name, write: true });
    else config.agents.push(newAgent("you", vault.name).agent);
    this.#config = config;
    this.#places.push(isRoute ? route : `${route}, with a sign-in that was there`);
    this.#print(`Ready: the vault "${vault.name}" of ${label}.`);
  }

  async loop(): Promise<void> {
    for (;;) {
      const line = await this.#questions.ask("> ");
      const [, operation = "", rest = ""] = /^(\S+)\s*(.*)$/su.exec(line) ?? [];
      if (operation === "end") return;
      if (!operation) continue;
      const started = performance.now();
      let failed = false;
      try {
        if (!(await this.#run(operation, rest))) {
          this.#print(HELP);
          continue;
        }
      } catch (error) {
        failed = true;
        const { kind, message } = toMemoryError(error);
        this.#print(`  FAILED (${kind}): ${message}`);
      }
      const ms = Math.round(performance.now() - started);
      // The time of a sign-in is the time of the person.
      if (operation !== "add") this.#print(`  ${ms} ms`);
      this.#done.push({ operation, ms, failed });
    }
  }

  async #run(operation: string, rest: string): Promise<boolean> {
    const { config, access } = this.#agent();
    const [, number = "", text = ""] = /^(\d+)\s*(.*)$/su.exec(rest) ?? [];
    const id = this.#ids[Number(number) - 1] ?? "";
    if (["correct", "forget", "move"].includes(operation) && !id) throw new MemoryError("invalid", "Give the number of a memory from a search or a list.");
    switch (operation) {
      case "save": {
        const { memory, created } = await this.#memory.save(config, access, rest);
        if (created) this.#made.add(memory.id);
        this.#show(memory, created ? "" : "It was there already. ");
        return true;
      }
      case "search": {
        const { memories, complete, byWords, failed } = await this.#memory.recall(config, access, rest);
        if (memories.length === 0) this.#print("  Nothing was found.");
        for (const memory of memories) this.#show(memory);
        if (byWords.length > 0) this.#print(`  Searched by words only: ${byWords.join(", ")}. A memory with other words is not found there.`);
        if (!complete) this.#print("  Search by meaning did not cover everything, so a memory can be missing.");
        for (const { vault, reason } of failed) this.#print(`  Not searched: ${vault}. ${reason}`);
        return true;
      }
      case "list": {
        const { memories, total } = await this.#memory.list(access, undefined, 1);
        for (const memory of memories) this.#show(memory);
        this.#print(`  ${total} in all`);
        return true;
      }
      case "correct":
        this.#show(await this.#memory.correct(access, id, text));
        return true;
      case "forget":
        await this.#memory.forget(access, id);
        this.#made.delete(id);
        this.#print("  It is deleted.");
        return true;
      case "move": {
        const moved = await this.#memory.move(access, id, text);
        if (this.#made.delete(id)) this.#made.add(moved.id);
        this.#ids[Number(number) - 1] = moved.id;
        this.#show(moved);
        return true;
      }
      case "add":
        await this.add(rest);
        return true;
      default:
        return false;
    }
  }

  #show(memory: Memory, before = ""): void {
    const known = this.#ids.indexOf(memory.id);
    const number = known === -1 ? this.#ids.push(memory.id) : known + 1;
    const text = memory.text.replace(/\s+/gu, " ");
    this.#print(`  ${number}. ${before}${text.length > 200 ? `${text.slice(0, 200)}…` : text}  [${memory.vault}]`);
  }

  #agent(): { config: AdapterConfig; access: Access } {
    const config = this.#config!;
    return { config, access: accessOf(config, config.agents[0]!) };
  }

  /** Deletes the notes of this run, and says what it cannot delete. */
  async cleanUp(): Promise<void> {
    if (!this.#config) return;
    const { config, access } = this.#agent();
    const left: string[] = [];
    for (const id of this.#made) await this.#memory.forget(access, id).catch(() => left.push(id));
    const gone = this.#made.size - left.length;
    if (gone > 0) this.#print(gone === 1 ? "Deleted the memory of this try." : `Deleted the ${gone} memories of this try.`);
    if (left.length > 0) this.#print(`${left.length} memories of this try could not be deleted. Delete them in Knowz, in: ${config.vaults.map((vault) => vault.name).join(", ")}.`);
    if (this.#places.includes("api")) {
      this.#print("The sign-in is gone from this computer. In Knowz it stays in the list of your sign-ins until you revoke it there.");
    }
    if (this.#places.includes("mcp")) {
      this.#print("The sign-in by MCP is gone from this computer. Knowz ends it by itself after 90 days at most.");
    }
  }

  logLine(remark: string): string {
    const operations = [...new Set(this.#done.map(({ operation }) => operation))].map((name) => {
      const times = this.#done.filter(({ operation }) => operation === name).map(({ ms }) => ms).sort((one, other) => one - other);
      return `${name} ${times.length}${name === "add" ? "" : ` (${times[Math.floor(times.length / 2)]} ms)`}`;
    });
    const failed = this.#done.filter((entry) => entry.failed).map(({ operation }) => operation);
    const cells = [new Date().toISOString().slice(0, 10), VERSION, this.#places.join(" + "), operations.join(", "), failed.join(", ") || "none", remark];
    return `| ${cells.map((cell) => cell.replace(/[|\s]+/gu, " ").trim()).join(" | ")} |\n`;
  }
}
