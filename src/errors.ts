/** Why a memory operation failed. Every failure reaches the agent as an error, never as an empty result. */
export type FailureKind =
  | "config"
  | "invalid"
  | "signin"
  | "forbidden"
  | "not-found"
  | "limit"
  | "network"
  | "timeout"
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
