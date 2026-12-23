import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Where the Knowz command line keeps its sign-ins. */
export function knowzCliDirectory(): string {
  return process.env.KNOWZ_CONFIG_DIR ?? join(homedir(), ".knowz");
}

export function adapterDirectory(): string {
  return process.env.KNOWZ_OPENBOT_DIR ?? join(knowzCliDirectory(), "openbot-memory");
}

/** Sign-ins that `knowz-openbot account add` made. They are apart, so the active profile of the user stays the same. */
export function ownAccountsDirectory(): string {
  return join(adapterDirectory(), "accounts");
}

/** Replaces a file in one step. The file is readable only by its owner. */
export function writePrivateFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
    chmodSync(temporary, 0o600);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
