import type { BatchesRepoView, BatchesView } from "@shared/batches";
import type { BatchHoldRow, BatchHoldState, LeftOutNext } from "@shared/batchNextStep";
import {
  type FixRunPhase,
  fixRunOf,
  type LineJoins,
  type LineStanding,
  leftOutStep,
  lineStanding,
  openBatchHold,
  openBatchState,
} from "@shared/batchStanding";
import { redChecks } from "@shared/checkNames";

/**
 * What the Batches panel shows, as an agent reads it with `tasks` and `batches` (docs/forge.md,
 * "The Batches panel"): one line per fact, from the panel's own `batches.list` answer and board
 * rows, through the shared rules the panel's copies are held to (`batchStanding.ts`). Nothing
 * here works a state out again.
 */

/** One line of the read, under its project and its part of that project's batches. */
export type BatchLine = { project: string; part: string; text: string };

type Open = NonNullable<BatchesRepoView["open"]>;
type Named = { taskId: string; key: string | null; title: string };

/** How the read names and marks words that are not the app's own. */
export type BatchLineWords = {
  /** A title, marked when an unsafe data reader wrote it. */
  title: (task: { taskId: string; title: string }) => string;
  /** Words of the place a project lives, fenced as data. */
  host: (repoId: string, words: string) => string;
  /** A project as its heading names it. */
  project: (repo: BatchesRepoView) => string;
};

/** Narrows the read to what names one task. */
export type BatchLinesTask = { id: string; key: string };

const oneLine = (words: string) => words.replace(/\s+/g, " ").trim();
const when = (at: number) => new Date(at).toISOString();
const listed = (words: readonly string[]) => words.map(oneLine).join(", ");

/** The read's lines for these projects, in the panel's order. */
export function batchLines(
  view: BatchesView,
  rows: readonly BatchHoldRow[] | null,
  words: BatchLineWords,
  task?: BatchLinesTask,
): BatchLine[] {
  return view.repos.flatMap((repo) => {
    const project = words.project(repo);
    const parts = repoParts(repo, rows, words, task);
    const found = parts.flatMap(({ part, lines }) =>
      lines.map((text) => ({ project, part, text })),
    );
    if (found.length > 0 || task) return found;
    return [
      {
        project,
        part: "",
        text: "Nothing is in line, no batch is open, no change is left out and none ended in the last day.",
      },
    ];
  });
}

function repoParts(
  repo: BatchesRepoView,
  rows: readonly BatchHoldRow[] | null,
  words: BatchLineWords,
  task: BatchLinesTask | undefined,
): { part: string; lines: string[] }[] {
  const named = (entry: Named) => {
    const title = oneLine(words.title(entry));
    return entry.key ? `${entry.key} · ${title}` : title;
  };
  const name = (entry: Named) => entry.key ?? oneLine(words.title(entry));
  const reason = (said: string) => markedReason(repo, said, words);
  const mine = (entry: { taskId: string }) => !task || entry.taskId === task.id;
  const line = repo.line.filter(mine);
  const leftOut = repo.leftOut.filter(mine);
  const finished = repo.finished.filter((batch) => batch.members.some(mine) || !task);
  const { open } = repo;
  const openMine = open && (!task || openNames(open, task.id));
  const notes = task ? [] : lineNotes(repo, words);
  const shows =
    line.length + leftOut.length + finished.length + notes.length > 0 || Boolean(openMine);
  if (!shows) return [];
  const none = (lines: string[], empty: string) => (lines.length > 0 || task ? lines : [empty]);
  return [
    {
      part: `In line, in the order they join (${repo.line.length})`,
      lines: none(
        [
          ...notes,
          ...line.map((change) => {
            const { standing, joins } = lineStanding(repo, change);
            const joining = joinsWords(joins);
            return `${change.key ?? "no key"}: ${standingWords(standing, reason)}${joining ? `; joins ${joining}` : ""} · ${oneLine(words.title(change))}`;
          }),
        ],
        "No change waits in line.",
      ),
    },
    {
      part: open
        ? `Open batch${open.number === null ? "" : ` #${open.number}`} (${open.members.length} change${open.members.length === 1 ? "" : "s"})`
        : "Open batch",
      lines: openMine
        ? openLines(repo, open, rows, words, name, named)
        : none([], "No batch is open."),
    },
    {
      part: `Left out of a batch (${repo.leftOut.length})`,
      lines: none(
        leftOut.map((entry) => {
          const why = reason(entry.reason).replace(/\.$/, "");
          const after = entry.aheadKey ? ` (after ${entry.aheadKey})` : "";
          const next = leftOutWords(leftOutStep(entry, rows), entry, name);
          return `${entry.key ?? "no key"}: ${why}${after}. Next: ${next} · ${oneLine(words.title(entry))}`;
        }),
        "No change is left out.",
      ),
    },
    {
      part: `Ended in the last day (${repo.finished.length})`,
      lines: none(
        finished.map((batch) => {
          const outcome =
            batch.outcome === "merged" ? "merged" : batch.stopped ? "stopped" : "closed unmerged";
          const holds =
            batch.holds > 0 ? `, held ${batch.holds === 1 ? "once" : `${batch.holds} times`}` : "";
          return `#${batch.number} ${outcome} ${when(batch.ended)}, formed ${when(batch.formed)}${holds}: ${batch.members.map(name).join(", ")}`;
        }),
        "No batch ended in the last day.",
      ),
    },
  ];
}

/**
 * A left-out or refused reason quotes other changes' titles, so a title marked elsewhere in the
 * read is marked in the reason too.
 */
function markedReason(repo: BatchesRepoView, said: string, words: BatchLineWords): string {
  const open = repo.open;
  const tasks = [...repo.line, ...(open?.members ?? []), ...repo.leftOut];
  let marked = said;
  for (const title of new Set(tasks.map((entry) => entry.title).filter(Boolean))) {
    const own = tasks.find((entry) => entry.title === title && words.title(entry) !== title);
    if (own) marked = marked.split(title).join(words.title(own));
  }
  return oneLine(marked);
}

/** Whether the open batch names this task: a change, its hold's repair or review, a fix or a wait. */
function openNames(open: Open, taskId: string): boolean {
  return [
    ...open.members,
    ...(open.waits ?? []),
    open.repair,
    open.repair?.review,
    open.checkingFix,
    open.fixRun,
  ].some((entry) => entry?.taskId === taskId);
}

/** What holds or explains the whole line, before its changes. */
function lineNotes(repo: BatchesRepoView, words: BatchLineWords): string[] {
  const notes: string[] = [];
  if (repo.paused != null) notes.push(`New batches are paused since ${when(repo.paused)}.`);
  if (repo.starting !== undefined)
    notes.push(`Start now was asked ${when(repo.starting)}; its batch has not opened yet.`);
  if (repo.startFailed)
    // A saved reason does not say whether the app or the host wrote it, so it is fenced either way.
    notes.push(
      `The last Start now started no batch, ${when(repo.startFailed.at)}: ${words.host(repo.repoId, oneLine(repo.startFailed.reason))}`,
    );
  if (repo.line.length === 0) return notes;
  if (repo.practiceOnTrial)
    notes.push("How each change stands was tried on the held batch's early run with its fix.");
  else if (repo.practiceOnHeld)
    notes.push("How each change stands was tried on the held batch's version.");
  if (repo.practiceAt !== undefined)
    notes.push(`How each change stands was last checked ${when(repo.practiceAt)}.`);
  return notes;
}

function standingWords(standing: LineStanding, reason: (said: string) => string): string {
  switch (standing.kind) {
    case "fix":
      return "the held batch's declared fix";
    case "fits":
      return "fits";
    case "rebuilding":
      return standing.ahead ? `being rebuilt, clashed with ${standing.ahead}` : "being rebuilt";
    case "waiting-repair":
      return `waits for ${standing.ahead ? `${standing.ahead}'s` : "an earlier"} repair`;
    case "waits-for":
      return `waits for ${standing.key}`;
    case "clashes":
      return `clashes on batch #${standing.number}'s early run with its fix`;
    case "clashes-change":
      return `clashes with ${standing.key}, and no one rebuilds it yet`;
    case "clashes-branch":
      return `clashes with ${oneLine(standing.branch)}, and no one rebuilds it yet`;
    case "moved":
      return "changed since its approval";
    case "refused":
      return `can't join as approved: ${reason(standing.reason)}`;
    case "trying":
      return "being tried now";
    case "waits-batch":
      return `waits for batch #${standing.number}${standing.held ? "'s repair" : " to combine again"}`;
    case "unchecked":
      return "not checked yet";
  }
}

function joinsWords(joins: LineJoins): string {
  switch (joins.kind) {
    case "behind":
      return `right behind ${joins.key}`;
    case "after-batch":
      return `after batch #${joins.number}`;
    case "at":
      return `the batch that may form from ${when(joins.at)}`;
    case "paused":
      return "once batches start or resume";
    case "next":
      return "the next batch";
    case "held":
      return "the held batch";
    case "checked":
      return "once checked";
    case "rebuilt":
      return "once rebuilt";
    case "approved":
      return "once approved again";
    case "none":
      return "";
  }
}

function openLines(
  repo: BatchesRepoView,
  open: Open,
  rows: readonly BatchHoldRow[] | null,
  words: BatchLineWords,
  name: (entry: Named) => string,
  named: (entry: Named) => string,
): string[] {
  const host = (said: string) => words.host(repo.repoId, oneLine(said));
  const run = fixRunOf(open);
  const hold = openBatchHold(open, rows);
  const lines = [stateWords(open, host)];
  if (hold) lines.push(`Who has it: ${holdWords(hold, open, run?.phase, name)}`);
  if (open.waits?.length)
    lines.push(
      `Ready to merge, it waits for a crewmate to answer the captain's newer words: ${open.waits.map((wait) => `${name(wait)} since ${when(wait.since)}`).join(", ")}`,
    );
  lines.push(checksWords(open));
  if (open.repair) {
    const { repair } = open;
    const review = repair.review ? `; ${name(repair.review)} reviews it` : "";
    lines.push(
      `Repair${repair.own ? ", the change's own crewmate" : ""}: ${named(repair)}${review}`,
    );
  }
  if (open.fixKeys.length > 0)
    lines.push(
      `Declared fix: ${open.fixKeys.join(", ")}${open.fixJoins ? ", which joins at the next pass" : ""}`,
    );
  if (run)
    lines.push(
      `Checks with fix ${name(run.fix)} before its approval: ${PHASE_WORDS[run.phase]}${run.since === null ? "" : `, since ${when(run.since)}`}`,
    );
  if (open.passed)
    lines.push(
      `A rerun is declared to have passed: ${listed(open.passedChecks ?? open.hold?.checks ?? [])}`,
    );
  lines.push(`Changes: ${open.members.map(name).join(", ")}`);
  if (open.url) lines.push(`Pull request: ${open.url}`);
  return lines;
}

const PHASE_WORDS: Record<FixRunPhase, string> = {
  running: "running",
  "running-failed": "running, some already failed",
  failed: "failed",
  passed: "passed",
};

function stateWords(open: Open, host: (said: string) => string): string {
  const { hold } = open;
  if (hold) {
    const since = `Held since ${when(hold.at)}: `;
    if (hold.reason === "rules") return `${since}the project's branch rules refuse the merge.`;
    if (hold.reason === "merge-way")
      return hold.unconfirmed
        ? `${since}the merge was not confirmed where the project lives, and the pull request is still open.`
        : hold.detail
          ? `${since}the merge was refused: ${host(hold.detail)}`
          : `${since}the project's merge settings refuse this way to merge.`;
    const { failed, cancelled, unknown, first } = redChecks(
      hold.checks,
      hold.cancelled,
      hold.firstFailed,
    );
    const said = [
      failed.length > 0 ? `failed ${listed(failed)}` : "",
      cancelled.length > 0 ? `cancelled ${listed(cancelled)}` : "",
      listed(unknown),
    ].filter(Boolean);
    const led = first && failed.length > 1 ? `; ${oneLine(first)} failed first` : "";
    return `${since}checks did not pass${said.length > 0 ? ` (${said.join("; ")}${led})` : ""}.`;
  }
  switch (openBatchState(open)) {
    case "queued":
      return "Passed its checks and waits in the project's merge queue.";
    case "combining":
      return "Its changes are being combined again on the newest main branch.";
    case "opening":
      return "Its pull request is being opened.";
    default: {
      const { merging } = open;
      if (!merging) return `Checking since ${when(open.since)}.`;
      const failing =
        merging.tries > 0
          ? `; ${merging.tries} merge${merging.tries === 1 ? "" : "s"} failed${merging.said ? `, last: ${host(merging.said)}` : ""}`
          : "";
      return `Checks passed; merging since ${when(merging.since)}${failing}`;
    }
  }
}

function checksWords(open: Open): string {
  const { checks } = open;
  if (!checks) return "Checks: not read yet.";
  const failed = checks.failedNames.length > 0 ? ` (${listed(checks.failedNames)})` : "";
  const queued = checks.queued
    ? ` (${checks.queued} not started${checks.queuedSince === undefined ? "" : ` since ${when(checks.queuedSince)}`})`
    : "";
  const counts = [
    `${checks.passed} passed`,
    `${checks.failed} ${checks.cancelled === undefined ? "did not pass" : "failed"}${failed}`,
    ...(checks.cancelled ? [`${checks.cancelled} cancelled`] : []),
    `${checks.running} running${queued}`,
  ];
  const elsewhere =
    open.head && checks.head !== open.head ? `, at ${checks.head.slice(0, 12)}` : "";
  return `Checks read ${when(checks.at)}${elsewhere}: ${counts.join(", ")}`;
}

function holdWords(
  hold: BatchHoldState,
  open: Open,
  phase: FixRunPhase | undefined,
  name: (entry: Named) => string,
): string {
  const repair = open.repair ? name(open.repair) : "";
  switch (hold) {
    case "repairing":
      return `${repair} is fixing the failed checks.`;
    case "own":
      return `${repair} is fixing its own change.`;
    case "fixing":
      return `${repair} made a fix; ${phase ? `the checks with it: ${PHASE_WORDS[phase]}` : "it joins this batch and the checks run again"}.`;
    case "sent-back":
      return `${repair} took out the changes that failed and is fixing the rest.`;
    case "passed":
      return (open.checks?.running ?? 0) > 0
        ? "The failed checks passed when run again; it merges once the others pass."
        : "The failed checks passed when run again; it merges on the app's next look.";
    case "approve":
      return `the captain: ${repair}'s fix waits for their approval on its card.`;
    case "card":
      return `the captain: ${repair} needs their answer on its card.`;
    case "setting":
      return "the captain: a merge setting, a refused merge or one the host never confirmed needs their answer.";
    case "rule":
      return "a rule where the project lives, such as a required review.";
    case "none":
      return "no one is fixing it.";
    case "stalled":
      return `no one is moving it: ${repair} stopped and no checks are running.`;
  }
}

function leftOutWords(
  next: LeftOutNext,
  entry: BatchesRepoView["leftOut"][number],
  name: (entry: Named) => string,
): string {
  switch (next) {
    case "merge":
      return "waits for the captain's merge on its card.";
    case "answer":
      return "waits for the captain's answer on its card.";
    case "rejoins":
      return "its approval carries to its new version; it rejoins the line once its checks pass.";
    case "rebuilding":
      return "its crewmate is rebuilding it.";
    case "review":
      return `${entry.review ? name(entry.review) : "a review"} is reviewing its new version.`;
    case "checks":
      return "its crewmate is waiting for its checks.";
    case "after":
      return `waits until ${entry.aheadKey} merges or leaves its batch.`;
    case "alone":
      return "its approval merges it on its own, outside any batch.";
    case "idle":
      return "its crewmate has it but is not working on it now.";
    case "none":
      return "no one is working on it.";
  }
}
