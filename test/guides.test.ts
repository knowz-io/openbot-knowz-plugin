import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { buildGuides, GUIDES } from "../scripts/guides.ts";
import { CLI } from "./sign-in.ts";

const guides = buildGuides();
const source = (name: string) => readFileSync(new URL(`source/${name}.html`, GUIDES), "utf8");
const texts = `${source("getting-started")}\n${source("manual")}`;
const plain = (html: string) => html.replace(/<[^>]+>/gu, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const usage = execFileSync(process.execPath, [CLI, "--help"], { encoding: "utf8" });

test("the guides in docs/guides are made from their texts and say the version of the plugin", () => {
  const files = readdirSync(GUIDES).filter((name) => name.endsWith(".html"));
  assert.deepEqual(files.sort(), [...guides.keys()].sort());
  for (const [name, html] of guides) assert.ok(readFileSync(new URL(name, GUIDES), "utf8") === html, `${name} is old. Run: npm run guides`);
});

test("every command in the guides exists, and the manual has every command", () => {
  const lines = usage.split("\n").filter((line) => /^ {2}[a-z-]/u.test(line));
  const manual = plain(source("manual"));
  const [reference] = source("manual").split('<h2 id="commands">')[1]!.split('<h2 id="tools">');
  const written = [
    ...[...texts.matchAll(/<(code|pre)>([\s\S]*?)<\/\1>/gu)].flatMap((match) => plain(match[2]!).split("\n")).flatMap((line) => (line.startsWith("knowz-openbot ") ? [line.slice(14)] : [])),
    ...[...reference!.matchAll(/<th><code>((?:[a-z]|--version).*?)<\/code>/gu)].map((match) => plain(match[1]!)),
  ];
  assert.ok(written.length > 60);
  for (const command of written) {
    const [first, second] = command.split(" ");
    const line = lines.find((entry) => new RegExp(`^ {2}(?:\\S+ \\| )?${first}(?: |$)`, "u").test(entry) && (!/^(?:account|vault|agent|service|icon|skill)$/u.test(first!) || new RegExp(`\\b${second}\\b`, "u").test(entry)));
    assert.ok(line, `No command: ${command}`);
    for (const [option] of command.matchAll(/--[a-z-]+/gu)) assert.ok(usage.includes(option), `No option: ${command}`);
  }
  for (const [option] of plain(reference!).matchAll(/--[a-z-]+/gu)) assert.ok(usage.includes(option), `No option: ${option}`);
  for (const [option] of usage.matchAll(/--[a-z-]+/gu)) assert.ok(manual.includes(option), `The manual lacks ${option}`);
  for (const line of lines) assert.ok(plain(reference!).includes(line.trim().split(" ")[0]!), `The manual lacks ${line.trim()}`);
});

test("a guide needs no network, and its links go somewhere", () => {
  const ids = new Map([...guides].map(([name, html]) => [name, [...html.matchAll(/ id="([^"]+)"/gu)].map((match) => match[1]!)]));
  for (const [name, html] of guides) {
    assert.deepEqual(ids.get(name)!.filter((id, place, all) => all.indexOf(id) !== place), [], `${name} has an ID twice`);
    assert.doesNotMatch(html, /<link|@import|url\(|(?:src|srcset)="(?!data:)/u, name);
    assert.doesNotMatch(html, /undefined|\[object|data-shot|data-figure/u, name);
    for (const [, href] of html.matchAll(/ href="([^"]*)"/gu)) {
      if (/^(?:https:|mailto:)/u.test(href!)) continue;
      const [file, id] = href!.split("#");
      const target = ids.get(file || name);
      assert.ok(target && (!id || target.includes(id)), `${name} has a dead link: ${href}`);
    }
  }
});
