import { freeVaultName, loadConfig, readSeen, saveConfig, USUAL, writeSeen } from "./config.ts";
import { toMemoryError } from "./errors.ts";
import type { MemoryService } from "./memory.ts";

/**
 * Gives agents the vaults that somebody makes in Knowz later, when the user chose that for the account.
 * It covers the vaults at the top. A vault below another one follows the vault above it. An account that does not
 * answer is only a line for the log, because the others go on, and the next look finds what came in between.
 */
export async function addNewVaults(memory: MemoryService, log: (line: string) => void = () => undefined): Promise<string[]> {
  const chosen = () => [...loadConfig().agents, loadConfig().newAgents].flatMap((access) => access.later.map((entry) => entry.profile));
  const lists = await Promise.all(
    [...new Set(chosen())].map(async (profile) => {
      try {
        return { profile, vaults: await memory.api(profile).listVaults() };
      } catch (error) {
        log(`new vaults failed:${toMemoryError(error).kind}`);
        return { profile, vaults: null };
      }
    }),
  );

  // From here on nothing waits, so a change of the user cannot come in between.
  const config = loadConfig();
  const before = readSeen();
  const seen: Record<string, string[]> = {};
  const added: string[] = [];
  for (const { profile, vaults } of lists) {
    const known = before[profile];
    if (!vaults) {
      if (known) seen[profile] = known;
      continue;
    }
    seen[profile] = vaults.map((vault) => vault.id);
    // The first look only notes what is there. The user gave access to what comes after it.
    if (!known) continue;
    for (const vault of vaults) {
      const listed = config.vaults.some((entry) => entry.vaultId.toLowerCase() === vault.id.toLowerCase());
      if (listed || known.includes(vault.id) || vault.parentId !== null || !vault.canRead) continue;
      const name = freeVaultName(config, vault.name);
      // Somebody else can have written the description, so it does not become a rule for the agents by itself.
      config.vaults.push({ name, profile, vaultId: vault.id, children: true, protected: false, processing: { ...USUAL }, save: "", search: "" });
      for (const { also, later } of [...config.agents, config.newAgents]) {
        const access = later.find((entry) => entry.profile === profile);
        if (access) also.push({ vault: name, write: access.write && vault.canWrite });
      }
      added.push(name);
    }
  }
  if (added.length > 0) {
    saveConfig(config);
    log(`new vaults: ${added.join(", ")}`);
  }
  if (JSON.stringify(seen) !== JSON.stringify(before)) writeSeen(seen);
  return added;
}
