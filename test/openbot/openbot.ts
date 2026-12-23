import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Drives a real OpenBot 0.94.0 in a container, over the debug port of its window. */

const IMAGE = "ghcr.io/openbot-hub/openbot:0.94.0";
const SECCOMP = "https://raw.githubusercontent.com/openbot-hub/openbot/v0.94.0/docker/seccomp.json";
/** OpenBot's own start script, with its window instead of the server mode, and a debug port for this computer. */
const START = `set -e
sed -e '/OPENBOT_SERVER/d' -e 's#^exec /opt/OpenBot/app/openbot #(socat TCP-LISTEN:9223,fork,reuseaddr TCP:127.0.0.1:9222 \\&)\\n&--remote-debugging-port=9222 #' \
  /opt/OpenBot/app/resources/hosting/openbot-container > /tmp/start
grep -q remote-debugging-port /tmp/start
exec bash /tmp/start`;

export interface Agent {
  id: string;
  name: string;
}

export class OpenBot {
  readonly #container = `knowz-openbot-test-${process.pid}`;
  #socket!: WebSocket;
  #sent = 0;
  readonly #waiting = new Map<number, (answer: any) => void>();

  async start(): Promise<void> {
    const directory = mkdtempSync(join(tmpdir(), "openbot-seccomp-"));
    try {
      const profile = join(directory, "seccomp.json");
      writeFileSync(profile, await (await fetch(SECCOMP)).text());
      const options = ["--detach", "--rm", "--init", "--name", this.#container, "--shm-size", "1g"];
      const network = ["--publish", "127.0.0.1::9223", "--add-host", "host.docker.internal:host-gateway"];
      docker("run", ...options, ...network, "--security-opt", `seccomp=${profile}`, "--entrypoint", "bash", IMAGE, "-c", START);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    const base = `127.0.0.1:${docker("port", this.#container, "9223/tcp").split(":").at(-1)}`;
    const page = await until("the OpenBot window", 60_000, async () => {
      const list = (await (await fetch(`http://${base}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
      return list.find((entry) => entry.type === "page" && entry.url.startsWith("openbot-app://app/index.html"));
    });
    this.#socket = new WebSocket(page.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/u, `ws://${base}`));
    this.#socket.onmessage = (event) => {
      const answer = JSON.parse(String(event.data));
      this.#waiting.get(answer.id)?.(answer);
      this.#waiting.delete(answer.id);
    };
    await new Promise((resolve, reject) => {
      this.#socket.onopen = resolve;
      this.#socket.onerror = reject;
    });
    await until("the OpenBot programming interface", 30_000, () => this.#run("typeof openbot === 'object'"));
  }

  stop(): void {
    this.#socket?.close();
    try {
      docker("rm", "--force", this.#container);
    } catch {
      // It did not start.
    }
  }

  /** Calls what the OpenBot window itself calls, for example `agent.startTask`. */
  call(method: string, ...args: unknown[]): Promise<any> {
    return this.#run(`openbot.${method}(...${JSON.stringify(args)})`);
  }

  async useModel(url: string, model: string, apiKey: string): Promise<string> {
    await this.call("saveSetup", { preferredProvider: "opencode", preferredModel: null });
    await this.call("customProviders.save", {
      id: "test-model",
      name: "Test model",
      baseUrl: url,
      apiKey,
      headers: [],
      harness: "opencode",
      models: [{ id: model, name: model, contextWindow: 131_072, maxOutput: 8_192 }],
    });
    void this.call("providerRuntimes.download", "opencode").catch(() => undefined);
    await until("the agent program", 120_000, async () => {
      const { phase, message } = (await this.call("providerRuntimes.getStatus")).providers.opencode;
      if (phase === "download-error") throw new Error(message);
      return phase === "ready";
    });
    return `test-model/${model}`;
  }

  createAgent(name: string, model: string): Promise<Agent> {
    const agent = { name, description: "Test agent", avatarSeed: name.toLowerCase(), avatarHue: null };
    return this.call("agent.createAgent", { ...agent, initialMessage: "Say hello in one word.", provider: "opencode", model }, "local");
  }

  /** What Memory > Hindsight > Local server > Connect does. Returns the error that the form shows. */
  async connectMemory(agent: Agent, url: string, key: string): Promise<string | null> {
    const id = `memory-hindsight-${agent.id}`;
    const config = httpServer(id, `Hindsight ${agent.name}`, `${url}#account-memory-${agent.id}`, key);
    const { error } = await this.call("agent.testMcpServer", { config }, "local");
    if (error) return error;
    await this.call("agent.saveMcpServer", { config }, "local");
    await this.call("agent.updateAgentMemorySource", { agentId: agent.id, memory: "hindsight", mcpServerId: id }, "local");
    return null;
  }

  /** What Marketplace > Add custom does, limited to one agent before it is turned on. */
  async addTools(agent: Agent, url: string, key: string): Promise<void> {
    const name = `knowz-memory-tools-${agent.name.toLowerCase()}`;
    const config = { ...httpServer("", name, url, key), enabled: false };
    const saved = await this.call("agent.saveMcpServer", { config }, "local");
    const { id } = (saved.servers ?? saved).find((server: { name: string }) => server.name === name);
    const { revision } = await this.call("agent.getMcpAccess", "local");
    const access = { agents: [agent.id], everyone: "use", roles: {} };
    await this.call("agent.setMcpAccess", { revision, mcpServerId: id, access }, "local");
    await this.call("agent.setMcpServerEnabled", { mcpServerId: id, enabled: true }, "local");
  }

  /** Sends one message in a new chat and returns the final answer. */
  async ask(agent: Agent, text: string): Promise<string> {
    const task = await this.call("agent.startTask", { agentId: agent.id, text }, "local");
    const answer = await until(`an answer to "${text}"`, 90_000, async () => {
      const now = await this.call("agent.readTask", { agentId: agent.id, taskId: task.id }, "local");
      const final = now.messages.filter((message: { itemType: string }) => message.itemType === "final_answer");
      return now.activeTurnId === null && final.length > 0 ? final : null;
    });
    return answer.map((message: { text: string }) => message.text).join("\n");
  }

  /** The number of rows in each memory table of OpenBot. The database is opened read-only. */
  memoryRows(): string {
    const script = `import sqlite3
db = sqlite3.connect("file:/data/.config/OpenBot/openbot.db?mode=ro", uri=True)
print([db.execute("select count(*) from " + t).fetchone()[0] for t in ("projection_agent_memories", "projection_channel_memories")])`;
    return docker("exec", this.#container, "python3", "-I", "-c", script);
  }

  async #run(expression: string): Promise<any> {
    const id = (this.#sent += 1);
    const answer = await new Promise<any>((resolve) => {
      this.#waiting.set(id, resolve);
      const params = { expression, awaitPromise: true, returnByValue: true };
      this.#socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params }));
    });
    const failure = answer.error ?? answer.result.exceptionDetails;
    if (failure) throw new Error(failure.exception?.description ?? failure.text ?? failure.message);
    return answer.result.result.value;
  }
}

function httpServer(id: string, name: string, url: string, key: string) {
  const unused = { command: "", args: [], env: [], envPassthrough: [], workingDirectory: "" };
  return { id, name, transport: "http", enabled: true, ...unused, url, headers: [{ key: "Authorization", value: `Bearer ${key}` }] };
}

function docker(...args: string[]): string {
  return execFileSync("docker", args, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function until<T>(what: string, limitMs: number, attempt: () => Promise<T | null | undefined | false>): Promise<T> {
  const end = Date.now() + limitMs;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const value = await attempt();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Waited ${limitMs / 1000} s for ${what}.${last instanceof Error ? ` Last error: ${last.message}` : ""}`);
}
