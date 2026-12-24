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
  .filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(new URL(name, folder), "utf8")) as Run)
  .sort((one, other) => ORDER.indexOf(one.route) - ORDER.indexOf(other.route) || nameOf(one).localeCompare(nameOf(other)));
const titles = [...new Set(runs.flatMap((run) => run.rows.map(({ row }) => row)))];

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
