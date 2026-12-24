import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { listAccounts, openAccount } from "./accounts.ts";
import { isSignedIn, routeOf, serverOf } from "./credentials.ts";
import type { Activity } from "./activity.ts";
import { type AdapterConfig, AnyNewAgents, ConfigParts, loadConfig, profilesOf, saveConfig, ticketPath } from "./config.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { writePrivateFile } from "./files.ts";
import { accountToRenew, checkVaults, renewAccount } from "./manage.ts";
import type { MemoryService } from "./memory.ts";
import { addNewVaults } from "./new-vaults.ts";
import type { OpenBotWork } from "./openbot-work.ts";
import { ROUTE_TEXT, ROUTES } from "./store.ts";

/** The page itself has nothing private, so these need no session. */
const FILES: Record<string, [name: string, type: string]> = {
  "": ["page.html", "text/html"],
  "/page.css": ["page.css", "text/css"],
  "/page.js": ["page.js", "text/javascript"],
  "/access.js": ["access.js", "text/javascript"],
};

const TICKET_MS = 2 * 60_000;
const SESSION_MS = 8 * 60 * 60_000;

const Ticket = z.object({ hash: z.string(), until: z.number() });
/** What the page can change. It never sees a key, and it cannot add an agent. */
const Change = z.strictObject({
  revision: z.string(),
  profile: ConfigParts.profile,
  vaults: ConfigParts.vaults,
  agents: z.array(z.strictObject({ id: z.uuid(), main: ConfigParts.vaultName, also: ConfigParts.also, later: ConfigParts.later })),
  newAgents: AnyNewAgents,
});
const OneAccount = z.strictObject({ profile: ConfigParts.profile });
const NewSignIn = z.strictObject({ renew: ConfigParts.profile.optional(), route: z.enum(["api", "mcp", "local"]).optional() });
const NewVault = z.strictObject({ profile: ConfigParts.profile, title: z.string().trim().min(1).max(120), description: z.string().max(500) });
const Copy = z.strictObject({ notes: z.array(z.strictObject({ id: z.string(), vault: ConfigParts.vaultName })).max(5_000) });

/**
 * The link of the settings page has a ticket that works once, for two minutes. The page changes it for a
 * session that lives only in this program and in that browser tab, so the link in the history opens nothing.
 */
export function newSettingsLink(port: number): string {
  const ticket = randomBytes(32).toString("base64url");
  writePrivateFile(ticketPath(), JSON.stringify({ hash: hash(ticket), until: Date.now() + TICKET_MS }));
  return `http://127.0.0.1:${port}/settings#${ticket}`;
}

interface NewAccount {
  state: "waiting" | "done" | "failed";
  /** The Knowz page where the person approves the sign-in, and the code that it shows. */
  page: string;
  code: string;
  account?: object;
  error?: string;
}

export interface SettingsOptions {
  memory: MemoryService;
  log: (line: string) => void;
  activity: Activity;
  version: string;
  /** Null where this program cannot restart OpenBot. */
  work: OpenBotWork | null;
}

export class SettingsPage {
  readonly #options: SettingsOptions;
  readonly #memory: MemoryService;
  readonly #sessions = new Map<string, number>();
  #newAccount: NewAccount | null = null;
  #stopSignIn: (() => void) | null = null;

  constructor(options: SettingsOptions) {
    this.#options = options;
    this.#memory = options.memory;
  }

  async handle(request: IncomingMessage, response: ServerResponse, path: string, body: unknown): Promise<void> {
    const route = `${request.method} ${path.slice("/settings".length)}`;
    const file = request.method === "GET" ? FILES[path.slice("/settings".length)] : undefined;
    if (file) return sendFile(response, ...file);
    if (route === "POST /api/open") {
      const session = this.#open(body);
      return session ? send(response, 200, { session }) : send(response, 401, { error: "This link was used or is too old." });
    }
    const given = /^Bearer\s+(\S+)$/iu.exec(request.headers.authorization ?? "")?.[1] ?? "";
    if ((this.#sessions.get(hash(given)) ?? 0) < Date.now()) return send(response, 401, { error: "This page is closed now." });
    try {
      switch (route) {
        case "GET /api/state":
          return send(response, 200, await this.#state());
        case "PUT /api/routing":
          return send(response, 200, await this.#change(parsed(Change, body)));
        case "POST /api/vaults": {
          const { profile, title, description } = parsed(NewVault, body);
          return send(response, 200, await this.#memory.api(profile).createVault(title, description));
        }
        case "POST /api/account": {
          const { profile } = parsed(OneAccount, body);
          if (!isSignedIn(profile)) throw new MemoryError("signin", `This computer has no Knowz sign-in "${profile}".`);
          const { label, lacks } = await openAccount(profile);
          return send(response, 200, { profile, label, lacks, vaults: await this.#memory.api(profile).listVaults() });
        }
        case "POST /api/sign-in":
          return send(response, 200, await this.#signIn(parsed(NewSignIn, body)));
        case "GET /api/sign-in":
          return send(response, 200, this.#newAccount ?? { state: "none" });
        case "GET /api/work":
          return send(response, 200, this.#work().state());
        case "POST /api/connect":
          this.#work().connect();
          return send(response, 200, this.#work().state());
        case "POST /api/old-memories":
          this.#work().look();
          return send(response, 200, this.#work().state());
        case "POST /api/old-memories/copy":
          this.#work().copy(parsed(Copy, body).notes);
          return send(response, 200, this.#work().state());
        default:
          return send(response, 404, { error: "Not found." });
      }
    } catch (error) {
      const failure = toMemoryError(error);
      this.#options.log(`settings failed:${failure.kind}`);
      return send(response, failure === error ? 400 : 500, { error: failure.message });
    }
  }

  #open(body: unknown): string | null {
    const ticket = (body as { ticket?: unknown } | null)?.ticket;
    if (typeof ticket !== "string") return null;
    try {
      const saved = Ticket.parse(JSON.parse(readFileSync(ticketPath(), "utf8")));
      if (saved.hash !== hash(ticket)) return null;
      rmSync(ticketPath());
      if (saved.until < Date.now()) return null;
    } catch {
      return null;
    }
    const session = randomBytes(32).toString("base64url");
    this.#sessions.set(hash(session), Date.now() + SESSION_MS);
    return session;
  }

  /** Begins a sign-in in the browser. The page asks for its state until it ends. A new one replaces the last. */
  async #signIn({ renew, route: wanted }: z.infer<typeof NewSignIn>): Promise<NewAccount> {
    if (renew !== undefined && routeOf(renew) === "local") throw new MemoryError("invalid", `"${renew}" is a file on this computer. It has no sign-in that can end.`);
    if (renew !== undefined) accountToRenew(renew);
    this.#stopSignIn?.();
    const route = renew === undefined ? (wanted ?? "api") : routeOf(renew);
    const usual = renew ?? loadConfig().profile;
    const signIn = await ROUTES[route].begin(routeOf(usual) === route ? { url: serverOf(usual) } : {});
    // It can end before anybody waits for it, and a failure that nobody takes ends this program.
    signIn.done.catch(() => undefined);
    const work: NewAccount = { state: "waiting", page: signIn.page, code: signIn.code };
    this.#newAccount = work;
    this.#stopSignIn = signIn.cancel;
    const finish = async () => {
      const profile = renew === undefined ? await signIn.done : await renewAccount(renew, () => signIn.done);
      const { label, lacks } = await openAccount(profile);
      Object.assign(work, { state: "done", account: { profile, label, lacks, vaults: await this.#memory.api(profile).listVaults() } });
      this.#options.log("signed in");
    };
    finish().catch((error: unknown) => Object.assign(work, { state: "failed", error: toMemoryError(error).message }));
    return work;
  }

  #work(): OpenBotWork {
    if (this.#options.work) return this.#options.work;
    throw new MemoryError("config", "This works only on a Mac with the OpenBot app.");
  }

  async #state(): Promise<object> {
    // The page then also shows the vaults that agents just got.
    await this.#lookForNewVaults();
    const config = loadConfig();
    const inUse = profilesOf(config);
    const { accounts, broken, others } = await listAccounts(inUse);
    const withVaults = await Promise.all(
      accounts.map(async ({ profile, label, lacks }) => {
        try {
          return { profile, label, lacks, vaults: await this.#memory.api(profile).listVaults() };
        } catch (error) {
          return { profile, label, lacks, vaults: [], problem: toMemoryError(error).message };
        }
      }),
    );
    const { activity, version, work } = this.#options;
    const agents = config.agents.map(({ id, openbotId }) => ({ id, connected: openbotId !== null, use: activity.of(id) }));
    return { ...editable(config), routes: ROUTE_TEXT, accounts: withVaults, broken: broken.map((entry) => ({ ...entry, used: inUse.includes(entry.profile) })), others, program: { version, since: activity.since }, status: agents, ...(work ? work.state() : { work: null, notes: null }), restarts: work !== null };
  }

  async #change({ revision, agents, ...rest }: z.infer<typeof Change>): Promise<object> {
    const before = loadConfig();
    if (revision !== revisionOf(before)) {
      throw new MemoryError("invalid", "The settings were changed in another place. Load this page again, then make your change.");
    }
    const choices = new Map(agents.map((agent) => [agent.id, agent]));
    const after: AdapterConfig = {
      ...before,
      ...rest,
      agents: before.agents.map((agent) => ({ ...agent, ...choices.get(agent.id) })),
    };
    await checkVaults(before, after, (profile) => this.#memory.api(profile));
    // The checks took a moment, and nothing may be lost that came in between.
    if (revision !== revisionOf(loadConfig())) throw new MemoryError("invalid", "The settings were changed in another place. Load this page again.");
    saveConfig(after);
    this.#options.log("settings changed");
    // Access to later vaults counts from now on, so this notes the vaults that are there.
    await this.#lookForNewVaults();
    return editable(loadConfig());
  }

  /** The page opens, and a change is saved, also when this fails. */
  async #lookForNewVaults(): Promise<void> {
    const { log } = this.#options;
    await addNewVaults(this.#memory, log).catch((error: unknown) => log(`new vaults failed:${toMemoryError(error).kind}`));
  }
}

function editable(config: AdapterConfig): object {
  const agents = config.agents.map(({ id, name, main, also, later }) => ({ id, name, main, also, later }));
  return { revision: revisionOf(config), profile: config.profile, vaults: config.vaults, agents, newAgents: config.newAgents };
}

function revisionOf(config: AdapterConfig): string {
  return hash(JSON.stringify(config)).slice(0, 16);
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new MemoryError("invalid", `${issue?.message ?? "The change is not valid."}`);
}

function sendFile(response: ServerResponse, name: string, type: string): void {
  const page = readFileSync(new URL(`../settings/${name}`, import.meta.url), "utf8");
  response.writeHead(200, {
    "Content-Type": `${type}; charset=utf-8`,
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(page);
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}
