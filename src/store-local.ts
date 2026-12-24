import type { Embeddings } from "./credentials.ts";
import { MemoryError } from "./errors.ts";
import type { BeginOptions, MemoryStore, OpenOptions, SignIn } from "./store.ts";

/** Memories in a file on this computer, without an account. */
export function open(_profile: string, _options: OpenOptions): MemoryStore {
  throw notYet();
}

export async function begin(_options: BeginOptions): Promise<SignIn> {
  throw notYet();
}

/** Asks the model server for one vector, and fails with a message for the person when that does not work. */
export async function checkEmbeddings(_embeddings: Embeddings): Promise<void> {
  throw notYet();
}

/** The file with the memories of an account. */
export function localFile(_profile: string): string {
  throw notYet();
}

const notYet = () => new MemoryError("config", "Memories on this computer are not in this version. Nothing was changed.");
