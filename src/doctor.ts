import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { type AdapterConfig, loadConfig } from "./config.ts";
import { readSignIn } from "./credentials.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { adapterDirectory } from "./files.ts";
import { KnowzApi } from "./knowz-api.ts";
import { laterReport } from "./later.ts";
import { MemoryService } from "./memory.ts";
import { type Access, accessOf } from "./scopes.ts";
import { profilesOf } from "./settings.ts";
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

  const memory = new MemoryService((profile) => new KnowzApi({ signIn: () => readSignIn(profile) }));
  const signIns = await Promise.all(
    profilesOf(config).map((profile) =>
      check(`sign-in ${profile}`, async () => {
        const { workspace, email } = await memory.api(profile).account();
        return { value: true, detail: `${(await readSignIn(profile)).apiUrl} accepts it for ${email || workspace}` };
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
  const saved = await memory.save(config, access, `Knowz doctor test ${code}: the harbor ferry leaves at a quarter past nine.`);
  try {
    // The question shares no key word with the memory, so only a search by meaning can find it.
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const result = await memory.recall(config, access, "When does the boat depart?", { vaults: [access.agent.main] });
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
