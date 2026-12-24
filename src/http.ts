import { MemoryError } from "./errors.ts";
import { pause } from "./helpers.ts";

/** How this program talks to a Knowz server, the same for its API and for its MCP server. */

export const DEFAULT_TIMEOUT_MS = 20_000;
/** An agent waits for the answer, so a longer wait is reported as a limit. */
const MAX_BUSY_WAIT_MS = 3_000;
const MAX_BUSY_WAITS = 3;

export interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  /** NaN when Knowz did not say how long to wait. */
  retryAfterMs: number;
}

export const retryAfterMs = (response: Response): number => Number(response.headers.get("Retry-After") ?? Number.NaN) * 1_000;

/**
 * Reads the whole answer too. So a connection that ends in the middle of it is a failure here, and nobody waits
 * for the rest. It follows no redirect, so a key goes to one host only.
 */
export async function fetchWhole(url: string | URL, init: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(url, { ...init, redirect: "manual", signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
    return new Response((await response.text()) || null, { status: response.status, headers: response.headers });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") throw new MemoryError("timeout", "Knowz did not answer in time.", { cause: error });
    throw new MemoryError("network", "Knowz cannot be reached.", { cause: error });
  }
}

export interface Patience {
  /** For a call that would make a second object when it runs twice. */
  once?: boolean;
  /** Gets another key after Knowz refused this one. False when there is no other. */
  renew: () => Promise<boolean>;
}

/** Makes one more attempt after a lost connection, a timeout or a gateway error, renews the sign-in once, and waits when Knowz is busy. */
export async function patientSend(attempt: () => Promise<Reply>, { once = false, renew }: Patience): Promise<Reply> {
  let reply = await attempt().catch((error: unknown) => {
    const passing = error instanceof MemoryError && (error.kind === "network" || error.kind === "timeout");
    if (!passing || once) throw error;
    return null;
  });
  if (reply === null || (!once && [502, 503, 504].includes(reply.status))) {
    await pause(300);
    reply = await attempt();
  }
  // Knowz did nothing with a request that it refused, so a repeat is safe from here on, also for a save.
  if (reply.status === 401 && (await renew())) reply = await attempt();
  for (let wait = 0; wait < MAX_BUSY_WAITS && reply.status === 429 && reply.retryAfterMs <= MAX_BUSY_WAIT_MS; wait += 1) {
    await pause(reply.retryAfterMs);
    reply = await attempt();
  }
  return reply;
}

/** Knowz runs two searches at a time for one account. One at a time leaves room for other programs. */
export class OneAtATime {
  #last: Promise<unknown> = Promise.resolve();

  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.#last.then(job);
    this.#last = next.catch(() => undefined);
    return next;
  }
}
