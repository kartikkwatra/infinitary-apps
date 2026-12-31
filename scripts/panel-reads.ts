/**
 * The built-in panels' reads (docs/personal-panels.md, "What a panel offers"). A built-in panel
 * offers no actions, so an agent reaches what it shows through a command. Each read a built-in
 * panel's manifest names has one entry here: the command agents read it by, or the reason there is
 * none. The check refuses a read with no entry, an entry no panel's read needs, and a command no
 * seat is served. Plain Node type stripping; `pnpm check` runs it.
 *
 *   node scripts/panel-reads.ts    exits 1 naming each read out of step
 */
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReadName } from "../src/shared/reads.ts";

export type AgentsWay = { command: string } | { none: string };

const FILE = "scripts/panel-reads.ts";
const MANIFESTS = ["src/panels/*/manifest.json", "resources/runbooks/*/panel/manifest.json"];
/** The commands each seat is served, the first mate's and every crewmate's, in a section each. */
const TEMPLATES = "src/core/axi/seatTemplates.generated.txt";

export const AGENT_READS: Partial<Record<ReadName, AgentsWay>> = {
  "batches.list": { command: "infinitary-task-axi tasks --batches" },
  "tasks.board": { command: "infinitary-task-axi tasks --status live" },
  "tasks.search": { command: "infinitary-task-axi tasks --text" },
  "tasks.detail": { command: "infinitary-task-axi tasks --key" },
  // The captain's messages, each beside the task it started or joined.
  "tasks.asks": { command: "infinitary-task-axi sql --query" },
  "feed.recent": { none: "It carries the captain's words to the first mate." },
  "automation.list": { command: "infinitary-app-axi state --area automation" },
  "automation.kept": { command: "infinitary-app-axi state --read automation.kept" },
  "knowledge.collections": {
    none: "It counts each collection for the browser; an agent searches the collections it may read.",
  },
  "knowledge.graph": { command: "infinitary-knowledge-axi search --action neighbors" },
  "knowledge.concepts": { command: "infinitary-knowledge-axi search --action search" },
  "knowledge.findings": { command: "infinitary-knowledge-axi search --action search" },
  "knowledge.entry": { command: "infinitary-knowledge-axi search --action get" },
  "knowledge.directions": {
    none: "An agent is handed the directions that apply to it whole, and again when one changes.",
  },
  "knowledge.direction": { command: "infinitary-knowledge-axi search --action get" },
};

/** Each read the built-in panels' manifests name, with the manifests that name it. */
export function panelReads(manifests: { path: string; text: string }[]): Map<string, string[]> {
  const reads = new Map<string, string[]>();
  for (const { path, text } of manifests) {
    const named = (JSON.parse(text) as { reads?: string[] }).reads ?? [];
    for (const read of named) reads.set(read, [...(reads.get(read) ?? []), path]);
  }
  return reads;
}

export function panelReadProblems(
  reads: Map<string, string[]>,
  entries: Record<string, AgentsWay | undefined>,
  templates: string,
): string[] {
  const problems: string[] = [];
  for (const [read, paths] of reads) {
    const way = entries[read];
    if (!way)
      problems.push(
        `${paths.join(", ")}: the read "${read}" has no entry in ${FILE}; add the command agents read it by, or the reason there is none`,
      );
    else if ("none" in way ? !way.none.trim() : !served(way.command, templates))
      problems.push(
        `${FILE}: "${read}" ${"none" in way ? "gives no reason" : `names "${way.command}", which is not a command agents are served`}`,
      );
  }
  for (const read of Object.keys(entries))
    if (!reads.has(read))
      problems.push(`${FILE}: no built-in panel reads "${read}" any more; remove its entry`);
  return problems;
}

/** Whether the command and its verb are served; its flags are the command's own to check. */
function served(command: string, templates: string): boolean {
  const [name, verb] = command.split(" ");
  return Boolean(name && verb) && new RegExp(`\\b${name} ${verb}(?![\\w-])`).test(templates);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = MANIFESTS.flatMap((pattern) => globSync(pattern)).sort();
  const reads = panelReads(paths.map((path) => ({ path, text: readFileSync(path, "utf8") })));
  const problems = panelReadProblems(reads, AGENT_READS, readFileSync(TEMPLATES, "utf8"));
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exitCode = 1;
  else
    console.log(
      `panel-reads: ${reads.size} reads of ${paths.length} built-in panels, each with its command or its reason`,
    );
}
