import * as rules from "./access.js";

const $ = (id) => document.getElementById(id);
const LEVELS = { none: "No access", read: "Read", write: "Read and write", main: "Main vault: read, write, and new memories go here" };
const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
const HINT = "Decisions, contacts and deadlines of the customer Acme";
const narrow = matchMedia("(max-width: 48rem)");

let session = sessionStorage.getItem("session") ?? "";
let saved = null;
let draft = null;
/** What the page shows, and what nobody saves. */
const view = { query: "", onlyUsed: false, chosen: new Set(), agent: 0, skipped: new Set(), taken: new Set(), vaults: new Map() };

/** Makes an element. Text always goes in as text, so nothing from a vault can become part of the page. */
function make(tag, properties = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(properties)) {
    if (key === "depth") element.style.setProperty("--depth", value);
    else if (key === "data") Object.assign(element.dataset, value);
    else if (key.startsWith("aria-") || key === "colspan" || key === "scope") element.setAttribute(key, value);
    else element[key] = value;
  }
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

const button = (text, onclick, more = {}) => make("button", { type: "button", textContent: text, onclick, ...more });
const quiet = (...children) => make("p", { className: "quiet" }, ...children);
const command = (text) => make("code", {}, `knowz-openbot ${text}`);
const count = (number, one, many = `${one}s`) => `${number.toLocaleString("en")} ${number === 1 ? one : many}`;
const list = (names) => new Intl.ListFormat("en").format(names);

function lock() {
  const image = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  image.setAttribute("viewBox", "0 0 16 16");
  image.setAttribute("class", "lock");
  image.setAttribute("role", "img");
  image.setAttribute("aria-label", "Protected");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M4.500 7V5a3.500 3.500 0 0 1 7 0v2h.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h.5Zm1.700 0h3.600V5a1.800 1.800 0 0 0-3.600 0v2Z");
  image.append(path);
  return image;
}

function ago(time) {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : count(Math.round(hours / 24), "day") + " ago";
}

const isChanged = () => JSON.stringify(rules.routingOf(draft)) !== JSON.stringify(rules.routingOf(saved));

async function call(method, path, body) {
  const headers = { Authorization: `Bearer ${session}`, ...(body ? { "Content-Type": "application/json" } : {}) };
  const response = await fetch(`/settings/api/${path}`, { method, headers, body: body && JSON.stringify(body) }).catch(() => null);
  if (!response) throw new Error("The memory program does not answer. Run: knowz-openbot service install");
  const answer = await response.json().catch(() => ({}));
  if (response.status === 401) closed();
  if (!response.ok) throw new Error(answer.error?.message ?? answer.error ?? "The memory program could not do this.");
  return answer;
}

function closed() {
  sessionStorage.removeItem("session");
  session = "";
  $("bar").hidden = true;
  $("health").textContent = "";
  $("main").replaceChildren(
    make("h1", {}, "Open the settings again"),
    make("p", { className: "lead" }, "A settings link works once, and an open page ends when the memory program restarts. Run ", command("settings"), " in a terminal, or ask one of your agents to open the memory settings."),
  );
}

// ---------------------------------------------------------------- The chart

const statusOf = (agent) => draft.status.find((entry) => entry.id === agent.id);
const nameOfAgent = (access) => access.name ?? "New agents";
/** A phone has room for one agent. */
const columns = () => (narrow.matches ? [rules.everyone(draft)[view.agent] ?? draft.newAgents] : rules.everyone(draft));
const keyOf = (access) => access.id ?? "new";
/** A change in the column of a chosen agent counts for all chosen ones. */
const together = (access) => (!narrow.matches && view.chosen.has(keyOf(access)) ? rules.everyone(draft).filter((other) => view.chosen.has(keyOf(other))) : [access]);

function agentHead(access) {
  const key = keyOf(access);
  const use = access.id && statusOf(access)?.use;
  const note = !access.id
    ? make("small", {}, "agents made later")
    : use?.problem
      ? make("small", { className: "problem", title: use.problem }, "did not work")
      : make("small", { title: use ? `${count(use.saves, "change")} and ${count(use.searches, "search", "searches")} since the memory program started` : "Not used since the memory program started" }, use ? ago(use.last) : "not used yet");
  const box = make("input", { type: "checkbox", checked: view.chosen.has(key), "aria-label": `Choose ${nameOfAgent(access)}, to change several agents at once` });
  box.dataset.key = `choose ${key}`;
  box.onchange = () => { view.chosen[box.checked ? "add" : "delete"](key); render(); };
  const names = ["agent", view.chosen.has(key) && !narrow.matches ? "on" : "", access.id ? "" : "coming"].filter(Boolean).join(" ");
  return make("th", { className: names, scope: "col" }, make("label", {}, make("b", {}, nameOfAgent(access)), note, narrow.matches ? null : box));
}

function mark(level, more = "") {
  return make("span", { className: `cell ${more}`, data: { level } }, make("span", { className: "dot" }));
}

/** One mark. The native menu is on top of it, so it works with a keyboard and a screen reader. */
function cell(access, { key, level, choices, follows, changed, label, choose }) {
  const menu = make("select", { "aria-label": label, title: `${label}: ${follows ? `${LEVELS[level]}, like ${follows}` : LEVELS[level]}` });
  if (follows) menu.append(make("option", { value: "", textContent: `Like ${follows}: ${LEVELS[level].toLowerCase()}`, selected: true }));
  for (const choice of new Set([...choices, ...(follows ? [] : [level])])) {
    menu.append(make("option", { value: choice, textContent: LEVELS[choice], selected: !follows && choice === level }));
  }
  menu.dataset.key = key;
  menu.onchange = () => { if (menu.value) choose(menu.value); render(); };
  const shown = mark(level, [follows ? "follows" : "", changed ? "changed" : ""].join(" "));
  shown.append(menu);
  const names = [access.id ? "" : "coming", view.chosen.has(keyOf(access)) && !narrow.matches ? "on" : ""].filter(Boolean).join(" ");
  return make("td", { className: names }, shown);
}

const savedAccess = (access) => (access.id ? saved.agents.find((agent) => agent.id === access.id) : saved.newAgents);

function vaultRow({ vault, depth }) {
  const line = rules.lineOf(draft, vault.id);
  const from = line ? undefined : rules.deciderOf(draft, vault.id);
  const above = from && rules.find(draft, from.vaultId)?.vault.name;
  const levels = rules.everyone(draft).map((access) => rules.levelOf(draft, access, vault.id).level);
  const head = make("th", { scope: "row" },
    make("div", { className: "vault", depth },
      line?.protected ? lock() : null,
      button(vault.name, () => openVault(vault.id), { className: "plain", title: line ? `Agents call it "${line.name}"` : "Rules and protection", data: { key: `vault ${vault.id}` } }),
      vault.notes === null ? null : make("span", { className: "notes", title: count(vault.notes, "note") }, vault.notes.toLocaleString("en"))));
  return make("tr", { className: levels.every((level) => level === "none") ? "idle" : "" }, head,
    ...columns().map((access) => {
      const { level } = rules.levelOf(draft, access, vault.id);
      const before = rules.levelOf(saved, savedAccess(access), vault.id).level;
      return cell(access, {
        key: `${vault.id} ${keyOf(access)}`, level, follows: above, changed: before !== level,
        choices: rules.choicesFor(draft, access, vault.id),
        label: `${nameOfAgent(access)} in ${vault.name}`,
        choose: (wanted) => rules.setLevel(draft, together(access), vault.id, wanted),
      });
    }));
}

/** Stands in for a vault that Knowz does not show now. */
const lostVault = (line) => ({ id: line.vaultId, name: line.name, description: "", parentId: null, canRead: true, canWrite: true, notes: null });

function lostRows() {
  const lines = rules.lostLines(draft);
  if (lines.length === 0) return null;
  return make("tbody", {},
    make("tr", { className: "group" },
      make("th", { scope: "colgroup" }, "Not reachable now", make("span", { className: "quiet" }, "The sign-in does not work, or the vault is gone. Agents get an error for these.")),
      ...columns().map((access) => make("td", { className: access.id ? "" : "coming" }))),
    ...lines.map((line) => vaultRow({ vault: lostVault(line), depth: 0 })));
}

function laterRow({ profile, label }) {
  return make("tr", { className: "later" },
    make("th", { scope: "row", title: "A vault that somebody makes later at the top of this account. A vault below another one follows the vault above it." }, make("div", { className: "vault", depth: 0 }, "Vaults made later")),
    ...columns().map((access) => {
      const level = rules.laterLevel(access, profile);
      return cell(access, {
        key: `later ${profile} ${keyOf(access)}`, level, changed: rules.laterLevel(savedAccess(access), profile) !== level,
        choices: ["none", "read", "write"],
        label: `${nameOfAgent(access)} in vaults made later in ${label}`,
        choose: (wanted) => rules.setLater(together(access), profile, wanted),
      });
    }));
}

/** What agents cannot do in the vaults of an account, by the way in which it is connected. */
const LACKS = { meaning: "Search is by words only", forget: "Agents cannot forget a memory here", origins: "Old memories of OpenBot cannot go here", processing: "No entities, no graph and no summary", steps: "Graph and summary only together", names: "" };

function accountRows(account) {
  const words = view.query.toLowerCase().split(/\s+/).filter(Boolean);
  const used = (id) => rules.lineOf(draft, id) || rules.everyone(draft).some((access) => rules.levelOf(draft, access, id).level !== "none");
  const fits = ({ vault }) => words.every((word) => `${vault.name} ${rules.lineOf(draft, vault.id)?.name ?? ""}`.toLowerCase().includes(word)) && (!view.onlyUsed || used(vault.id));
  const all = rules.rowsOf(account);
  // The vaults above a hit stay, so its place is clear.
  const shown = new Set(all.filter(fits).flatMap(({ vault }) => [vault.id, ...rules.above(draft, vault.id).map((entry) => entry.id)]));
  const rows = all.filter(({ vault }) => shown.has(vault.id));
  if (rows.length === 0 && words.length > 0) return null;
  return make("tbody", {},
    make("tr", { className: "group" },
      make("th", { scope: "colgroup" }, account.label, make("span", { className: "quiet" }, account.problem ?? [count(all.length, "vault"), ...account.lacks.map((ability) => LACKS[ability]).filter(Boolean)].join(". "))),
      ...columns().map((access) => make("td", { className: access.id ? "" : "coming" }))),
    ...rows.map(vaultRow),
    words.length === 0 ? laterRow(account) : null);
}

function chosenBar() {
  const chosen = rules.everyone(draft).filter((access) => view.chosen.has(keyOf(access)));
  if (chosen.length === 0 || narrow.matches) return null;
  const source = make("select", { className: "box", "aria-label": "Copy the access of an agent to the chosen ones" },
    make("option", { value: "", textContent: "Copy access from" }), ...draft.agents.map((agent, index) => make("option", { value: index, textContent: agent.name })));
  source.onchange = () => { rules.copyAccess(draft.agents[source.value], chosen); render(); };
  return make("div", { className: "row chosen" },
    make("span", {}, chosen.length === 1 ? `${nameOfAgent(chosen[0])} is chosen. Choose more agents to change them together.` : `${chosen.length} chosen. A change for one of them changes all.`),
    source,
    button("Clear", () => { view.chosen.clear(); render(); }));
}

function tools() {
  const search = make("input", { type: "search", placeholder: "Find a vault", value: view.query, "aria-label": "Find a vault", data: { key: "search" } });
  search.oninput = () => { view.query = search.value; render(); };
  const used = make("input", { type: "checkbox", checked: view.onlyUsed, data: { key: "used" } });
  used.onchange = () => { view.onlyUsed = used.checked; render(); };
  const everybody = rules.everyone(draft);
  const agent = make("select", { className: "box", "aria-label": "Agent", data: { key: "agent" } }, ...everybody.map((access, index) => make("option", { value: index, textContent: nameOfAgent(access), selected: index === view.agent })));
  agent.onchange = () => { view.agent = Number(agent.value); render(); };
  const all = button("Choose all agents", () => { for (const access of draft.agents) view.chosen.add(keyOf(access)); render(); });
  return make("div", { className: "row tools" }, narrow.matches ? agent : null, search, make("label", { className: "row" }, used, "Only vaults in use"),
    chosenBar() ?? (narrow.matches ? null : all),
    button("New vault", openNewVault, { className: "push" }));
}

function chart() {
  const legend = make("ul", { className: "legend" }, ...[["none", "No access"], ["read", "Read"], ["write", "Read and write. The agent can also change and delete what is there"], ["main", "Main vault. New memories go here"]]
    .map(([level, text]) => make("li", { data: { level } }, make("span", { className: "dot" }), text)));
  const table = make("table", {},
    make("thead", {}, make("tr", {}, make("th", { scope: "col" }, make("div", { className: "vault", depth: 0 }, make("span", { className: "quiet" }, "Vault"), make("span", { className: "notes" }, "notes"))), ...columns().map(agentHead))),
    ...draft.accounts.map(accountRows), lostRows());
  return make("section", { className: "access", "aria-label": "Access" }, legend, tools(), make("div", { className: "chart", id: "chart" }, table));
}

// ---------------------------------------------------------------- Dialogs

function openDialog(title, body, submit, onsubmit) {
  const dialog = $("dialog");
  const problem = make("p", { className: "problem", role: "alert" });
  const act = make("button", { type: "submit", className: "main", textContent: submit });
  const form = make("form", { method: "dialog" }, make("h2", { id: "dialog-title" }, title), ...body, problem,
    make("div", { className: "foot" }, onsubmit ? button("Cancel", () => dialog.close()) : null, act));
  form.onsubmit = async (event) => {
    if (!onsubmit) return;
    event.preventDefault();
    act.disabled = true;
    try {
      await onsubmit();
      dialog.close();
      render();
    } catch (error) {
      problem.textContent = error.message;
      act.disabled = false;
    }
  };
  dialog.onclose = render;
  dialog.replaceChildren(form);
  if (!dialog.open) dialog.showModal();
}

function openVault(vaultId) {
  const { vault, profile } = rules.find(draft, vaultId) ?? { vault: lostVault(rules.lineOf(draft, vaultId)), profile: rules.lineOf(draft, vaultId).profile };
  const again = () => openVault(vaultId);
  const line = rules.lineOf(draft, vaultId);
  const account = rules.accountOf(draft, profile);
  const path = [...rules.above(draft, vaultId).reverse(), vault].map((entry) => entry.name).join(" / ");
  const where = quiet(`${path}, in ${account?.label ?? `the sign-in "${profile}", which does not work now`}.${account ? ` ${count(vault.notes, "note")}.` : ""}`);
  const everybody = make("fieldset", {}, make("legend", {}, "For all agents at once"),
    make("div", { className: "row" }, ...["none", "read", "write"].filter((level) => level !== "write" || (vault.canWrite && !rules.isProtected(draft, vaultId))).map((level) => {
      const set = button(LEVELS[level], () => { rules.setLevel(draft, draft.agents, vaultId, level); again(); });
      set.dataset.level = level;
      set.prepend(make("span", { className: "dot" }));
      return set;
    })),
    draft.agents.some((agent) => line && agent.main === line.name) ? quiet("Agents that have it as the main vault keep it.") : null);
  if (!line) {
    const from = rules.deciderOf(draft, vaultId);
    return openDialog(vault.name, [where,
      make("p", {}, from ? `Agents use it like "${rules.find(draft, from.vaultId)?.vault.name}", the vault above it.` : "No agent uses this vault."),
      everybody,
      make("div", {}, button("Write rules for it", () => { rules.addLine(draft, vaultId); again(); }, { className: "plain" }))], "Done");
  }
  const area = (key, title, hint) => {
    const text = make("textarea", { value: line[key], maxLength: 300, placeholder: hint });
    const room = make("span", { className: "quiet" });
    const show = () => { room.textContent = text.value.length > 240 ? `${300 - text.value.length} characters left` : ""; };
    text.oninput = () => { line[key] = text.value.replace(/\s+/g, " "); show(); };
    text.onchange = () => { line[key] = line[key].trim(); };
    show();
    return make("label", {}, title, text, room);
  };
  const name = make("input", { type: "text", value: line.name, spellcheck: false, maxLength: 48 });
  name.onchange = () => {
    const wanted = name.value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
    const taken = draft.vaults.some((other) => other !== line && other.name === wanted);
    if (NAME.test(wanted) && !taken) rules.rename(draft, line.name, wanted);
    nameNote.textContent = taken ? `Another vault has the name "${wanted}", so this one stays "${line.name}".` : "";
    name.value = line.name;
  };
  const nameNote = make("span", { className: "problem", role: "alert" });
  const check = (key, on, text, note, disabled = false, checked = line[key]) => {
    const box = make("input", { type: "checkbox", checked, disabled, data: { key } });
    box.onchange = () => { on(box.checked); again(); $("dialog").querySelector(`[data-key="${key}"]`)?.focus(); };
    return make("label", { className: "check" }, box, make("span", {}, text, make("span", { className: "quiet" }, ` ${note}`)));
  };
  const together = account?.lacks.includes("steps") ?? false;
  const step = (key, text, note, disabled) => check(key, (on) => rules.setStep(line, key, on, together), text, note, disabled, line.processing[key]);
  const from = make("input", { type: "number", min: 0, max: 8000, step: 100, value: line.processing.summaryFrom });
  from.onchange = () => { rules.setSummaryFrom(line, from.value); from.value = line.processing.summaryFrom; };
  const length = make("label", { className: "length" }, "Only for memories with at least", from, "characters.", make("span", { className: "quiet" }, "For a shorter text, the summary is often the longer one. 0 is for all."));
  const made = account?.lacks.includes("processing") ? null : make("fieldset", { className: "steps" }, make("legend", {}, "What Knowz makes from new memories"),
    step("index", "Chunks and search index.", "Agents find a memory by its meaning. Without this, they find it only by its words.", together),
    step("graph", "Entity extraction and graph.", `Knowz finds the people, places and events in each memory, and links what belongs together.${together ? "" : " A search follows them from one memory to the next."}`),
    step("summary", "Summary.", "A shorter text about a long memory, and tags."),
    line.processing.summary && !together ? length : null,
    quiet(`Entities, the graph and summaries use the AI of your Knowz plan, and a plan without AI leaves them out.${together ? " By MCP they have one switch for memories of any length, and the search index is always on." : ""}`),
    together ? null : quiet("Memories that are there already stay as they are. To do the same with them, save, then run ", command(`vault process ${line.name}`), "."));
  const needed = rules.isMain(draft, line.name);
  const below = (account?.vaults ?? []).filter((entry) => entry.parentId?.toLowerCase() === vault.id.toLowerCase()).length;
  openDialog(vault.name, [where,
    area("save", "What belongs here", HINT),
    area("search", "When to look here", "If this is empty, agents use the line above"),
    make("label", {}, "Name that agents use", name, nameNote),
    check("protected", (on) => rules.protect(draft, line, on), "Protected.", needed ? "It is the main vault of an agent, so it stays open." : "Agents can read it, and none can change it. That also counts for the vaults below it that have no rules of their own.", needed),
    check("children", (on) => { line.children = on; }, "Include the vaults below it.", `Agents get the same access there, also to ones made later. ${below ? `Now there ${below === 1 ? "is" : "are"} ${below}` : "There are none now"}.`),
    made,
    everybody,
    needed ? null : make("div", {}, button("Remove its rules and all access", () => { rules.removeLine(draft, line.name); $("dialog").close(); }, { className: "plain" })),
  ], "Done");
}

function openNewVault() {
  const account = make("select", { className: "box" }, ...draft.accounts.map(({ profile, label }) => make("option", { value: profile, textContent: label, selected: profile === draft.profile })));
  const title = make("input", { type: "text", maxLength: 120, placeholder: "Acme" });
  const rule = make("textarea", { maxLength: 300, placeholder: HINT });
  openDialog("New vault", [quiet("This makes the vault in Knowz at once. Then choose which agents can use it."),
    make("label", {}, "Name", title), make("label", {}, "What belongs here", rule), make("label", {}, "Knowz account", account)], "Make the vault", async () => {
    const wanted = title.value.trim().toLowerCase();
    if (!wanted) throw new Error("Type a name for the vault.");
    if (rules.accountOf(draft, account.value).vaults.some((vault) => vault.name.toLowerCase() === wanted)) throw new Error("This account has a vault with that name. Choose it in the chart, or type another name.");
    const vault = await call("POST", "vaults", { profile: account.value, title: title.value, description: rule.value });
    for (const state of [saved, draft]) rules.accountOf(state, account.value).vaults.push(structuredClone(vault));
    rules.addLine(draft, vault.id);
    view.query = "";
  });
}

/** Asks before OpenBot restarts, because a restart stops agents that work. */
function restart(title, text, submit, path) {
  openDialog(title, [make("p", {}, text), make("p", {}, "OpenBot closes and opens again. Do this when no agent is working, because a restart would stop it.")], submit, async () => {
    take(await call("POST", path, {}));
    void follow();
  });
}

// ---------------------------------------------------------------- Old memories

function take({ work, notes }) {
  for (const state of [saved, draft]) Object.assign(state, { work, notes });
}

let following = false;
async function follow() {
  if (following) return;
  following = true;
  try {
    while (draft.work?.state === "running") {
      await new Promise((resolve) => setTimeout(resolve, 700));
      take(await call("GET", "work"));
      renderOld();
    }
    // New agents have keys now, and copied memories count as notes.
    if (!isChanged()) await load();
  } catch (error) {
    if (session) take({ work: { kind: draft.work.kind, state: "failed", message: error.message, done: 0, total: 0 }, notes: draft.notes });
  } finally {
    following = false;
  }
  if (session) render();
}

const isTaken = (note) => note.state === "new" ? !view.skipped.has(note.id) : note.state === "similar" && view.taken.has(note.id);

function oldNote(note) {
  const box = make("input", { type: "checkbox", checked: isTaken(note), data: { key: `note ${note.id}` } });
  box.onchange = () => {
    const [set, on] = note.state === "new" ? [view.skipped, !box.checked] : [view.taken, box.checked];
    set[on ? "add" : "delete"](note.id);
    renderOld();
  };
  return make("li", {}, make("label", {}, box, make("span", {}, note.text), note.like ? make("span", { className: "like" }, `Knowz has something like it: ${note.like}`) : null));
}

function oldList(notes) {
  const open = notes.filter((note) => note.state !== "there");
  const groups = [...new Set(open.map((note) => note.agent))].map((name) => {
    const agent = saved.agents.find((entry) => entry.name === name);
    const takesOld = (name) => !rules.accountOf(saved, saved.vaults.find((line) => line.name === name)?.profile)?.lacks.includes("origins");
    const vaults = agent ? [agent.main, ...agent.also.filter((entry) => entry.write).map((entry) => entry.vault)].filter(takesOld) : [];
    const target = make("select", { className: "box", "aria-label": `Vault for the memories of ${name}`, data: { key: `target ${name}` } }, ...vaults.map((vault) => make("option", { value: vault, textContent: vault, selected: vault === view.vaults.get(name) })));
    target.onchange = () => view.vaults.set(name, target.value);
    return make("div", { className: "from" }, make("div", { className: "row" }, make("h3", {}, name), "to the vault", target), make("ul", { className: "memories" }, ...open.filter((note) => note.agent === name).map(oldNote)));
  });
  const wanted = open.filter(isTaken);
  const there = notes.length - open.length;
  const copy = button(`Copy ${count(wanted.length, "memory", "memories")} to Knowz`, async () => {
    copy.disabled = true;
    try {
      const vaultOf = (note) => view.vaults.get(note.agent) ?? note.vault;
      take(await call("POST", "old-memories/copy", { notes: wanted.map((note) => ({ id: note.id, vault: vaultOf(note) })) }));
      void follow();
      renderOld();
    } catch (error) {
      take({ work: { kind: "copy", state: "failed", message: error.message, done: 0, total: 0 }, notes });
      renderOld();
    }
  }, { className: "main", disabled: wanted.length === 0, data: { key: "copy" } });
  return [
    make("p", {}, `${count(notes.length, "memory", "memories")} in OpenBot. ${there > 0 ? `${there} ${there === 1 ? "is" : "are"} in Knowz already. ` : ""}${open.length === 0 ? "Nothing is left to copy." : ""}`),
    ...groups,
    open.length > 0 ? make("div", { className: "row from" }, copy, quiet("They also stay in OpenBot.")) : null,
  ];
}

function oldMemories() {
  const { work, notes } = draft;
  const body = [];
  const running = work?.state === "running";
  if (running) {
    const known = work.total > 0;
    body.push(make("p", { role: "status" }, known ? `${work.message} ${work.done} of ${work.total}.` : work.message), make("progress", known ? { max: work.total, value: work.done, "aria-label": work.message } : { "aria-label": work.message }));
  } else {
    if (work?.state === "failed") body.push(make("p", { className: "problem", role: "alert" }, work.message));
    else if (work?.message) body.push(make("p", { role: "status" }, work.message));
    if (work?.copied) {
      const { copied, there, failed } = work.copied;
      body.push(make("p", { role: "status" }, `Copied ${count(copied, "memory", "memories")}.${there > 0 ? ` ${there} ${there === 1 ? "was" : "were"} in Knowz already.` : ""}${failed.length > 0 ? ` ${failed.length} not copied: ${failed[0].reason}` : ""}`));
    }
    if (notes) body.push(...oldList(notes));
    const look = button(notes ? "Look again" : "Look for old memories", () => restart("Look for old memories", "Only the window of OpenBot can read them.", "Restart OpenBot and look", "old-memories"));
    if (draft.restarts) body.push(make("div", { className: notes ? "from" : "" }, look));
    else body.push(quiet("This works on a Mac with the OpenBot app, not with OpenBot in a container."));
  }
  return make("section", { id: "old", "aria-label": "Old memories" },
    make("h2", {}, "What OpenBot remembered before"),
    make("p", { className: "lead" }, "Those memories stay in OpenBot, and connected agents do not see them. Here you choose which ones go to Knowz. A memory that is in Knowz is never copied twice, also when you look again."),
    make("div", { className: "panel" }, ...body));
}

const renderOld = () => keepPlace(() => $("old")?.replaceWith(oldMemories()));

// ---------------------------------------------------------------- This computer

/** The sign-in in the browser that runs now, or how the last one failed. */
let signIn = null;

async function beginSignIn(wanted, renew) {
  const show = (next) => {
    signIn = next;
    keepPlace(() => $("sign-in").replaceWith(signInPanel()));
  };
  try {
    show({ state: "asking" });
    show(await call("POST", "sign-in", wanted));
    const { code, page } = signIn;
    while (signIn.state === "waiting") {
      await new Promise((resolve) => setTimeout(resolve, page ? 2_000 : 200));
      const now = await call("GET", "sign-in");
      // Another window began a newer one.
      if (now.code !== code || now.page !== page) return show(null);
      if (now.state !== "waiting") show(now);
    }
    if (signIn.state === "failed") return;
    const { account } = signIn;
    signIn = null;
    if (renew !== undefined || !isChanged()) await load();
    else for (const state of [saved, draft]) state.accounts.push(structuredClone(account));
    render();
  } catch (error) {
    if (session) show({ state: "failed", error: error.message });
  }
}

function signInPanel() {
  const panel = (...content) => make("div", { id: "sign-in", role: "status" }, ...content);
  const begin = button("Add an account", () => {
    const choices = Object.entries(draft.routes).map(([route, { name, about }], index) => make("label", { className: "check" },
      make("input", { type: "radio", name: "route", value: route, checked: index === 0 }), make("div", {}, make("strong", {}, name), quiet(about))));
    openDialog("Add an account", [make("p", {}, "Where should the memories of this account be? An agent can use vaults of several accounts, and move a memory from one to another."), ...choices], "Go on", async () => {
      void beginSignIn({ route: document.querySelector("[name=route]:checked").value });
    });
  });
  if (!signIn) return panel(begin);
  if (signIn.state === "failed") return panel(make("p", { className: "problem" }, signIn.error), begin);
  if (!signIn.page) return panel(quiet("One moment."));
  const link = make("a", { href: signIn.page, target: "_blank", rel: "noopener" }, "Approve the sign-in at Knowz");
  return panel(...(signIn.code
    ? [make("p", {}, link, " in a new tab. It shows the code ", make("strong", {}, signIn.code), "."),
      quiet("The Knowz page says \"Knowz memory for OpenBot\", or \"Knowz CLI\" on an older Knowz server. You can limit the sign-in to some vaults there. This page goes on by itself.")]
    : [make("p", {}, link, " in a new tab. This page goes on by itself.")]));
}

/** A new sign-in changes the settings, and the page then loads them again. */
function renewButton(profile) {
  const again = button("Sign in again", () => void beginSignIn({ renew: profile }, profile));
  again.disabled = isChanged();
  if (again.disabled) again.title = "Save or discard your changes first.";
  return again;
}

function computer() {
  const others = draft.others.map((profile) => {
    const waiting = quiet("macOS can ask if \"node\" may read this sign-in. Enter your login password there, and choose Always Allow.");
    waiting.hidden = true;
    const open = button("Show its vaults", async () => {
      open.disabled = true;
      waiting.hidden = false;
      try {
        const opened = await call("POST", "account", { profile });
        for (const state of [saved, draft]) {
          state.accounts.push(structuredClone(opened));
          state.others = state.others.filter((name) => name !== profile);
        }
        render();
      } catch (error) {
        Object.assign(waiting, { className: "problem", textContent: error.message });
        open.disabled = false;
      }
    });
    return make("div", { className: "row" }, `The sign-in "${profile}" is not in use.`, open, waiting);
  });
  const { version, since } = draft.program;
  return make("section", { "aria-label": "This computer" },
    make("h2", {}, "This computer"),
    make("div", { className: "panel" }, make("dl", { className: "facts" },
      make("dt", {}, "Accounts"), make("dd", {}, list(draft.accounts.map((account) => account.label)), ...draft.broken.map(({ profile, reason, used }) => make("div", { className: "row" }, make("p", { className: "problem" }, `The sign-in "${profile}" does not work. ${reason.split(" To sign in again")[0]}`), used ? renewButton(profile) : make("p", {}, "No agent uses it. To remove it, run ", command(`account remove ${profile}`), "."))), ...others, signInPanel()),
      make("dt", {}, "Agents"), make("dd", {}, `${count(draft.agents.length, "agent")} here. An agent that you made in OpenBot after the setup is not connected yet. `, draft.restarts ? button("Connect new agents", () => restart("Connect new agents", "Agents that are not here yet get what the column \"New agents\" says. The others keep what they have.", "Restart OpenBot and connect", "connect")) : command("agent add <name>")),
      make("dt", {}, "Memory program"), make("dd", {}, make("p", {}, `Version ${version}, running since ${new Date(since).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })}. To test everything, run `, command("doctor"), ".")))));
}

// ---------------------------------------------------------------- The whole page

/** Keeps the focus and the place in the chart, because every change draws them new. */
function keepPlace(draw) {
  const key = document.activeElement?.dataset?.key;
  const caret = document.activeElement?.type === "search" ? document.activeElement.selectionStart : null;
  const { scrollLeft = 0, scrollTop = 0 } = $("chart") ?? {};
  draw();
  $("chart")?.scrollTo(scrollLeft, scrollTop);
  if (!key) return;
  const element = [...document.querySelectorAll("[data-key]")].find((entry) => entry.dataset.key === key);
  element?.focus({ preventScroll: true });
  if (caret !== null) element?.setSelectionRange(caret, caret);
}

function health() {
  const failing = draft.agents.filter((agent) => statusOf(agent)?.use?.problem);
  const used = draft.agents.filter((agent) => statusOf(agent)?.use).sort((left, right) => statusOf(right).use.last - statusOf(left).use.last);
  const broken = [...draft.broken.filter((entry) => entry.used).map((entry) => entry.profile), ...draft.accounts.filter((account) => account.problem).map((account) => account.label)];
  $("health").className = failing.length + broken.length > 0 ? "bad" : "";
  $("health").textContent = broken.length > 0
    ? `This Knowz sign-in does not work: ${list(broken)}`
    : failing.length > 0
      ? `The last memory call did not work: ${list(failing.map((agent) => agent.name))}`
      : used.length > 0 ? `Memory works. Last used by ${used[0].name}, ${ago(statusOf(used[0]).use.last)}` : "Memory is ready. No agent used it since it started";
}

function render() {
  if (!draft) return;
  keepPlace(() => $("main").replaceChildren(
    make("h1", {}, "Which agent can open which vault"),
    make("p", { className: "lead" }, "Click a mark to change it. Agents follow a change from their next chat, and an agent never sees a vault that is not open to it. The name of a vault opens its rules."),
    draft.agents.length > 0 ? chart() : make("div", { className: "panel" }, make("p", {}, "No agent is connected yet."), draft.restarts ? quiet("Use \"Connect new agents\" below.") : quiet("Run ", command("agent add <name>"), ".")),
    oldMemories(), computer()));
  fitChart();
  health();
  bar();
}

/** A chart that fits scrolls with the page, so its head stays on screen. A wider one scrolls in its own frame. */
function fitChart() {
  const frame = $("chart");
  if (!frame) return;
  frame.classList.remove("wide");
  frame.classList.toggle("wide", frame.scrollWidth > frame.clientWidth + 1);
}

function bar(message = "", problem = false) {
  const lines = rules.changesOf(saved, draft);
  const changed = isChanged();
  $("bar").hidden = !changed && !message;
  $("save").hidden = $("discard").hidden = $("changes").hidden = !changed;
  $("save").disabled = false;
  $("count").textContent = count(lines.length, "change") + " not saved";
  $("list").replaceChildren(...lines.map((line) => make("li", {}, line)));
  $("message").textContent = message;
  $("message").className = problem ? "problem" : "";
}

$("discard").onclick = () => { draft = structuredClone(saved); render(); };
$("save").onclick = async () => {
  $("save").disabled = true;
  try {
    rules.tidy(draft);
    Object.assign(saved, await call("PUT", "routing", rules.routingOf(draft)));
    draft = structuredClone(saved);
    render();
    bar("Saved. Agents use it from their next chat.");
  } catch (error) {
    if (session) bar(error.message, true);
  }
};
window.onbeforeunload = () => (session && saved && isChanged() ? "" : undefined);
narrow.onchange = render;
window.onresize = fitChart;

async function load() {
  saved = await call("GET", "state");
  draft = structuredClone(saved);
}

const ticket = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
try {
  if (ticket) {
    ({ session } = await call("POST", "open", { ticket }));
    sessionStorage.setItem("session", session);
  }
  if (!session) closed();
  else {
    await load();
    render();
    void follow();
  }
} catch (error) {
  if (session) $("main").replaceChildren(make("h1", {}, "The settings did not load"), make("p", { className: "lead" }, error.message));
}
