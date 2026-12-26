/**
 * The rules of the settings page, without any HTML, so they can be tested alone.
 * A draft has the shape of the answer of /settings/api/state. Its `vaults` are the lines: the Knowz vaults
 * that have a name and rules here. All other vaults of the accounts have no line.
 *
 * An access is an agent of the draft, or `draft.newAgents`: { main, also: [{ vault, write }], later: [{ profile, write }] }.
 */

/** @typedef {"none" | "read" | "write" | "main"} Level */

/** What Knowz makes from a new memory when nobody chose anything. */
export const USUAL = { index: true, summary: false, summaryFrom: 2000, graph: false };

const same = (left, right) => left?.toLowerCase() === right?.toLowerCase();

export const everyone = (draft) => [...draft.agents, draft.newAgents];
export const accountOf = (draft, profile) => draft.accounts.find((account) => account.profile === profile);
export const lineOf = (draft, vaultId) => draft.vaults.find((line) => same(line.vaultId, vaultId));

/** Every cell of the page asks for vaults, so each list has an index. */
const indexes = new WeakMap();
function indexOf(vaults) {
  if (indexes.get(vaults)?.size !== vaults.length) indexes.set(vaults, new Map(vaults.map((vault) => [vault.id.toLowerCase(), vault])));
  return indexes.get(vaults);
}

/** The Knowz vault and its account. Undefined when no sign-in here shows it. */
export function find(draft, vaultId) {
  for (const { profile, vaults } of draft.accounts) {
    const vault = indexOf(vaults).get(vaultId.toLowerCase());
    if (vault) return { profile, vault };
  }
  return undefined;
}

/** Lines whose vault no sign-in shows now, because the sign-in is broken or the vault is gone. */
export const lostLines = (draft) => draft.vaults.filter((line) => !find(draft, line.vaultId));

/** The vaults above this one, the nearest first. */
export function above(draft, vaultId) {
  const path = [];
  for (let at = find(draft, vaultId)?.vault; at?.parentId && path.length < 20; ) {
    at = find(draft, at.parentId)?.vault;
    if (at) path.push(at);
  }
  return path;
}

/** The line above that decides about a vault without a line: the nearest one, if it includes the vaults below it. */
export function deciderOf(draft, vaultId) {
  const line = above(draft, vaultId).map((vault) => lineOf(draft, vault.id)).find(Boolean);
  return line?.children ? line : undefined;
}

/** A vault with a line is protected when that line says so. Any other vault is, when one above it is. */
export function isProtected(draft, vaultId) {
  const line = lineOf(draft, vaultId);
  return line ? line.protected : above(draft, vaultId).some((vault) => lineOf(draft, vault.id)?.protected);
}

/** @returns {Level} */
export function levelIn(access, name) {
  if (access.main === name) return "main";
  const entry = access.also.find(({ vault }) => vault === name);
  return entry ? (entry.write ? "write" : "read") : "none";
}

/**
 * What an access may do in a vault. `from` is the line above when the vault only follows it.
 * @returns {{ level: Level, from?: any }}
 */
export function levelOf(draft, access, vaultId) {
  const line = lineOf(draft, vaultId);
  if (line) return { level: levelIn(access, line.name) };
  const from = deciderOf(draft, vaultId);
  if (!from) return { level: "none" };
  const level = levelIn(access, from.name);
  // The main vault is where saves go. In the vaults below it, the agent can change what is there.
  return { level: level === "main" ? "write" : level, from };
}

/** The levels that somebody can choose. A protected vault, or one that the sign-in cannot change, is read only. */
export function choicesFor(draft, access, vaultId) {
  const closed = isProtected(draft, vaultId) || find(draft, vaultId)?.vault.canWrite === false;
  if (closed) return ["none", "read"];
  // An agent always has a main vault. A new agent can also get a new one.
  const fixed = levelOf(draft, access, vaultId).level === "main" && access !== draft.newAgents;
  return fixed ? ["main"] : ["none", "read", "write", "main"];
}

export function nameFor(draft, text) {
  const base = text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "") || "vault";
  let name = base;
  for (let count = 2; draft.vaults.some((line) => line.name === name); count += 1) name = `${base}-${count}`;
  return name;
}

/** Gives a vault its own line. For every agent it stays as it was, because what the vault followed is written down. */
export function addLine(draft, vaultId) {
  const known = lineOf(draft, vaultId);
  if (known) return known;
  const { profile, vault } = find(draft, vaultId);
  const before = everyone(draft).map((access) => levelOf(draft, access, vaultId));
  const line = {
    name: nameFor(draft, vault.name),
    profile,
    vaultId: vault.id,
    children: Boolean(deciderOf(draft, vaultId)),
    protected: isProtected(draft, vaultId),
    processing: { ...USUAL },
    save: vault.description.replace(/\s+/g, " ").trim().slice(0, 300),
    search: "",
  };
  draft.vaults.push(line);
  everyone(draft).forEach((access, index) => {
    if (before[index].level !== "none") access.also.push({ vault: line.name, write: before[index].level === "write" && vault.canWrite });
  });
  return line;
}

/** @param {Level} level */
export function setLevel(draft, accesses, vaultId, level) {
  const { name } = addLine(draft, vaultId);
  for (const access of accesses) {
    if (!choicesFor(draft, access, vaultId).includes(level)) continue;
    if (level === "main") {
      if (access.main === name) continue;
      // The old main vault stays open to the agent.
      const old = access.main;
      access.main = name;
      access.also = access.also.filter((entry) => entry.vault !== name);
      if (old) access.also.unshift({ vault: old, write: true });
      continue;
    }
    if (access.main === name) access.main = null;
    const at = access.also.findIndex((entry) => entry.vault === name);
    if (level === "none") access.also = access.also.filter((entry) => entry.vault !== name);
    else if (at >= 0) access.also[at].write = level === "write";
    else access.also.push({ vault: name, write: level === "write" });
  }
}

/** @returns {Level} */
export function laterLevel(access, profile) {
  const entry = access.later.find((candidate) => candidate.profile === profile);
  return entry ? (entry.write ? "write" : "read") : "none";
}

export function setLater(accesses, profile, level) {
  for (const access of accesses) {
    access.later = access.later.filter((entry) => entry.profile !== profile);
    if (level !== "none") access.later.push({ profile, write: level === "write" });
  }
}

export function copyAccess(from, accesses) {
  for (const access of accesses) {
    if (access === from) continue;
    const { main, also, later } = structuredClone({ main: from.main, also: from.also, later: from.later });
    Object.assign(access, { main: main ?? access.main, also: also.filter((entry) => entry.vault !== (main ?? access.main)), later });
  }
}

export function isMain(draft, name) {
  return everyone(draft).some((access) => access.main === name);
}

export function protect(draft, line, on) {
  line.protected = on;
  if (on) for (const { also } of everyone(draft)) for (const entry of also) if (entry.vault === line.name) entry.write = false;
}

/** Switches one step of what Knowz makes from new memories. By MCP, `together` is true: the summary and the graph have one switch. */
export function setStep(line, step, on, together = false) {
  line.processing = { ...line.processing, ...(together && step !== "index" ? { summary: on, graph: on } : { [step]: on }) };
}

/** The length from which on a memory gets a summary. Anything that is no number of characters leaves it as it is. */
export function setSummaryFrom(line, value) {
  const wanted = Number(value);
  if (value.trim() !== "" && Number.isInteger(wanted) && wanted >= 0 && wanted <= 8000) line.processing = { ...line.processing, summaryFrom: wanted };
}

export function removeLine(draft, name) {
  draft.vaults = draft.vaults.filter((line) => line.name !== name);
  for (const access of everyone(draft)) access.also = access.also.filter((entry) => entry.vault !== name);
}

export function rename(draft, from, to) {
  const next = (name) => (name === from ? to : name);
  for (const line of draft.vaults) line.name = next(line.name);
  for (const access of everyone(draft)) {
    access.main = access.main && next(access.main);
    for (const entry of access.also) entry.vault = next(entry.vault);
  }
}

/** Removes the lines that say nothing. One below an open vault says "no access", so it stays. */
export function tidy(draft) {
  const idle = draft.vaults.filter((line) => {
    const used = everyone(draft).some((access) => levelIn(access, line.name) !== "none");
    const { vault } = find(draft, line.vaultId) ?? {};
    const usual = Object.entries(USUAL).every(([step, on]) => line.processing[step] === on);
    const plain = !line.protected && usual && !line.search && (line.save === "" || line.save === vault?.description.replace(/\s+/g, " ").trim().slice(0, 300));
    return !used && plain && vault && !deciderOf({ ...draft, vaults: draft.vaults.filter((other) => other !== line) }, line.vaultId);
  });
  for (const line of idle) removeLine(draft, line.name);
}

/** The vaults of an account as rows, each one after the vault above it. */
export function rowsOf(account) {
  const ids = new Set(account.vaults.map((vault) => vault.id.toLowerCase()));
  const top = (vault) => !vault.parentId || !ids.has(vault.parentId.toLowerCase());
  const byName = (left, right) => left.name.localeCompare(right.name, undefined, { numeric: true });
  const rows = [];
  const add = (vault, depth) => {
    if (rows.some((row) => row.vault === vault)) return;
    const below = account.vaults.filter((entry) => same(entry.parentId, vault.id)).sort(byName);
    rows.push({ vault, depth, below: below.length });
    for (const entry of below) add(entry, depth + 1);
  };
  for (const vault of account.vaults.filter(top).sort(byName)) add(vault, 0);
  // Two vaults that are above each other would have no top.
  for (const vault of account.vaults) add(vault, 0);
  return rows.filter((row) => row.vault.canRead);
}

/** What the page sends to save. */
export function routingOf({ revision, profile, vaults, agents, newAgents }) {
  return { revision, profile, vaults, newAgents, agents: agents.map(({ id, main, also, later }) => ({ id, main, also, later })) };
}

const WORDS = { none: "no access", read: "read", write: "read and write", main: "main vault" };

const STEPS = {
  index: ["get chunks and a search index", "get no chunks and no search index"],
  graph: ["get entities and go into the graph", "get no entities and do not go into the graph"],
  summary: ["get a summary", "get no summary"],
};
const lengthOf = ({ summaryFrom }) => (summaryFrom > 0 ? `from ${summaryFrom} characters` : "of any length");

/** The changes in words, so nobody saves something by mistake. */
export function changesOf(saved, draft) {
  const lines = [];
  const titleOf = (vaultId) => find(draft, vaultId)?.vault.name ?? lineOf(draft, vaultId)?.name ?? lineOf(saved, vaultId)?.name;
  const vaultIds = new Set([...draft.accounts.flatMap((account) => account.vaults.map((vault) => vault.id)), ...draft.vaults.map((line) => line.vaultId), ...saved.vaults.map((line) => line.vaultId)].map((id) => id.toLowerCase()));
  const pairs = [...draft.agents.map((agent) => [agent.name, saved.agents.find((old) => old.id === agent.id), agent]), ["New agents", saved.newAgents, draft.newAgents]];
  for (const [who, before, after] of pairs) {
    for (const id of vaultIds) {
      const [old, now] = [levelOf(saved, before, id).level, levelOf(draft, after, id).level];
      if (old !== now) lines.push(`${who}: ${titleOf(id)}, now ${WORDS[now]} (was ${WORDS[old]})`);
    }
    for (const { profile, label } of draft.accounts) {
      const [old, now] = [laterLevel(before, profile), laterLevel(after, profile)];
      if (old !== now) lines.push(`${who}: vaults made later in ${label}, now ${WORDS[now]} (was ${WORDS[old]})`);
    }
  }
  for (const line of draft.vaults) {
    const old = lineOf(saved, line.vaultId) ?? { name: line.name, children: false, protected: false, processing: USUAL, save: "", search: "" };
    const title = titleOf(line.vaultId);
    if (old.name !== line.name) lines.push(`${title}: agents call it "${line.name}"`);
    if (old.save !== line.save) lines.push(`${title}: belongs here, "${line.save || "no rule"}"`);
    if (old.search !== line.search) lines.push(`${title}: look here for, "${line.search || "no rule"}"`);
    if (old.protected !== line.protected) lines.push(`${title}: ${line.protected ? "protected" : "not protected any more"}`);
    if (old.children !== line.children) lines.push(`${title}: ${line.children ? "with" : "without"} the vaults below it`);
    for (const [step, [on, off]] of Object.entries(STEPS)) {
      if (old.processing[step] !== line.processing[step]) lines.push(`${title}: new memories ${line.processing[step] ? on : off}`);
    }
    if (line.processing.summary && old.processing.summaryFrom !== line.processing.summaryFrom) lines.push(`${title}: a summary for memories ${lengthOf(line.processing)} (was ${lengthOf(old.processing)})`);
  }
  return lines;
}
