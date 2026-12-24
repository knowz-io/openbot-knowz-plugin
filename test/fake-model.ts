import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** Words that this stand-in takes for the same. A real model learned such things. */
const SAME: Record<string, string> = { boat: "ferry", ship: "ferry", depart: "leave", leaves: "leave", departs: "leave", physician: "doctor", canine: "dog" };
const SMALL = new Set("the a an at is in on of and to when does do what where which".split(" "));

/**
 * A small stand-in for a model server with the address of OpenAI for embeddings. It counts words, and knows a few that
 * mean the same. It proves the way of the vectors, and not that a real model understands a memory.
 */
export class FakeModel {
  readonly texts: string[] = [];
  readonly models = new Set<string>();
  size = 256;
  /** "hang" never answers. A function gives the status and the body of every answer. */
  act: "answer" | "hang" | ((input: string[]) => { status: number; body?: unknown; headers?: Record<string, string> }) = "answer";
  /** Texts that it refuses, and with them the whole request. */
  refuses: (text: string) => boolean = () => false;
  /** Called before each answer. */
  before: () => void | Promise<void> = () => undefined;
  readonly #server: Server;

  constructor() {
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", async () => {
        const send = (status: number, body: unknown, headers = {}) => response.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
        if (request.method !== "POST" || request.url !== "/v1/embeddings") return send(404, { error: "no such address" });
        const { model, input } = JSON.parse(Buffer.concat(chunks).toString()) as { model: string; input: string[] };
        this.models.add(model);
        this.texts.push(...input);
        await this.before();
        if (this.act === "hang") return undefined;
        if (typeof this.act === "function") {
          const { status, body, headers } = this.act(input);
          return send(status, body, headers);
        }
        if (input.some(this.refuses)) return send(400, { error: "input is too large" });
        return send(200, { object: "list", data: input.map((text, index) => ({ object: "embedding", index, embedding: this.#vector(text) })) });
      });
    });
  }

  async start(port = 0): Promise<string> {
    await new Promise<void>((resolve) => this.#server.listen(port, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/v1`;
  }

  async stop(): Promise<void> {
    if (!this.#server.listening) return;
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  #vector(text: string): number[] {
    const vector = Array.from({ length: this.size }, () => 0.001);
    for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      if (SMALL.has(word)) continue;
      let place = 7;
      for (const letter of SAME[word] ?? word) place = (place * 31 + letter.codePointAt(0)!) % 1_000_003;
      vector[place % this.size]! += 1;
    }
    return vector;
  }
}
