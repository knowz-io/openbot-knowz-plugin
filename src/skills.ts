import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { MemoryError } from "./errors.ts";

/** The skills of this package, with a word that only our version has. */
const SKILLS = { "knowz-memory": "knowz_memory_correct", "knowz-memory-setup": "knowz-openbot" };

const packaged = (name: string) => new URL(`../skills/${name}/`, import.meta.url);
const installed = (name: string) => join(homedir(), ".agents", "skills", name);

/** What an agent needs to know to set this up for a person. */
export function setupGuide(): string {
  return readFileSync(new URL("SKILL.md", packaged("knowz-memory-setup")), "utf8").replace(/^---\n[\s\S]*?\n---\n+/u, "");
}

export function installSkills(): string[] {
  const names = Object.keys(SKILLS);
  const other = names.find((name) => existsSync(installed(name)) && !isOurs(name));
  if (other) throw new MemoryError("invalid", `${installed(other)} is a different skill. Move it, then try again.`);
  for (const name of names) cpSync(packaged(name), installed(name), { recursive: true });
  return names;
}

export function removeSkills(): string[] {
  const names = Object.keys(SKILLS).filter(isOurs);
  for (const name of names) rmSync(installed(name), { recursive: true });
  return names;
}

function isOurs(name: string): boolean {
  const file = join(installed(name), "SKILL.md");
  return existsSync(file) && readFileSync(file, "utf8").includes(SKILLS[name as keyof typeof SKILLS]);
}
