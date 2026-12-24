import { Agent, request } from "node:http";
import type { Embeddings } from "./credentials.ts";
import { MemoryError } from "./errors.ts";

/**
 * Search by meaning with a model server on this computer, such as LM Studio, Ollama, oMLX or llama.cpp.
 * It turns a text into a vector, and texts that mean nearly the same get vectors that point nearly the same way.
 */

/** Many of these models read at most 512 tokens, and a server can refuse a longer text or cut it without a word. */
const PIECE_CHARS = 1_000;
const TEXTS_AT_ONCE = 32;
const CHECK_MS = 30_000;
/** An agent of our own, because Node.js can send a request of `fetch` through a proxy, also one to this computer. */
const direct = new Agent();

/** Asks the model server for one vector, and fails with a message for the person when that does not work. */
export async function checkEmbeddings(embeddings: Embeddings): Promise<void> {
  await embed(embeddings, ["The harbor ferry leaves at a quarter past nine."], CHECK_MS);
}

/**
 * One vector of length 1 for each text. A failure of the kind "server" is an answer that says no,
 * so the same call can work with other texts. Work in the background does not keep the program open.
 */
export async function embed(embeddings: Embeddings, texts: string[], timeoutMs: number, background = false): Promise<Float32Array[]> {
  const address = checkedAddress(embeddings.url);
  const vectors: Float32Array[] = [];
  for (let start = 0; start < texts.length; start += TEXTS_AT_ONCE) {
    const input = texts.slice(start, start + TEXTS_AT_ONCE);
    const { status, body } = await post(address, { model: embeddings.model, input }, timeoutMs, background);
    if (status !== 200) {
      throw new MemoryError("server", `The model server at ${embeddings.url} answered HTTP ${status} for the model "${embeddings.model}". Is the name right, and is it a model for embeddings? The address often ends with /v1.`);
    }
    const data = (body as { data?: unknown } | null)?.data;
    const list = (Array.isArray(data) ? data : []) as ({ index?: number; embedding?: unknown } | null)[];
    const found = input.map((_, index) => unit(list.find((entry, place) => (entry?.index ?? place) === index)?.embedding));
    if (!found.every((vector) => vector !== null && vector.length === found[0]!.length)) {
      throw new MemoryError("server", `The model server at ${embeddings.url} sent no usable vector for the model "${embeddings.model}". Is it a model for embeddings?`);
    }
    vectors.push(...(found as Float32Array[]));
  }
  return vectors;
}

/** Parts of a note that a model can read in full. Each one has the title, when the note does not begin with it. */
export function piecesOf(title: string, content: string): string[] {
  const begins = content.replace(/\s+/gu, " ").trim().startsWith(title.replace(/…$/u, "").trim());
  // It cuts between two words when it can, and never inside a character.
  const pieces = content.match(new RegExp(`[^]{1,${PIECE_CHARS}}(?=\\s|$)|[^]{1,${PIECE_CHARS}}`, "gu")) ?? [""];
  return pieces.map((piece) => (begins ? piece.trim() : `${title}\n\n${piece.trim()}`));
}

/** How near two vectors of length 1 are: 1 for the same meaning. */
export function nearness(left: Float32Array, right: Float32Array): number {
  let sum = 0;
  for (let at = 0; at < left.length; at += 1) sum += left[at]! * right[at]!;
  return sum;
}

function unit(value: unknown): Float32Array | null {
  if (!Array.isArray(value) || value.length === 0 || !value.every((entry) => Number.isFinite(entry))) return null;
  const length = Math.hypot(...(value as number[]));
  return length > 0 ? Float32Array.from(value as number[], (entry) => entry / length) : null;
}

/** Memories must not leave the computer, so any other address is refused before a word is sent. */
function checkedAddress(value: string): URL {
  const url = URL.parse(value);
  if (url?.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && !url.username && !url.password) {
    return new URL(`${url.origin}${url.pathname.replace(/(?:\/embeddings)?\/*$/u, "")}/embeddings`);
  }
  throw new MemoryError("config", "The model server must be on this computer, with an address such as http://127.0.0.1:1234/v1, because your memories do not leave it.");
}

/** Follows no redirect. */
function post(address: URL, body: object, timeoutMs: number, background: boolean): Promise<{ status: number; body: unknown }> {
  const signal = AbortSignal.timeout(timeoutMs);
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const sent = request(address, { method: "POST", agent: direct, headers: { "Content-Type": "application/json" }, signal }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: parseJson(Buffer.concat(chunks).toString()) }));
    });
    if (background) sent.on("socket", (socket) => socket.unref());
    sent.on("error", reject);
    sent.end(JSON.stringify(body));
  }).catch((error: unknown) => {
    if (signal.aborted) throw new MemoryError("timeout", `The model server at ${address.origin} did not answer in time.`, { cause: error });
    throw new MemoryError("network", `No model server answers at ${address.origin}. Start it, then try again.`, { cause: error });
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
