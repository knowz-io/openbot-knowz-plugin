import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logPath } from "./config.ts";
import { MemoryError } from "./errors.ts";
import { adapterDirectory, writePrivateFile } from "./files.ts";

/** A macOS LaunchAgent that keeps the adapter running for the user who is signed in. */

const label = () => process.env.KNOWZ_OPENBOT_SERVICE ?? "io.knowz.openbot-memory";
const plistPath = () => join(homedir(), "Library", "LaunchAgents", `${label()}.plist`);
const domain = () => `gui/${process.getuid?.() ?? 0}`;

/** A second one that runs once. Its file is not in the folder of macOS, so it does not start again at the next login. */
const jobLabel = () => `${label()}.connect`;
const jobPath = () => join(adapterDirectory(), "connect.plist");

/** The settings of this program that a program of macOS does not get by itself. */
const VARIABLES = ["KNOWZ_CONFIG_DIR", "KNOWZ_OPENBOT_DIR", "KNOWZ_FORCE_FILE_KEYSTORE", "KNOWZ_OPENBOT_SERVICE", "KNOWZ_OPENBOT_APP", "KNOWZ_OPENBOT_APP_DATA"];

export const ownVariables = (): Array<[string, string]> => VARIABLES.flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : []));

export function servicePlist(name = label(), args = ["serve"], keep = true): string {
  const program = [stableNodePath(), fileURLToPath(new URL("./cli.js", import.meta.url)), ...args];
  const environment = ownVariables().map(([key, value]) => `    <key>${key}</key><string>${xml(value)}</string>`);
  const log = xml(logPath());
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(name)}</string>
  <key>ProgramArguments</key>
  <array>
${program.map((part) => `    <string>${xml(part)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${environment.join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><${keep}/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`;
}

/** The path of this Node.js in PATH, because the real path can have a version in it that an update removes. */
export function stableNodePath(): string {
  const found = (process.env.PATH ?? "").split(delimiter).map((directory) => join(directory, "node"));
  return found.find((path) => isAbsolute(path) && existsSync(path) && realpathSync(path) === process.execPath) ?? process.execPath;
}

export function installService(): void {
  requireMac();
  mkdirSync(adapterDirectory(), { recursive: true, mode: 0o700 });
  writePrivateFile(plistPath(), servicePlist());
  stop(label());
  execFileSync("launchctl", ["bootstrap", domain(), plistPath()], { stdio: "pipe" });
}

/**
 * Runs this program once, apart from the program that asks for it. A child process would not do: OpenBot closes
 * in between, and it treats the processes that its agents leave behind as its own.
 */
export function startJob(args: string[]): void {
  requireMac();
  writePrivateFile(jobPath(), servicePlist(jobLabel(), args, false));
  stop(jobLabel());
  execFileSync("launchctl", ["bootstrap", domain(), jobPath()], { stdio: "pipe" });
}

/** Also ends the job when it is this program. */
export function removeJob(): void {
  if (!existsSync(jobPath())) return;
  rmSync(jobPath());
  stop(jobLabel());
}

/** True when a service was installed. */
export function uninstallService(): boolean {
  if (process.platform !== "darwin") return false;
  const installed = existsSync(plistPath());
  stop(label());
  rmSync(plistPath(), { force: true });
  return installed;
}

function stop(name: string): void {
  try {
    execFileSync("launchctl", ["bootout", `${domain()}/${name}`], { stdio: "pipe" });
  } catch {
    // It was not loaded.
  }
  for (let attempt = 0; attempt < 50 && loaded(name); attempt += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
}

function loaded(name: string): boolean {
  try {
    execFileSync("launchctl", ["print", `${domain()}/${name}`], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

function requireMac(): void {
  if (process.platform === "darwin") return;
  throw new MemoryError("config", "The service command is for macOS. On other systems, keep this running: knowz-openbot serve");
}

export function xml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}
