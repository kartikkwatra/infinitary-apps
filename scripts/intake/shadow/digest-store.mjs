/**
 * The digests of the project's open issues, kept while each is open (docs/outside-intake.md, "Closed
 * on GitHub"). A run's artifacts last 14 days and an issue can wait for months, so each run that
 * makes digests carries the newest store on in an artifact of its own. Each workflow writes only its
 * own store, since two runs of different workflows can end at once and the later would drop the
 * other's; whoever reads takes the newest digest of both.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isRegistryItem } from "../../intake-labels.mjs";
import { gitHubReader } from "./github.mjs";

/** The newest digest of each issue in `files`, each `{items}`, by the outside act its reader saw. */
export function newestDigests(files) {
  const newest = new Map();
  for (const { items } of files)
    for (const item of items) {
      if (item.kind !== "issue" || !item.actAt) continue;
      const before = newest.get(item.number);
      if (!before || Date.parse(item.actAt) >= Date.parse(before.actAt)) newest.set(item.number, item);
    }
  return newest;
}

/** The project's open issues as GitHub lists them, oldest first, without pull requests or the registry's. */
export async function readOpenIssues(gh) {
  const rows = await gh.readAll("/{repo}/issues?state=open&sort=created&direction=asc&per_page=100", { maxPages: 100 });
  return rows
    .map((row) => ({ number: row.number, createdAt: row.created_at, pull: Boolean(row.pull_request), labels: (row.labels ?? []).map((label) => (typeof label === "string" ? label : label.name)) }))
    .filter((row) => !row.pull && !isRegistryItem(row.labels))
    .map(({ pull: _pull, ...row }) => row);
}

/** What the store holds next: the newest digest of each issue still in `open`, by number. */
export function keepDigests(files, open) {
  const still = new Set(open.map((issue) => issue.number));
  return { items: [...newestDigests(files).values()].filter((item) => still.has(item.number)).sort((a, b) => a.number - b.number) };
}

/** Digest files as `{items}`; a path that holds none is left out, since a first run has no store. */
export const readDigestFiles = (paths) =>
  paths
    .filter((path) => existsSync(path))
    .map((path) => JSON.parse(readFileSync(path, "utf8")))
    // judge-items.mjs hands its picked issues on in groups.
    .map((file) => (file.groups ? { items: file.groups.flat() } : file));

async function main() {
  const { values } = parseArgs({ options: { digests: { type: "string", multiple: true, default: [] }, out: { type: "string" } } });
  if (!values.out) {
    console.error("Usage: digest-store.mjs --digests FILE [--digests FILE ...] --out FILE");
    process.exit(2);
  }
  const open = await readOpenIssues(gitHubReader({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN }));
  const store = keepDigests(readDigestFiles(values.digests), open);
  writeFileSync(values.out, `${JSON.stringify(store)}\n`);
  console.log(`Kept the digests of ${store.items.length} of ${open.length} open issues.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
