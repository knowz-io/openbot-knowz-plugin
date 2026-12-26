import { type Processing, stepsFor } from "./config.ts";
import { MemoryError, toMemoryError } from "./errors.ts";
import { pause } from "./helpers.ts";
import { settled } from "./memory.ts";
import type { MemoryStore } from "./store.ts";

export interface ProcessResult {
  /** Knowz took these. It works on them after the answer, one after the other. */
  done: number;
  failed: { id: string; reason: string }[];
}

/** After one of these, the next note would fail too. */
const STOPS = new Set(["signin", "forbidden", "limit", "network", "timeout", "unsupported"]);
const LIMIT_WAITS = 8;

/**
 * Asks Knowz to process notes that are there already. One note takes two requests, so the rest between two
 * leaves half of the Knowz limit for the agents. A summary that depends on the length takes one more request.
 */
export async function processNotes(
  store: MemoryStore,
  ids: string[],
  processing: Processing,
  progress: (done: number) => void,
  { restMs = 800, limitWaitMs = 15_000 } = {},
): Promise<ProcessResult> {
  const result: ProcessResult = { done: 0, failed: [] };
  let waits = 0;
  const needsText = processing.summary && processing.summaryFrom > 0;
  for (const id of ids) {
    for (;;) {
      try {
        const item = needsText ? await store.getItem(id) : null;
        if (needsText && !item) throw new MemoryError("not-found", "Knowz has no such vault or memory.");
        const steps = stepsFor(processing, item?.content ?? "");
        await settled(() => store.process(id, steps));
        result.done += 1;
        progress(result.done);
        break;
      } catch (error) {
        const failure = toMemoryError(error);
        if (failure.kind === "limit" && waits < LIMIT_WAITS) {
          waits += 1;
          await pause(limitWaitMs);
          continue;
        }
        if (STOPS.has(failure.kind)) {
          throw result.done === 0 ? failure : new MemoryError(failure.kind, `Knowz works on ${result.done} of ${ids.length} memories. Then it stopped: ${failure.message} You can run this again.`, { cause: error });
        }
        result.failed.push({ id, reason: failure.message });
        break;
      }
    }
    await pause(restMs);
  }
  return result;
}
