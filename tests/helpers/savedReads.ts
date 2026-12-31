/**
 * Saved GitHub reads for the outside intake list's tests: items and comments as GitHub lists them,
 * and each file as `infinitary-forge-axi read` saves it, through the app's own renderer.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SavedComment, SavedItem } from "../../scripts/intake/owed-items.mjs";
import { renderAppToolReply } from "../../src/core/axi/appToolCommands.ts";

export const REPO = "https://api.github.com/repos/example-org/infinitary";

export const MAINTAINER = { login: "maintainer-1", association: "OWNER" };
export const PERMISSIONS = { "maintainer-1": "admin" };

export function item(
  number: number,
  created: string,
  extra: {
    author?: string;
    association?: string;
    labels?: string[];
    comments?: number;
    pull?: boolean;
    closed?: string;
    type?: string;
  } = {},
): SavedItem {
  return {
    number,
    created_at: created,
    updated_at: created,
    comments: extra.comments ?? 0,
    user: { login: extra.author ?? `reporter-${number}`, type: extra.type ?? "User" },
    author_association: extra.association ?? "NONE",
    labels: (extra.labels ?? ["needs triage", "bug"]).map((name) => ({ name })),
    ...(extra.pull ? { pull_request: { url: `${REPO}/pulls/${number}` } } : {}),
    ...(extra.closed ? { closed_at: extra.closed } : {}),
  };
}

export function comment(
  number: number,
  created: string,
  login: string,
  association = "NONE",
  type = "User",
): SavedComment {
  return {
    issue_url: `${REPO}/issues/${number}`,
    created_at: created,
    user: { login, type },
    author_association: association,
  };
}
export const crew = (number: number, created: string) =>
  comment(number, created, MAINTAINER.login, MAINTAINER.association);

/** What `infinitary-forge-axi read` prints for a gateway answer with this body, through the app's own renderer. */
export function printedRead(path: string, fields: string[], body: unknown, status = 200): string {
  const text = JSON.stringify({
    status,
    ok: status < 300,
    requestId: "REQ-1",
    nextPath: null,
    body,
  });
  return renderAppToolReply(
    "infinitary-forge-axi",
    "read",
    { kind: "answer", answer: { text } },
    [],
    { toolName: "github_read", params: { path, fields } },
  );
}

/** GitHub list reads that found nothing, each as infinitary-forge-axi read saves an empty page. */
export function saveEmpty(dir: string, files: string[]): void {
  for (const file of files) writeFileSync(join(dir, file), printedRead(`/${file}`, ["number"], []));
}

/** What the reads of GitHub's two indexes answer before its side ever handed an issue over or rechecked a turn. */
export function saveNoIndexes(dir: string) {
  for (const kind of ["handoff", "turns"]) {
    writeFileSync(
      join(dir, `${kind}-run`),
      printedRead(`/${kind}-run`, ["workflow_runs.id"], { total_count: 0, workflow_runs: [] }),
    );
    writeFileSync(
      join(dir, `${kind}-artifact`),
      printedRead(`/${kind}-artifact`, ["artifacts.id"], { total_count: 0, artifacts: [] }),
    );
  }
}

/** A pushes read that found no run, as infinitary-forge-axi read saves it. */
export function saveNoPushes(dir: string): void {
  writeFileSync(
    join(dir, "pushes-1"),
    printedRead("/runs", ["workflow_runs.head_sha"], { total_count: 0, workflow_runs: [] }),
  );
}

/** The task record list reads a round owes with nothing handed over, each as the command prints a search that matched nothing. */
export function saveNoneInFlight(dir: string): void {
  const none = "matching: 0\ntasks: 0 matching tasks\n";
  for (const kind of ["items", "news"]) writeFileSync(join(dir, `tasks-${kind}-1`), none);
}
