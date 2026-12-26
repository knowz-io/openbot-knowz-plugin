import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { type AdapterConfig, loadConfig, profilesOf } from "./config.ts";
import { entryOf, serverOf } from "./credentials.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { adapterDirectory } from "./files.ts";
import { pause } from "./helpers.ts";
import { laterReport } from "./later.ts";
import { MemoryService } from "./memory.ts";
import { type Access, accessOf } from "./scopes.ts";
import { storeFor } from "./store.ts";
import { checkEmbeddings } from "./store-local.ts";
import { SERVER_NAME, VERSION } from "./tools.ts";

export interface DoctorOptions {
  /** Without this, the doctor saves one test memory in the main vault of the agents and deletes it again. */
  readOnly: boolean;
  print: (line: string) => void;
}

/** Runs the checks in order. A check that needs an earlier one is left out when that one fails. */
export async function runDoctor(options: DoctorOptions): Promise<boolean> {
  let healthy = true;
  const check = async <T>(name: string, run: () => Promise<{ value: T; detail: string }>): Promise<T | null> => {
    try {
      const { value, detail } = await run();
      options.print(`ok    ${name}: ${detail}`);
      return value;
    } catch (error) {
      healthy = false;
      options.print(`FAIL  ${name}: ${toMemoryError(error).message}`);
      return null;
    }
  };

  const config = await check("setup", async () => {
    const value = loadConfig();
    const mode = statSync(join(adapterDirectory(), "config.json")).mode & 0o077;
    if (mode !== 0 && process.platform !== "win32") {
      throw problem("Other users of this computer can read the settings. Run: knowz-openbot start");
    }
    return { value, detail: `profile ${value.profile}, ${value.agents.length} agent(s), ${value.vaults.length} vault(s)` };
  });
  if (!config) return false;

  await check("adapter", async () => ({ value: true, detail: await adapterState(config) }));
  const later = laterReport();
  if (later) options.print(`${later.mark} connection: ${later.text}`);
  if (later?.mark === "wait ") return false;
  if (later?.mark === "FAIL ") healthy = false;

  const memory = new MemoryService(storeFor);
  const signIns = await Promise.all(
    profilesOf(config).map((profile) =>
      check(`sign-in ${profile}`, async () => {
        const store = memory.api(profile);
        const { workspace, email } = await store.account();
        if (store.route === "local") {
          const { embeddings } = entryOf(profile);
          if (embeddings) await checkEmbeddings(embeddings);
          return { value: true, detail: `a file on this computer, without an account${embeddings ? `, searched by meaning with ${embeddings.model}` : ""}` };
        }
        return { value: true, detail: `${serverOf(profile)} accepts it for ${email || workspace}${store.route === "mcp" ? ", by MCP" : ""}` };
      }),
    ),
  );
  if (signIns.includes(null)) return false;

  if (config.agents.length === 0) {
    options.print("FAIL  agents: no agent is connected. Run: knowz-openbot connect");
    return false;
  }
  const tested = new Set<string>();
  for (const agent of config.agents) {
    const access = accessOf(config, agent);
    const usable = await check(`vaults of ${agent.name}`, async () => {
      const vaults = await memory.status(access);
      const broken = vaults.find((vault) => vault.problem);
      if (broken) throw problem(`${broken.vault}: ${broken.problem}`);
      const lost = vaults.find((vault, index) => access.scopes[index]!.write && !vault.write);
      if (lost) throw problem(`The sign-in cannot write to the vault "${lost.vault}".`);
      return { value: true, detail: vaults.map(({ vault, write, memories }) => `${vault} (${memories}${write ? "" : ", read only"})`).join(", ") };
    });
    if (usable && !options.readOnly && !tested.has(agent.main)) {
      tested.add(agent.main);
      if (memory.api(access.scopes[0].profile).lacks.includes("forget")) {
        options.print(`skip  save and recall as ${agent.name}: the test memory could not be deleted in a vault that is connected by MCP`);
        continue;
      }
      await check(`save and recall as ${agent.name}`, () => saveAndRecall(memory, config, access));
    }
  }
  return healthy;
}

export async function adapterState(config: AdapterConfig): Promise<string> {
  const address = `http://127.0.0.1:${config.port}`;
  const answer = await fetch(`${address}/health`, { signal: AbortSignal.timeout(3_000) })
    .then((response) => response.json() as Promise<{ name?: string; version?: string }>)
    .catch(() => null);
  if (!answer) throw problem(`Nothing answers at ${address}. Run: knowz-openbot service install`);
  if (answer.name !== SERVER_NAME) throw problem(`Another program uses ${address}.`);
  if (answer.version !== VERSION) {
    throw problem(`Version ${answer.version} runs, but ${VERSION} is installed. Run: knowz-openbot service install`);
  }
  return `version ${VERSION} runs at ${address}`;
}

async function saveAndRecall(
  memory: MemoryService,
  config: AdapterConfig,
  access: Access,
): Promise<{ value: true; detail: string }> {
  const code = randomBytes(4).toString("hex");
  const started = performance.now();
  // The note goes away at once, so Knowz makes nothing with AI from it.
  const [main, ...others] = access.scopes;
  const light: Access = { ...access, scopes: [{ ...main, processing: { ...main.processing, summary: false, graph: false } }, ...others] };
  const saved = await memory.save(config, light, `Knowz doctor test ${code}: the harbor ferry leaves at a quarter past nine.`);
  const byWords = memory.api(main.profile).lacks.includes("meaning") || !main.processing.index;
  try {
    // The question shares no key word with the memory, so only a search by meaning can find it.
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const result = await memory.recall(config, access, byWords ? "When does the ferry leave?" : "When does the boat depart?", { vaults: [access.agent.main] });
      if (result.complete && result.memories.some((entry) => entry.id === saved.memory.id)) {
        const seconds = ((performance.now() - started) / 1_000).toFixed(1);
        return { value: true, detail: `saved, found by ${byWords ? "words" : "meaning"} and deleted again in ${seconds} s` };
      }
      await pause(1_000);
    }
    throw problem("The test memory was saved, but a search by meaning did not find it in 15 seconds.");
  } finally {
    await memory.forget(access, saved.memory.id);
  }
}

function problem(message: string): MemoryError {
  return new MemoryError("config", message);
}
