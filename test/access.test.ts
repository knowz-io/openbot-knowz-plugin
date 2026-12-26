import assert from "node:assert/strict";
import { test } from "node:test";
import * as rules from "../settings/access.js";
import { USUAL } from "../src/config.ts";

/**
 * One account. "Customers" has a line that includes the vaults below it: Acme (with Rollout below) has no line,
 * Birch has its own.
 */
function draftOf() {
  const vault = (id: string, name: string, parentId: string | null = null, more = {}) => ({ id, name, parentId, description: `About ${name}`, canRead: true, canWrite: true, notes: 0, ...more });
  const line = (name: string, vaultId: string, more = {}) => ({ name, profile: "work", vaultId, children: false, protected: false, processing: { ...rules.USUAL }, save: "", search: "", ...more });
  return {
    accounts: [
      { profile: "work", label: "Work", vaults: [vault("T", "Team"), vault("C", "Customers"), vault("A", "Acme", "C"), vault("R", "Rollout", "A"), vault("B", "Birch", "C"), vault("F", "Finance", null, { canWrite: false }), vault("V10", "Vault 10"), vault("V9", "Vault 9")] },
      { profile: "home", label: "Home", vaults: [vault("H", "Acme")] },
    ],
    vaults: [line("team", "t"), line("customers", "C", { children: true }), line("birch", "B")],
    agents: [
      { id: "1", name: "Support", main: "team", also: [{ vault: "customers", write: true }], later: [] },
      { id: "2", name: "Research", main: "customers", also: [], later: [{ profile: "work", write: false }] },
    ],
    newAgents: { main: null, also: [], later: [] },
  } as any;
}
const levels = (draft: any, id: string) => rules.everyone(draft).map((access: any) => rules.levelOf(draft, access, id).level);

test("a vault follows the nearest line above it, and its own line decides alone", () => {
  const draft = draftOf();
  assert.deepEqual(levels(draft, "C"), ["write", "main", "none"]);
  assert.deepEqual(levels(draft, "R"), ["write", "write", "none"]);
  assert.equal(rules.levelOf(draft, draft.agents[0], "R").from.name, "customers");
  assert.deepEqual(levels(draft, "B"), ["none", "none", "none"]);
  draft.vaults.push({ name: "acme", profile: "work", vaultId: "A", children: false, protected: false, processing: { ...rules.USUAL }, save: "", search: "" });
  assert.deepEqual(levels(draft, "R"), ["none", "none", "none"]);
});

test("a change of one agent leaves the others as they were", () => {
  const draft = draftOf();
  rules.setLevel(draft, [draft.agents[0]], "A", "read");
  assert.deepEqual(levels(draft, "A"), ["read", "write", "none"]);
  assert.deepEqual(levels(draft, "R"), ["read", "write", "none"]);
  assert.deepEqual(draft.vaults.at(-1), { name: "acme", profile: "work", vaultId: "A", children: true, protected: false, processing: rules.USUAL, save: "About Acme", search: "" });
  // The other account has a vault with the same name.
  rules.setLevel(draft, draft.agents, "H", "read");
  assert.equal(draft.vaults.at(-1).name, "acme-2");
});

test("a new main vault keeps the old one open, and an agent never loses its main vault", () => {
  const draft = draftOf();
  const [support, research] = draft.agents;
  rules.setLevel(draft, [support], "V9", "main");
  assert.equal(support.main, "vault-9");
  assert.deepEqual(support.also, [{ vault: "team", write: true }, { vault: "customers", write: true }]);
  rules.setLevel(draft, [support, research], "C", "none");
  assert.deepEqual(levels(draft, "C"), ["none", "main", "none"]);
  // New agents can go back to a new vault for each.
  rules.setLevel(draft, [draft.newAgents], "T", "main");
  assert.equal(draft.newAgents.main, "team");
  rules.setLevel(draft, [draft.newAgents], "T", "none");
  assert.equal(draft.newAgents.main, null);
});

test("nobody can choose to write to a protected vault, to one below it, or to one that the sign-in cannot change", () => {
  const draft = draftOf();
  const [support, research] = draft.agents;
  assert.deepEqual(rules.choicesFor(draft, support, "F"), ["none", "read"]);
  rules.setLevel(draft, [research], "T", "main");
  rules.protect(draft, rules.lineOf(draft, "C"), true);
  assert.deepEqual(levels(draft, "R"), ["read", "read", "none"]);
  assert.deepEqual(rules.choicesFor(draft, support, "R"), ["none", "read"]);
  rules.setLevel(draft, [support], "A", "none");
  assert.equal(rules.lineOf(draft, "A").protected, true);
  rules.setLevel(draft, [support], "A", "write");
  assert.equal(rules.levelOf(draft, support, "A").level, "none");
});

test("the access of one agent goes to others, and later vaults have their own level", () => {
  const draft = draftOf();
  const [support, research] = draft.agents;
  rules.copyAccess(support, draft.agents);
  assert.deepEqual({ ...research, id: 0, name: "" }, { ...support, id: 0, name: "" });
  rules.setLevel(draft, [research], "C", "read");
  assert.equal(rules.levelOf(draft, support, "C").level, "write");
  rules.setLater(draft.agents, "home", "write");
  assert.deepEqual([rules.laterLevel(support, "home"), rules.laterLevel(research, "work")], ["write", "none"]);
  // New agents have no main vault here, so a copy from them leaves the main vault of an agent.
  rules.copyAccess(draft.newAgents, [support]);
  assert.deepEqual([support.main, support.also], ["team", []]);
});

test("lines without a use go away, except where they close a vault", () => {
  const draft = draftOf();
  rules.setLevel(draft, [draft.agents[0]], "V10", "read");
  rules.setLevel(draft, [draft.agents[0]], "V10", "none");
  draft.vaults.push({ name: "rule", profile: "work", vaultId: "V9", children: false, protected: false, processing: { ...rules.USUAL }, save: "My own words", search: "" });
  rules.setStep(rules.addLine(draft, "A"), "summary", true);
  rules.tidy(draft);
  assert.deepEqual(draft.vaults.map((line: any) => line.name), ["team", "customers", "birch", "rule", "acme"]);
});

test("the changes in words name every vault that somebody gains or loses", () => {
  const saved = draftOf();
  const draft = draftOf();
  rules.setLevel(draft, [draft.agents[0]], "C", "none");
  rules.setLater([draft.newAgents], "home", "read");
  rules.rename(draft, "birch", "birch-and-sons");
  assert.deepEqual(rules.changesOf(saved, draft), [
    "Support: Customers, now no access (was read and write)",
    "Support: Acme, now no access (was read and write)",
    "Support: Rollout, now no access (was read and write)",
    "New agents: vaults made later in Home, now read (was no access)",
    'Birch: agents call it "birch-and-sons"',
  ]);
  assert.deepEqual(rules.changesOf(saved, draftOf()), []);
});

test("what Knowz makes from new memories is in the changes, and by MCP the summary and the graph go together", () => {
  assert.deepEqual({ ...rules.USUAL }, { ...USUAL });
  const saved = draftOf();
  const draft = draftOf();
  const line = rules.lineOf(draft, "T");
  rules.setStep(line, "summary", true);
  assert.deepEqual(line.processing, { ...rules.USUAL, summary: true });
  assert.deepEqual(rules.lineOf(draft, "C").processing, rules.USUAL);
  assert.deepEqual(rules.changesOf(saved, draft), ["Team: new memories get a summary"]);
  rules.setStep(line, "index", false);
  rules.setStep(line, "graph", true);
  assert.deepEqual(rules.changesOf(saved, draft), ["Team: new memories get no chunks and no search index", "Team: new memories get entities and go into the graph", "Team: new memories get a summary"]);
  // The length counts only with a summary, and anything that is no number of characters changes nothing.
  for (const wrong of ["", " ", "-1", "8001", "1.5", "long"]) rules.setSummaryFrom(line, wrong);
  assert.equal(line.processing.summaryFrom, 2000);
  rules.setSummaryFrom(line, "500");
  assert.equal(rules.changesOf(saved, draft).at(-1), "Team: a summary for memories from 500 characters (was from 2000 characters)");
  rules.setSummaryFrom(line, "0");
  assert.equal(rules.changesOf(saved, draft).at(-1), "Team: a summary for memories of any length (was from 2000 characters)");
  rules.setStep(line, "summary", false);
  assert.equal(rules.changesOf(saved, draft).length, 2);
  const together = rules.lineOf(draft, "B");
  rules.setStep(together, "graph", true, true);
  assert.deepEqual(together.processing, { ...rules.USUAL, summary: true, graph: true });
  rules.setStep(together, "summary", false, true);
  assert.deepEqual(together.processing, rules.USUAL);
});

test("rows go from the top down, in the order of their names", () => {
  const { accounts } = draftOf();
  const rows = (account: any) => rules.rowsOf(account).map(({ vault, depth }: any) => `${"-".repeat(depth)}${vault.name}`);
  assert.deepEqual(rows(accounts[0]), ["Customers", "-Acme", "--Rollout", "-Birch", "Finance", "Team", "Vault 9", "Vault 10"]);
  const loop = { vaults: [{ id: "1", name: "One", parentId: "2", canRead: true }, { id: "2", name: "Two", parentId: "1", canRead: true }] };
  assert.deepEqual(rows(loop), ["One", "-Two"]);
});
