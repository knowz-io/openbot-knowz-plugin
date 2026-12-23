import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { type JSONRPCMessage, isJSONRPCRequest } from "@modelcontextprotocol/sdk/types.js";
import { MemoryError } from "./errors.ts";

/**
 * The management tools as a local command, for a program that starts MCP servers itself.
 * It only passes messages on, so the running adapter stays the one place that checks keys and writes.
 */
export async function runToolsBridge(port: number, key: string | undefined): Promise<void> {
  if (!key) throw new MemoryError("config", "Set KNOWZ_OPENBOT_KEY to the key of one agent.");
  const local = new StdioServerTransport();
  const adapter = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/tools`), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  });
  adapter.onmessage = (message) => void local.send(message);
  local.onmessage = (message: JSONRPCMessage) => {
    adapter.send(message).catch((error: unknown) => {
      if (isJSONRPCRequest(message)) {
        void local.send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: reason(error) } });
      }
    });
  };
  await adapter.start();
  await local.start();
}

function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : "";
  const told = /"message":"([^"]+)"/u.exec(text)?.[1];
  return told ?? "The Knowz memory adapter does not answer. Start it with: knowz-openbot service install";
}
