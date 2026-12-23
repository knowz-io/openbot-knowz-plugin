import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { adapterDirectory } from "./config.ts";
import { MemoryError } from "./errors.ts";
import { writePrivateFile } from "./files.ts";

/** A macOS LaunchAgent that keeps the adapter running for the user who is signed in. */

const label = () => process.env.KNOWZ_OPENBOT_SERVICE ?? "io.knowz.openbot-memory";
const plistPath = () => join(homedir(), "Library", "LaunchAgents", `${label()}.plist`);
const target = () => `gui/${process.getuid?.() ?? 0}/${label()}`;

export function servicePlist(): string {
  const program = [stableNodePath(), fileURLToPath(new URL("./cli.js", import.meta.url)), "serve"];
  const environment = Object.entries({
    KNOWZ_CONFIG_DIR: process.env.KNOWZ_CONFIG_DIR,
    KNOWZ_OPENBOT_DIR: process.env.KNOWZ_OPENBOT_DIR,
    KNOWZ_FORCE_FILE_KEYSTORE: process.env.KNOWZ_FORCE_FILE_KEYSTORE,
  }).flatMap(([key, value]) => (value ? [`    <key>${key}</key><string>${xml(value)}</string>`] : []));
  const log = xml(join(adapterDirectory(), "adapter.log"));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label())}</string>
  <key>ProgramArguments</key>
  <array>
${program.map((part) => `    <string>${xml(part)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${environment.join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`;
}

/** The path of this Node.js in PATH, because the real path can have a version in it that an update removes. */
function stableNodePath(): string {
  const found = (process.env.PATH ?? "").split(delimiter).map((directory) => join(directory, "node"));
  return found.find((path) => isAbsolute(path) && existsSync(path) && realpathSync(path) === process.execPath) ?? process.execPath;
}

export function installService(): void {
  requireMac();
  mkdirSync(adapterDirectory(), { recursive: true, mode: 0o700 });
  writePrivateFile(plistPath(), servicePlist());
  stop();
  execFileSync("launchctl", ["bootstrap", `gui/${process.getuid?.() ?? 0}`, plistPath()], { stdio: "pipe" });
}

/** True when a service was installed. */
export function uninstallService(): boolean {
  if (process.platform !== "darwin") return false;
  const installed = existsSync(plistPath());
  stop();
  rmSync(plistPath(), { force: true });
  return installed;
}

function stop(): void {
  try {
    execFileSync("launchctl", ["bootout", target()], { stdio: "pipe" });
  } catch {
    // It was not loaded.
  }
  for (let attempt = 0; attempt < 50 && loaded(); attempt += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
}

function loaded(): boolean {
  try {
    execFileSync("launchctl", ["print", target()], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

function requireMac(): void {
  if (process.platform === "darwin") return;
  throw new MemoryError("config", "The service command is for macOS. On other systems, keep this running: knowz-openbot serve");
}

function xml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}
