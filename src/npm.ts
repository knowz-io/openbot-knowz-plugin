import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MemoryError } from "./errors.ts";

/** Installs the command `knowz-openbot` with the npm of the user. */

export const PACKAGE = "@knowzai/openbot-memory";
/** OpenBot waits five minutes for a tool. */
export const COMMAND_MS = 4 * 60_000;
export const SHELL_MS = 10_000;

export interface Ran {
  code: number;
  out: string;
}

/** Runs a program to its end. What it says when it fails is for a person, so both of its outputs belong together. */
export function run(program: string, args: string[], env: NodeJS.ProcessEnv, timeout: number, killSignal: NodeJS.Signals = "SIGTERM"): Promise<Ran> {
  return new Promise((resolve) => {
    const child = execFile(program, args, { env, timeout, killSignal, maxBuffer: 4 * 1024 * 1024 }, (error, out, problem) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      const said = (code === 0 ? out : `${out}\n${problem}`).trim();
      resolve({ code, out: said || (error?.message ?? "") });
    });
    child.stdin?.end();
  });
}

/** Where npm puts the command. */
export async function commandPath(env: NodeJS.ProcessEnv): Promise<string> {
  const { code, out } = await run("npm", ["prefix", "--global"], env, SHELL_MS);
  if (code !== 0) throw new MemoryError("config", `npm does not work on this Mac. ${out}`);
  return join(out, "bin", "knowz-openbot");
}

/** Takes the name of a package with its version, or a file. Returns where the command is. */
export async function installCommand(what: string, env: NodeJS.ProcessEnv): Promise<string> {
  const { code, out } = await run("npm", ["install", "--global", "--no-fund", "--no-audit", what], env, COMMAND_MS);
  if (code !== 0 && out.includes("EACCES")) {
    throw new MemoryError(
      "config",
      `npm could not install the command knowz-openbot, because npm may not write to its folder on this computer (EACCES). The user can give npm another folder with these two lines in the Terminal app, and then try again in a new window:
npm config set prefix ~/.npm-global
echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.zprofile`,
    );
  }
  if (code !== 0) throw new MemoryError("config", `npm could not install the command knowz-openbot. ${out.split("\n").find((line) => line.includes("npm error")) ?? out}`);
  const path = await commandPath(env);
  if (!existsSync(path)) throw new MemoryError("config", `npm installed the command knowz-openbot, but it is not at ${path}. A program that manages Node.js versions can do that. The user can go on in the Terminal app with: knowz-openbot start`);
  return path;
}
