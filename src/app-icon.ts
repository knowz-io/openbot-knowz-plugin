import { accessSync, constants, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryError } from "./errors.ts";
import { ownVariables, stableNodePath, xml } from "./service.ts";
import { VERSION } from "./tools.ts";

/** An icon in the Applications folder that opens the settings page. OpenBot has no place where a plugin can show one. */
export const ICON_NAME = "Knowz Memory - OpenBot";
const ID = "io.knowz.openbot-memory.settings";

/** The folder of the user, when this user cannot write to the one for everybody. */
function folder(): string {
  const own = process.env.KNOWZ_OPENBOT_APPLICATIONS;
  if (own) return own;
  if (process.env.NODE_TEST_CONTEXT) throw new MemoryError("config", "A test has to name its own folder in KNOWZ_OPENBOT_APPLICATIONS.");
  try {
    accessSync("/Applications", constants.W_OK);
    return "/Applications";
  } catch {
    return join(homedir(), "Applications");
  }
}

const iconPath = () => join(folder(), `${ICON_NAME}.app`);

/** Returns where the icon is. */
export function installIcon(): string {
  if (process.platform !== "darwin") throw new MemoryError("config", "The icon is for macOS. On other systems, run: knowz-openbot settings");
  const path = iconPath();
  if (existsSync(path) && !isOurs(path)) throw new MemoryError("invalid", `${path} is a different program. Move it, then try again.`);
  const contents = join(path, "Contents");
  try {
    for (const name of ["MacOS", "Resources"]) mkdirSync(join(contents, name), { recursive: true });
    cpSync(new URL("../settings/icon.icns", import.meta.url), join(contents, "Resources", "icon.icns"));
    writeFileSync(join(contents, "Info.plist"), infoPlist());
    writeFileSync(join(contents, "MacOS", "settings"), launcher(), { mode: 0o755 });
  } catch (error) {
    throw new MemoryError("config", `macOS does not let this user change ${path}.`, { cause: error });
  }
  return path;
}

/** True when there was one. */
export function removeIcon(): boolean {
  if (process.platform !== "darwin" || !isOurs(iconPath())) return false;
  try {
    rmSync(iconPath(), { recursive: true });
  } catch (error) {
    throw new MemoryError("config", `macOS does not let this user delete ${iconPath()}. Move it to the Trash yourself.`, { cause: error });
  }
  return true;
}

function isOurs(path: string): boolean {
  const file = join(path, "Contents", "Info.plist");
  return existsSync(file) && readFileSync(file, "utf8").includes(`<string>${ID}</string>`);
}

/** Without a terminal, nobody would see why no page opens. */
function launcher(): string {
  const command = [stableNodePath(), fileURLToPath(new URL("./cli.js", import.meta.url)), "settings"].map(quoted).join(" ");
  const variables = ownVariables().map(([name, value]) => `export ${name}=${quoted(value)}\n`).join("");
  return `#!/bin/sh
${variables}said="$(${command} 2>&1)" && exit 0
exec /usr/bin/osascript -e 'on run {said}' -e 'display dialog said with title "Knowz Memory" buttons {"OK"} default button 1 with icon caution' -e 'end run' "$said"
`;
}

/** Without the architectures, macOS can ask for Rosetta, because the program is a script. */
function infoPlist(): string {
  const entries = {
    CFBundleIdentifier: ID,
    CFBundleName: ICON_NAME,
    CFBundleDisplayName: ICON_NAME,
    CFBundleExecutable: "settings",
    CFBundleIconFile: "icon",
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: VERSION,
    CFBundleVersion: VERSION,
  };
  const lines = Object.entries(entries).map(([key, value]) => `  <key>${key}</key><string>${xml(value)}</string>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${lines.join("\n")}
  <key>LSUIElement</key><true/>
  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
</dict>
</plist>
`;
}

const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
