/** Why a memory operation failed. Every failure reaches the agent as an error, never as an empty result. */
export type FailureKind =
  | "config"
  | "invalid"
  | "signin"
  | "forbidden"
  | "not-found"
  | "limit"
  | "busy"
  | "network"
  | "timeout"
  /** Knowz accepted a save, and then nobody could read it back. */
  | "unconfirmed"
  /** The place of this vault cannot do it at all, so another attempt does not help. */
  | "unsupported"
  | "server";

export class MemoryError extends Error {
  readonly kind: FailureKind;
  constructor(kind: FailureKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MemoryError";
    this.kind = kind;
  }
}

export function toMemoryError(error: unknown): MemoryError {
  if (error instanceof MemoryError) return error;
  return new MemoryError("server", "The Knowz memory adapter had an internal error.", { cause: error });
}

/** The end of a message about something that did not happen. */
export const UNCHANGED = "Nothing was changed.";

/** Waits for a promise that depends on a person, and gives up with `late` after a while. */
export async function patiently<T>(promise: Promise<T>, patienceMs: number, late: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(late()), patienceMs)));
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
