import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { type AdapterConfig, adapterDirectory, loadConfig } from "./config.ts";
import { readSignIn } from "./credentials.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { KnowzApi } from "./knowz-api.ts";
import { MemoryService } from "./memory.ts";
import { type Access, accessOf } from "./scopes.ts";
import { SERVER_NAME, VERSION } from "./tools.ts";

export interface DoctorOptions {
  /** Without this, the doctor saves one test memory in each private vault and deletes it again. */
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
      throw problem("Other users of this computer can read the configuration. Run setup again.");
    }
    return { value, detail: `profile ${value.profile}, ${value.agents.length} agent(s), ${value.shared.length} shared` };
  });
  if (!config) return false;

  await check("adapter", async () => ({ value: true, detail: await adapterState(config) }));

  const api = new KnowzApi({ signIn: () => readSignIn(config.profile) });
  const vaults = await check("sign-in", async () => {
    const value = await api.listVaults();
    return { value, detail: `${readSignIn(config.profile).apiUrl} accepts profile ${config.profile}` };
  });
  if (!vaults) return false;

  if (config.agents.length === 0) {
    options.print("FAIL  agents: no agent is added. Run: knowz-openbot agent add <name> --create-vault");
    return false;
  }
  const memory = new MemoryService(api);
  for (const agent of config.agents) {
    const access = accessOf(config, agent);
    const usable = await check(`vaults of ${agent.name}`, async () => {
      const scopes = await memory.status(access);
      const own = scopes[0];
      if (!own?.write) throw problem(`The sign-in cannot write to the vault "${own?.vault}".`);
      return {
        value: true,
        detail: scopes.map((scope) => `${scope.scope} = "${scope.vault}" (${scope.memories})`).join(", "),
      };
    });
    if (usable && !options.readOnly) {
      await check(`save and recall as ${agent.name}`, () => saveAndRecall(memory, config, access));
    }
  }
  return healthy;
}

async function adapterState(config: AdapterConfig): Promise<string> {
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
  const saved = await memory.save(config, access, `Knowz doctor test ${code}: the harbor ferry leaves at a quarter past nine.`);
  try {
    // The question shares no key word with the memory, so only a search by meaning can find it.
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const result = await memory.recall(config, access, "When does the boat depart?");
      if (result.complete && result.memories.some((entry) => entry.id === saved.memory.id)) {
        const seconds = ((performance.now() - started) / 1_000).toFixed(1);
        return { value: true, detail: `saved, found by meaning and deleted again in ${seconds} s` };
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    throw problem("The test memory was saved, but a search by meaning did not find it in 15 seconds.");
  } finally {
    await memory.forget(access, saved.memory.id);
  }
}

function problem(message: string): MemoryError {
  return new MemoryError("config", message);
}
