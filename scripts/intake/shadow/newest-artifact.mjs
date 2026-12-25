/**
 * Prints the id of the newest run artifact of one name that this workflow's own run on main made and
 * that has not expired, or nothing (docs/outside-intake.md, "On GitHub, in shadow"): the list step's
 * day ledger and window.
 */

import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gitHubReader } from "./github.mjs";

const WORKFLOW = ".github/workflows/intake-shadow.yml";

/**
 * Whether `run` is this workflow's own on this repository's main. An outside pull request's run
 * is listed as this repository's, can run an edited copy of this workflow's file and can come from a
 * branch called main; only its head repository, the fork, tells it apart. The run's conclusion is
 * left out on purpose: a failed run's ledger still counts the batches it started, and the workflow
 * saves a cursor only when no job failed. GitHub documents a run's path as one that may end in "@"
 * and a ref.
 */
const isOwnRun = (run) =>
  run.path.split("@")[0] === WORKFLOW && run.head_branch === "main" && run.head_repository?.id === run.repository.id;

/**
 * The newest unexpired artifact named `name` from this workflow's own runs on main, or null. GitHub
 * lists artifacts by id, and ids do not follow creation: on 2026-12-24 one sorted below another made
 * 46 minutes before it. So this reads every page and compares creation times, never the list's order.
 */
export async function newestArtifact(gh, name) {
  const rows = await gh.readAll(`/{repo}/actions/artifacts?name=${encodeURIComponent(name)}&per_page=100`, {
    key: "artifacts",
  });
  const newestFirst = rows
    .filter((row) => !row.expired && row.workflow_run)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const row of newestFirst) if (isOwnRun(await gh.read(`/{repo}/actions/runs/${row.workflow_run.id}`))) return row;
  return null;
}

async function main() {
  const { values } = parseArgs({ options: { name: { type: "string" } } });
  if (!values.name) {
    console.error("Usage: newest-artifact.mjs --name NAME");
    process.exit(2);
  }
  const gh = gitHubReader({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  const newest = await newestArtifact(gh, values.name);
  // Standard output holds only the id, which the workflow reads; the log gets the rest.
  console.error(newest ? `${values.name}: ${newest.id}, created ${newest.created_at} by run ${newest.workflow_run.id}` : `${values.name}: none kept`);
  if (newest) console.log(newest.id);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
