import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "@knowzai/openbot-memory";
const NPM = "https://registry.npmjs.org";

/** An npm registry that has the package as it is in this folder, and sends every other request to npm. */
export class Registry {
  readonly #server: Server;
  readonly requests: string[] = [];

  constructor() {
    const directory = mkdtempSync(join(tmpdir(), "knowz-registry-"));
    try {
      const root = fileURLToPath(new URL("..", import.meta.url));
      const packed = JSON.parse(execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", directory], { cwd: root, stdio: "pipe" }).toString());
      const [{ filename, integrity, shasum, version }] = (Array.isArray(packed) ? packed : Object.values(packed)) as [{ filename: string; integrity: string; shasum: string; version: string }];
      const file = readFileSync(join(directory, filename));
      const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
      this.#server = createServer((request, response) => {
        const path = decodeURIComponent(request.url ?? "/");
        this.requests.push(path);
        if (path === `/${NAME}`) {
          const dist = { tarball: `${this.url(request.headers.host)}/own.tgz`, integrity, shasum };
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ name: NAME, "dist-tags": { latest: version }, versions: { [version]: { ...manifest, dist } } }));
        } else if (path === "/own.tgz") response.end(file);
        else response.writeHead(302, { Location: `${NPM}${request.url}` }).end();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  /** `host` is the name that the client used, because a container has another one for this computer. */
  url(host = `127.0.0.1:${(this.#server.address() as AddressInfo).port}`): string {
    return `http://${host}`;
  }

  async start(host = "127.0.0.1"): Promise<string> {
    await new Promise<void>((resolve) => this.#server.listen(0, host, resolve));
    return this.url();
  }

  stop(): void {
    this.#server.close();
    this.#server.closeAllConnections();
  }
}
