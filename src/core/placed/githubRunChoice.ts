import type { DecisionQuestion, DecisionState } from "@shared/decisions";

/**
 * The GitHub question (docs/decision-models.md, "The uses"): whether a listed
 * test run still waiting in line would finish sooner on GitHub. The facts are
 * a test's name and numbers; no command or code is in them.
 */

export const GITHUB_RUN_QUESTION_VERSION = "gh1";

export type GithubRunFacts = {
  test: string;
  minutesWaited: number;
  runsAhead: number;
  /** How much longer runs that had waited this long went on waiting; unknown with too few. */
  expectedFurtherWaitMinutes?: number;
  usualMinutesHere?: number;
  /** From dispatch to a finished result, waiting for GitHub's machine included. */
  usualMinutesOnGithub?: number;
  githubMinutesLeft: number;
};

const UNKNOWN = "unknown";

export function githubRunState(facts: GithubRunFacts): DecisionState {
  const minutes = (value: number | undefined) =>
    value === undefined ? UNKNOWN : String(Math.round(value * 10) / 10);
  // i18n-exempt: served only to the decision model, never shown to a person
  return {
    facts: {
      test: facts.test,
      minutes_waited_in_line: minutes(facts.minutesWaited),
      runs_ahead_in_line: String(facts.runsAhead),
      expected_further_wait_here_minutes: minutes(facts.expectedFurtherWaitMinutes),
      usual_run_minutes_here: minutes(facts.usualMinutesHere),
      usual_minutes_on_github_to_result: minutes(facts.usualMinutesOnGithub),
      github_minutes_left_this_month: String(Math.floor(facts.githubMinutesLeft)),
    },
  };
}

export function githubRunQuestion(): DecisionQuestion {
  // i18n-exempt: served only to the decision model, never shown to a person
  return {
    type: "choice",
    version: GITHUB_RUN_QUESTION_VERSION,
    instructions: [
      "A test run is waiting in line for processors and memory on the person's computer. It can keep waiting there, or run now on a GitHub machine, which spends some of a monthly allowance of minutes.",
      "Answer where its result would come back sooner. Waiting here takes the further wait plus the run here. GitHub takes the usual minutes to a result, about 5 when unknown.",
    ].join("\n"),
    criteria: {
      github: "GitHub returns the result clearly sooner than waiting here.",
      local: "Waiting here returns the result sooner, or about as soon.",
      unsure: "The facts given do not make the answer clear.",
    },
    abstain: "unsure",
  };
}

/** The fewest earlier waits that say how long this one may still take. */
const ENOUGH_WAITS = 3;

/**
 * The median further wait, in minutes, of earlier runs in the line's journal
 * that had already waited `waitedMs` before they started.
 */
export function expectedFurtherWaitMinutes(journal: string, waitedMs: number): number | undefined {
  const joined = new Map<string, number>();
  const further: number[] = [];
  for (const line of journal.split("\n")) {
    let entry: { event?: unknown; hold?: unknown; at?: unknown };
    try {
      entry = JSON.parse(line) as typeof entry;
    } catch {
      continue;
    }
    const at = typeof entry.at === "string" ? Date.parse(entry.at) : Number.NaN;
    if (typeof entry.hold !== "string" || !Number.isFinite(at)) continue;
    if (entry.event === "wait") joined.set(entry.hold, at);
    const since = joined.get(entry.hold);
    if (entry.event !== "admit" || since === undefined) continue;
    joined.delete(entry.hold);
    if (at - since > waitedMs) further.push(at - since - waitedMs);
  }
  if (further.length < ENOUGH_WAITS) return undefined;
  further.sort((a, b) => a - b);
  return (further[Math.floor(further.length / 2)] ?? 0) / 60_000;
}
