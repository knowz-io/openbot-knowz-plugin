import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Writes the guides in docs/guides from the texts in docs/guides/source. Every guide is one file that needs
 * nothing else, so it also works from a folder, from an email and without a network.
 */
export const GUIDES = new URL("../docs/guides/", import.meta.url);
const read = (name: string) => readFileSync(new URL(`source/${name}`, GUIDES), "utf8");

type Paper = boolean;
interface Part {
  id: string;
  title: string;
  /** A shorter title for the list of steps. */
  short: string;
  /** Only for people who install it this way. */
  way: string | undefined;
  html: string;
}
interface Chapter extends Part {
  number: number;
  parts: Part[];
}

const PRODUCT = "Knowz Memory for OpenBot";
const VERSIONS = {
  "getting-started": { "getting-started.html": "To read", "getting-started-steps.html": "One step at a time", "getting-started-paper.html": "On paper" },
  manual: { "manual.html": "To read", "manual-lookup.html": "To look something up", "manual-paper.html": "On paper" },
};
const SHOTS: Record<string, string> = {
  icon: "The icon Knowz Memory - OpenBot, a white capsule K with a mint dot on a blue rounded square, in the Applications folder.",
  knows: "OpenBot with the settings of the agent Shopper on the right. Under Knows: Memory, Hindsight, and Hindsight server, 127.0.0.1:8791.",
  market: "The Marketplace of OpenBot with the page Apps and the button Add custom. On the left, under Your apps: Knowz memory of Shopper, knowz-shopper, and the same for two more agents.",
  chart: "The settings page: a chart with one row for each vault and one column for each agent. A mark shows what the agent can do in the vault.",
  vault: "The window of the vault Customers, with the two rules, the name, the protection, what Knowz makes from new memories, and the choice for all agents at once.",
  many: "The chart with the boxes of three agents chosen. Above it: 3 chosen, a change for one of them changes all.",
  newvault: "The window New vault, with fields for the name, for what belongs there and for the Knowz account.",
  computer: "The part This computer: the accounts, the button Add an account, the button Connect new agents, and the version of the memory program.",
  account: "The window Add an account, with the three ways: Knowz account, Knowz account by MCP, and this computer only.",
  old: "Old memories of four agents, each with a box to choose it and the vault it goes to. Two of them are left out, because Knowz has something like them.",
};
const FLOW = `<div class="flow">
<div><h4>OpenBot</h4><p>Shopper wants to save a fact, or to find one.</p></div>
<div><h4>The memory program on your Mac</h4><p>It knows the key of Shopper, and opens only the vaults of that key.</p></div>
<div><h4>Your vaults</h4><ul><li><i class="mark main"></i>Home, its main vault</li><li><i class="mark read"></i>House rules, only to read</li><li><i class="mark none"></i>Finance, no access</li></ul></div>
</div>`;

export function buildGuides(): Map<string, string> {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  const steps = split(read("getting-started.html"), "h2");
  const chapters: Chapter[] = split(read("manual.html"), "h2").map((part, index) => ({ ...part, number: index + 1, parts: split(part.html, "h3") }));
  const context = { version, steps, chapters };
  return new Map([
    ["index.html", index(context)],
    ["getting-started.html", startWeb(context)],
    ["getting-started-steps.html", startSteps(context)],
    ["getting-started-paper.html", startPaper(context)],
    ["manual.html", manualWeb(context)],
    ["manual-lookup.html", manualLookup(context)],
    ["manual-paper.html", manualPaper(context)],
  ]);
}

interface Context {
  version: string;
  steps: Part[];
  chapters: Chapter[];
}

// ---------------------------------------------------------------- The texts

function split(html: string, heading: "h2" | "h3"): Part[] {
  return html.split(new RegExp(`(?=<${heading} )`, "u")).filter((piece) => piece.startsWith(`<${heading} `)).map((piece) => {
    const [, attributes = "", title = ""] = new RegExp(`^<${heading} ([^>]*)>(.*?)</${heading}>`, "u").exec(piece) ?? [];
    const attribute = (name: string) => new RegExp(`(?:^| )${name}="([^"]*)"`, "u").exec(attributes)?.[1];
    return { id: attribute("id") ?? "", title, short: attribute("data-short") ?? title, way: attribute("data-way"), html: piece.slice(piece.indexOf(`</${heading}>`) + 5).trim() };
  });
}

/** Puts in the pictures, the names of the columns for a narrow screen, and the links to the same kind of guide. */
function finish(html: string, manual: string, { chapters }: Context, paper: Paper = false): string {
  return html
    .replace(/<figure data-shot="(\w+)"([^>]*)>/gu, (_, name: string, rest: string) => `<figure${rest}>${picture(name, paper)}`)
    .replace(/<figure data-figure="flow">/gu, `<figure>${FLOW}`)
    .replace(/<table[\s\S]*?<\/table>/gu, labelled)
    .replace(/<pre[\s\S]*?<\/pre>/gu, (block) => block.replace(/(?:github:|https:)[^\s<]+/gu, (address) => `<span class="whole">${address}</span>`))
    .replace(/<a href="([^"]+)">(.*?)<\/a>/gu, (_, href: string, text: string) => {
      const [file, id] = href.split("#");
      const target = file === "manual.html" ? `${manual}${id ? `#${id}` : ""}` : href;
      return `<a href="${target}">${text}</a>${paper ? printed(href, text, chapters) : ""}`;
    });
}

/** Paper has no links, so it says the number of the section or the address. */
function printed(href: string, text: string, chapters: Chapter[]): string {
  if (href.startsWith("http")) return href.includes(text) ? "" : ` (${href.replace("https://", "")})`;
  const [file, id] = href.split("#");
  if (!id) return "";
  const chapter = chapters.find((entry) => entry.id === id || entry.parts.some((part) => part.id === id));
  if (!chapter) return "";
  const place = chapter.id === id ? `chapter ${chapter.number}` : `section ${chapter.number}.${chapter.parts.findIndex((part) => part.id === id) + 1}`;
  return ` (${place}${file ? " of the manual" : ""})`;
}

function picture(name: string, paper: Paper): string {
  const data = (scheme: string) => `data:image/webp;base64,${readFileSync(new URL(`source/images/${name}-${scheme}.webp`, GUIDES)).toString("base64")}`;
  const image = `<img src="${data("light")}" alt="${SHOTS[name]}">`;
  return paper ? image : `<picture><source media="(prefers-color-scheme: dark)" srcset="${data("dark")}">${image}</picture>`;
}

function labelled(table: string): string {
  const heads = [...(/<thead>([\s\S]*?)<\/thead>/u.exec(table)?.[1] ?? "").matchAll(/<th>(.*?)<\/th>/gu)].map((match) => match[1]!);
  const [head = "", body = ""] = table.includes("</thead>") ? table.split("</thead>") : ["", table];
  const rows = body.replace(/<tr>([\s\S]*?)<\/tr>/gu, (_, row: string) => {
    let column = 0;
    return `<tr>${row.replace(/<(t[hd])>/gu, (_, cell: string) => {
      const label = heads[column++];
      return cell === "th" ? `<th scope="row">` : heads.length > 2 && label ? `<td data-label="${label}">` : "<td>";
    })}</tr>`;
  });
  return head ? `${head.replaceAll("<th>", `<th scope="col">`)}</thead>${rows}` : rows;
}

// ---------------------------------------------------------------- The pages

interface Page {
  title: string;
  about: string;
  styles: string[];
  scripts?: string[];
  body: string;
  className?: string;
}

const LOGO_MARK = /<svg class="mark"[\s\S]*?<\/svg>/u.exec(readFileSync(new URL("../settings/page.html", import.meta.url), "utf8"))![0].replace(' class="mark"', "");

function page({ title, about, styles, scripts = [], body, className }: Page): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${about}">
<!-- npm run guides writes this file. Change docs/guides/source instead. -->
<style>
${styles.map(read).join("\n")}</style>
</head>
<body${className ? ` class="${className}"` : ""}>
${body}
${scripts.map((name) => `<script>\n{\n${name.split("+").map(read).join("")}}\n</script>`).join("\n")}
</body>
</html>
`;
}

const brand = `<a class="brand" href="index.html">${LOGO_MARK}${PRODUCT}</a>`;

function versions(guide: keyof typeof VERSIONS, current: string): string {
  const links = Object.entries(VERSIONS[guide]).map(([file, name]) => `<a href="${file}"${file === current ? ' aria-current="page"' : ""}>${name}</a>`);
  return `<nav class="versions" aria-label="Versions of this guide">${links.join("")}</nav>`;
}

const legal = (version: string) => `<p class="legal">For version ${version} of the plugin. MIT license, © Rapid Venture Group LLC, which makes Knowz. This project is not part of OpenBot or Hindsight, and neither of them has checked or approved it.</p>`;

function index({ version }: Context): string {
  const rows = [
    { guide: "getting-started" as const, title: "Getting started", about: "Install it, and see it work.", texts: ["All steps on one page, with pictures", "One step on the screen, until you go on", "One sheet, printed on both sides"] },
    { guide: "manual" as const, title: "Complete manual", about: "Every feature, setting and command.", texts: ["From the first chapter to the last, with search", "Type a word, and open the answer", "A book with numbered sections"] },
  ];
  const cells = ({ guide, texts }: (typeof rows)[number]) => Object.entries(VERSIONS[guide]).map(([file, name], column) => `<li><a href="${file}"><strong>${name}</strong><span>${texts[column]}</span></a></li>`).join("");
  return page({
    title: `Guides for ${PRODUCT}`,
    about: "Getting started and the complete manual, each in three versions.",
    styles: ["base.css", "index.css"],
    body: `<main>
<p class="brand">${LOGO_MARK}${PRODUCT}</p>
<h1>Your agents remember in Knowz. These guides show you how.</h1>
${rows.map((row) => `<section><div><h2>${row.title}</h2><p>${row.about}</p></div><ul>${cells(row)}</ul></section>`).join("\n")}
<p>The versions of a guide say the same. Take the one that fits what you do now.</p>
${legal(version)}
</main>`,
  });
}

const WHO = `<fieldset class="who"><legend>Who does the work in the terminal?</legend><div>
<label><input type="radio" name="who" id="who-agent" value="agent" checked><strong>An AI agent</strong><span>You paste one message, answer two questions and approve the sign-in.</span></label>
<label><input type="radio" name="who" id="who-terminal" value="terminal"><strong>I do</strong><span>You run one command. It asks you the same questions.</span></label>
</div></fieldset>`;

function startWeb(context: Context): string {
  const cell = (agent: string, vault: string, level: string, shut = false) =>
    `<td><button type="button" data-agent="${agent}" data-vault="${vault}" data-level="${level}"${shut ? ' data-shut="true"' : ""}${level === "main" ? ` aria-label="${vault} is the main vault of ${agent}"` : ""}><i class="mark ${level}"></i></button></td>`;
  const rows: [string, string[]][] = [["Team", ["main", "main", "none"]], ["Home", ["none", "none", "main"]], ["Acme", ["write", "read", "none"]]];
  const agents = ["Support", "Research", "Shopper"];
  const chart = `<div class="lock"><table><thead><tr><th scope="col"><span hidden>Vault</span></th>${agents.map((agent) => `<th scope="col">${agent}</th>`).join("")}</tr></thead><tbody>${rows
    .map(([vault, levels]) => `<tr><th scope="row">${vault}</th>${levels.map((level, column) => cell(agents[column]!, vault, level)).join("")}</tr>`)
    .join("")}<tr><th scope="row">House rules<span class="shut">Protected</span></th>${agents.map((agent) => cell(agent, "House rules", "read", true)).join("")}</tr></tbody></table><p id="says" role="status">Click a mark to change what an agent can open. The settings page works the same way.</p></div>`;
  const step = (part: Part) => `<section class="step${part.id === "help" ? " after" : ""}"${part.way ? ` data-way="${part.way}"` : ""}><div><h2 id="${part.id}">${part.title}</h2>${finish(part.html, "manual.html", context)}</div></section>`;
  return page({
    title: `Getting started with ${PRODUCT}`,
    about: "Install Knowz as the memory of your OpenBot agents, and see it work.",
    styles: ["base.css", "getting-started.css"],
    scripts: ["copy.js", "getting-started.js"],
    body: `<header class="top">${brand}${versions("getting-started", "getting-started.html")}</header>
<section class="hero"><div><h1>Give your OpenBot agents a memory that you control</h1><p class="lead">What an agent learns goes to Knowz, into the vaults that you choose. This guide takes you from nothing to an agent that remembers.</p></div>${chart}</section>
<main class="sheet"><div class="steps">${WHO}
${context.steps.map(step).join("\n")}</div></main>
<footer>${legal(context.version)}</footer>`,
  });
}

function startSteps(context: Context): string {
  const all = [{ id: "who", title: "Choose who installs it", short: "Choose who installs it", way: undefined, html: `<p>It takes a few steps, and you can stop and come back. This page remembers where you were.</p>${WHO}` }, ...context.steps];
  return page({
    title: `Getting started, one step at a time: ${PRODUCT}`,
    about: "Install Knowz as the memory of your OpenBot agents, one step at a time.",
    styles: ["base.css", "steps.css"],
    scripts: ["copy.js", "steps.js"],
    body: `<div class="rail"><header>${brand}</header>
<nav aria-label="Steps"><ol>${all.map((part) => `<li${part.way ? ` data-way="${part.way}"` : ""}${part.id === "help" ? ' class="after"' : ""}><a href="#${part.id}"><i class="mark none"></i>${part.short}</a></li>`).join("")}</ol></nav>
${versions("getting-started", "getting-started-steps.html")}</div>
<main>${all.map((part) => `<section id="${part.id}" tabindex="-1"${part.way ? ` data-way="${part.way}"` : ""}><h1>${part.title}</h1>${finish(part.html, "manual-lookup.html", context)}</section>`).join("\n")}
<div class="go" hidden><button type="button" id="back">Back</button><button type="button" id="next" class="main">Next</button></div>
${legal(context.version)}</main>`,
  });
}

const printBar = (guide: keyof typeof VERSIONS, file: string) => `<header class="top">${brand}${versions(guide, file)}<button type="button" class="main" id="print">Print</button></header>`;

function startPaper(context: Context): string {
  let number = 0;
  const step = (part: Part) => {
    if (part.way !== "terminal" && part.id !== "help") number += 1;
    const label = part.id === "help" ? "" : `<b>${number}${part.way === "agent" ? "a" : part.way === "terminal" ? "b" : ""}</b> `;
    const title = part.way ? `${part.way === "agent" ? "Either" : "Or"}: ${part.title[0]!.toLowerCase()}${part.title.slice(1)}` : part.title;
    return `<section><h2>${label}${title}</h2>${finish(part.html, "manual-paper.html", context, true)}</section>`;
  };
  return page({
    title: `Getting started on paper: ${PRODUCT}`,
    about: "Install Knowz as the memory of your OpenBot agents, on one sheet of paper.",
    styles: ["base.css", "paper.css", "getting-started-paper.css"],
    scripts: ["paper.js"],
    body: `${printBar("getting-started", "getting-started-paper.html")}
<main class="paper"><div class="head">${LOGO_MARK}<h1>Getting started with ${PRODUCT}</h1></div>
<div class="columns">${context.steps.map(step).join("\n")}</div>
${legal(context.version)}</main>`,
  });
}

const partOf = (part: Part, html: string) => `<section class="part"><h3 id="${part.id}">${part.title}</h3>${html}</section>`;

function manualWeb(context: Context): string {
  const { chapters } = context;
  return page({
    title: `Manual: ${PRODUCT}`,
    about: "Every feature, setting and command of the Knowz memory plugin for OpenBot.",
    styles: ["base.css", "manual.css"],
    scripts: ["copy.js", "find.js+manual.js"],
    body: `<div class="side"><header>${brand}</header>
<details open><summary>Contents</summary>
<label class="find"><span>Find in this manual</span><input type="search" id="find" autocomplete="off" spellcheck="false"></label><p id="found" role="status"></p>
<nav aria-label="Contents"><ol>${chapters.map((chapter) => `<li><a href="#${chapter.id}">${chapter.title}</a><ol>${chapter.parts.map((part) => `<li><a href="#${part.id}">${part.title}</a></li>`).join("")}</ol></li>`).join("")}</ol></nav></details>
${versions("manual", "manual.html")}</div>
<main><h1>The complete manual</h1><p class="lead">Everything that ${PRODUCT} can do, and how to do it. If it is not installed yet, begin with <a href="getting-started.html">Getting started</a>.</p>
${chapters.map((chapter) => `<section class="chapter"><h2 id="${chapter.id}">${chapter.title}</h2>${chapter.parts.map((part) => partOf(part, finish(part.html, "", context))).join("\n")}</section>`).join("\n")}
${legal(context.version)}</main>`,
  });
}

function manualLookup(context: Context): string {
  return page({
    title: `Look something up: ${PRODUCT}`,
    about: "The complete manual as answers that you can search.",
    styles: ["base.css", "lookup.css"],
    scripts: ["copy.js", "find.js+lookup.js"],
    body: `<header class="top">${brand}${versions("manual", "manual-lookup.html")}</header>
<main><div class="ask"><h1><label for="find">What do you want to know?</label></h1><input type="search" id="find" autocomplete="off" spellcheck="false" placeholder="protect, renew, backup, --later"><p id="found" role="status"></p></div>
${context.chapters.map((chapter) => `<section class="chapter"><h2 id="${chapter.id}">${chapter.title}</h2><div>${chapter.parts.map((part) => `<details id="${part.id}"><summary><h3>${part.title}</h3></summary><div class="answer">${finish(part.html, "", context)}</div></details>`).join("\n")}</div></section>`).join("\n")}
${legal(context.version)}</main>`,
  });
}

function manualPaper(context: Context): string {
  const { chapters, version } = context;
  const cover = ["main none none read none none", "none main none read write none", "read none main read none none", "none write none read main none", "none none read read none main"];
  return page({
    title: `Manual on paper: ${PRODUCT}`,
    about: "The complete manual as a book with numbered sections.",
    styles: ["base.css", "paper.css", "manual-paper.css"],
    scripts: ["paper.js"],
    body: `${printBar("manual", "manual-paper.html")}
<main class="paper"><section class="cover"><div class="pattern" aria-hidden="true">${cover.flatMap((row) => row.split(" ")).map((level) => `<span><i class="mark ${level}"></i></span>`).join("")}</div><div><h1>${PRODUCT}</h1><p>The complete manual, for version ${version}</p></div></section>
<nav class="contents" aria-label="Contents"><h2>Contents</h2><ol>${chapters.map((chapter) => `<li><a href="#${chapter.id}"><b>${chapter.number}</b>${chapter.title}</a><ol>${chapter.parts.map((part, place) => `<li><a href="#${part.id}"><b>${chapter.number}.${place + 1}</b>${part.title}</a></li>`).join("")}</ol></li>`).join("")}</ol></nav>
${chapters.map((chapter) => `<section class="chapter"><h2 id="${chapter.id}"><b>${chapter.number}</b> ${chapter.title}</h2>${chapter.parts.map((part, place) => partOf({ ...part, title: `<b>${chapter.number}.${place + 1}</b> ${part.title}` }, finish(part.html, "", context, true))).join("\n")}</section>`).join("\n")}
${legal(version)}</main>`,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, html] of buildGuides()) {
    writeFileSync(new URL(name, GUIDES), html);
    console.log(`docs/guides/${name}: ${Math.round(html.length / 1024)} KB`);
  }
}
