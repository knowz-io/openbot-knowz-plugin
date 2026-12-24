import { MemoryError } from "./errors.ts";
import type { BeginOptions, MemoryStore, OpenOptions, SignIn } from "./store.ts";

/** Knowz over its MCP server, with a sign-in by OAuth. */
export function open(_profile: string, _options: OpenOptions): MemoryStore {
  throw notYet();
}

export async function begin(_options: BeginOptions): Promise<SignIn> {
  throw notYet();
}

const notYet = () => new MemoryError("config", "The way by MCP is not in this version. Nothing was changed.");
