import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ICON_NAME, installIcon, removeIcon } from "../src/app-icon.ts";

test("the icon is a small app that opens the settings, and nothing else is replaced or removed", { skip: process.platform !== "darwin" }, (t) => {
  assert.throws(installIcon, /KNOWZ_OPENBOT_APPLICATIONS/u, "a test cannot reach the real folder");
  const folder = mkdtempSync(join(tmpdir(), "knowz-openbot-icon-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  Object.assign(process.env, { KNOWZ_OPENBOT_APPLICATIONS: folder, KNOWZ_CONFIG_DIR: "/tmp/it's <here> & there" });
  assert.equal(removeIcon(), false);

  const path = installIcon();
  assert.equal(path, join(folder, `${ICON_NAME}.app`));
  assert.equal(installIcon(), path, "an update writes it again");
  const info = JSON.parse(spawnSync("plutil", ["-convert", "json", "-o", "-", join(path, "Contents/Info.plist")]).stdout.toString());
  assert.equal(info.CFBundleDisplayName, "Knowz Memory - OpenBot");
  assert.equal(readFileSync(join(path, "Contents/Resources", `${info.CFBundleIconFile}.icns`)).subarray(0, 4).toString(), "icns");

  const program = join(path, "Contents/MacOS", info.CFBundleExecutable);
  assert.equal(statSync(program).mode & 0o111, 0o111);
  // Only what it would start: the real one opens a page or a window.
  const dry = readFileSync(program, "utf8").replace(/^said="\$\((.*) 2>&1\)".*$/mu, (_line, command: string) => `printf '%s\\n' "$KNOWZ_CONFIG_DIR" ${command}\nexit 0`);
  const [directory, node, cli, command] = spawnSync("/bin/sh", ["-c", dry], { env: {} }).stdout.toString().split("\n");
  assert.equal(directory, process.env.KNOWZ_CONFIG_DIR);
  assert.ok(existsSync(node!), node);
  assert.match(cli!, /\/cli\.js$/u);
  assert.equal(command, "settings");

  assert.equal(removeIcon(), true);
  assert.equal(existsSync(path), false);
  mkdirSync(join(path, "Contents"), { recursive: true });
  writeFileSync(join(path, "Contents/Info.plist"), "<string>com.example.other</string>");
  assert.throws(installIcon, /is a different program/u);
  assert.equal(removeIcon(), false);
  assert.ok(existsSync(path));
});
