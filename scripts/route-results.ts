import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Writes docs/route-results.md from the results that `ROUTE_RESULTS=1` left in docs/route-results. */
interface Run {
  route: string;
  level: string;
  variant?: string;
  server?: string;
  plugin: string;
  node: string;
  date: string;
  rows: { row: string; result: string; ms: number; requests: number | null; note?: string }[];
}

const folder = new URL("../docs/route-results/", import.meta.url);
const ORDER = ["api", "mcp", "local"];
const runs = readdirSync(folder)
  .filter((name) => name.endsWith(".json") && !/^(?:search|graph)-/u.test(name))
  .map((name) => JSON.parse(readFileSync(new URL(name, folder), "utf8")) as Run)
  .sort((one, other) => ORDER.indexOf(one.route) - ORDER.indexOf(other.route) || nameOf(one).localeCompare(nameOf(other)));
const titles = [...new Set(runs.flatMap((run) => run.rows.map(({ row }) => row)))];

interface Comparison {
  name: string;
  server: string;
  date: string;
  facts: number;
  near: { first: number; five: number };
  far: { first: number; five: number };
  saveMs: number;
  readyMs: number;
  searchMs: number;
}
const comparisons = readdirSync(folder)
  .filter((name) => name.startsWith("search-"))
  .map((name) => JSON.parse(readFileSync(new URL(name, folder), "utf8")) as Comparison)
  .sort((one, other) => other.far.first - one.far.first)
  .map(({ name, near, far, facts, saveMs, readyMs, searchMs, server, date }) =>
    `| ${[name, `${near.first} / ${near.five} of ${facts}`, `${far.first} / ${far.five} of ${facts}`, saveMs || "under 1", readyMs, searchMs, `${date.slice(0, 10)}${server ? `, ${server}` : ""}`].join(" | ")} |`,
  );

interface Asked {
  answered: number;
  memories: number;
  searchMs: number;
}
const graph = JSON.parse(readFileSync(new URL("graph-api.json", folder), "utf8")) as { server: string; date: string; notes: number; questions: number; without: Asked; with: Asked };
const asked = (name: string, { answered, memories, searchMs }: Asked) => `| ${name} | ${answered} of ${graph.questions} | ${memories} | ${searchMs} |`;

function nameOf({ route, variant, level }: Run): string {
  return `${route}${variant ? `, ${variant}` : ""} (${level})`;
}

function table(cellOf: (row: Run["rows"][number]) => string): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [
    line(["", ...runs.map(nameOf)]),
    line(["---", ...runs.map(() => "---")]),
    ...titles.map((title) => line([title, ...runs.map((run) => run.rows.find(({ row }) => row === title)).map((row) => (row ? cellOf(row) : ""))])),
  ].join("\n");
}

const notes = runs.flatMap((run) => run.rows.filter(({ note }) => note).map(({ row, result, note }) => `- ${nameOf(run)}, "${row}": ${result}. ${note}`));

writeFileSync(
  new URL("../route-results.md", folder),
  `# Results for every way to a store

\`npm run routes\` writes this page. One list of tests runs for every way, through the same tools that an agent calls. "pass" means that it works. "cannot" means that the way does not have it, and that the agent gets a clear answer and nothing is changed. "stand-in" is a small server in the test, and "live" is a real one. A file on this computer is always real.

${table(({ result }) => (result === "fail" ? "**FAIL**" : result))}

## How well a search finds the right memory

\`scripts/compare-search.ts\` saves made-up facts and asks two questions about each: one that shares words with the fact, and one that has other words. The first number counts the questions where the right fact came first, the second those where it was among the first five.

| | Same words | Other words | Save, ms | Ready for a search by meaning, ms | Search, ms | |
| --- | --- | --- | --- | --- | --- | --- |
${comparisons.join("\n")}

## What the graph gives to a search

\`scripts/compare-graph.ts\` asks questions whose answer is one step away. "Which food must I leave out for the dinner guest on the second of April?" finds only who comes on that day. Another memory says what this person cannot eat, and eleven more say the same about others. With the graph, the search reads the names that Knowz found in the best match and searches once more with them.

| | The answer is among the memories found | Memories in a result | Search, ms |
| --- | --- | --- | --- |
${asked("Without the graph", graph.without)}
${asked("With the graph", graph.with)}

${graph.date.slice(0, 10)}, ${graph.notes} memories, ${graph.server}. The time is the middle one of all searches.

## Time in ms, and requests to the server

${table(({ result, ms, requests }) => result === "not tested here" ? "" : `${ms}${requests === null ? "" : `, ${requests}`}`)}

A row has several operations, so compare the columns with each other only.

## Notes

${notes.join("\n")}

## Runs

${runs.map((run) => `- ${nameOf(run)}: version ${run.plugin}, Node ${run.node}, ${run.date}${run.server ? `, ${run.server}` : ""}`).join("\n")}
`,
);
console.log(`Wrote ${fileURLToPath(new URL("../route-results.md", folder))}: ${runs.length} run(s), ${titles.length} rows.`);
if (runs.some((run) => run.rows.some(({ result }) => result === "fail"))) process.exitCode = 1;
