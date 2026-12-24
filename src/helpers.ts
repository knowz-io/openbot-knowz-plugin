/** Small tools for values that come from outside. */

export function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Knowz does not always write an ID with the same letters. */
export const sameId = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
