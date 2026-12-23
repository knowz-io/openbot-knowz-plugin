import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

/** Writes a sign-in the way the Knowz CLI does when the computer has no keychain. */
export function writeSignIn(directory: string, profile: string, apiUrl: string, key: string): void {
  mkdirSync(directory, { recursive: true });
  const installSalt = randomBytes(32);
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const wrapping = scryptSync(Buffer.concat([installSalt, Buffer.from(hostname())]), salt, 32, {
    N: 1 << 15,
    r: 8,
    p: 1,
    maxmem: 96 * 1024 * 1024,
  });
  const cipher = createCipheriv("aes-256-gcm", wrapping, nonce);
  const ct = Buffer.concat([cipher.update(JSON.stringify({ [profile]: key }), "utf8"), cipher.final()]);
  const base64 = (value: Buffer) => value.toString("base64");
  writeFileSync(join(directory, ".install-salt"), base64(installSalt));
  writeFileSync(join(directory, "credential-backend"), "encrypted-file");
  writeFileSync(
    join(directory, "credentials.enc"),
    JSON.stringify({ v: 1, mode: "machine-bound", salt: base64(salt), nonce: base64(nonce), ct: base64(ct), tag: base64(cipher.getAuthTag()) }),
  );
  writeFileSync(join(directory, "config.json"), JSON.stringify({ activeProfile: profile, profiles: { [profile]: { apiUrl } } }));
}

export async function freePort(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return String(port);
}
