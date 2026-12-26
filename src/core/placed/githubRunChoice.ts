import type { DecisionQuestion, DecisionState } from "@shared/decisions";

/**
 * The questions about a run still waiting in line (docs/decision-models.md,
 * "The uses"): whether its turn here is soon while another of the person's
 * computers is free, and whether it would finish sooner on GitHub. The facts
 * are numbers; no command or code is in them.
 */

export const GITHUB_RUN_QUESTION_VERSION = "gh2";

export type GithubRunFacts = {
  minutesWaited: number;
  runsAhead: number;
  /** How much longer runs that had waited this long went on waiting; unknown with too few. */
  expectedFurtherWaitMinutes?: number;
  usualMinutesHere?: number;
  /** From dispatch to a finished result, the machine's start included. */
  usualMinutesOnGithub?: number;
  githubCoreHoursLeft: number;
  machineCores: number;
};

const UNKNOWN = "unknown";

const minutes = (value: number | undefined) =>
  value === undefined ? UNKNOWN : String(Math.round(value * 10) / 10);

/** What both questions read of the wait here. */
// i18n-exempt: served only to the decision model, never shown to a person
const waitFacts = (
  facts: Pick<
    GithubRunFacts,
    "minutesWaited" | "runsAhead" | "expectedFurtherWaitMinutes" | "usualMinutesHere"
  >,
) => ({
  minutes_waited_in_line: minutes(facts.minutesWaited),
  runs_ahead_in_line: String(facts.runsAhead),
  expected_further_wait_here_minutes: minutes(facts.expectedFurtherWaitMinutes),
  usual_run_minutes_here: minutes(facts.usualMinutesHere),
});

export function githubRunState(facts: GithubRunFacts): DecisionState {
  // i18n-exempt: served only to the decision model, never shown to a person
  return {
    facts: {
      ...waitFacts(facts),
      usual_minutes_on_github_to_result: minutes(facts.usualMinutesOnGithub),
      github_machine_processors: String(facts.machineCores),
      github_core_hours_left_this_month: String(Math.floor(facts.githubCoreHoursLeft)),
    },
  };
}

export function githubRunQuestion(): DecisionQuestion {
  // i18n-exempt: served only to the decision model, never shown to a person
  return {
    type: "choice",
    version: GITHUB_RUN_QUESTION_VERSION,
    instructions: [
      "A build or test run is waiting in line for processors and memory on the person's computer. It can keep waiting there, or run now on a GitHub machine, which spends some of a monthly free allowance of core-hours.",
      "Answer where its result would come back sooner. Waiting here takes the further wait plus the run here. GitHub takes the usual minutes to a result, about 6 when unknown.",
    ].join("\n"),
    criteria: {
      github: "GitHub returns the result clearly sooner than waiting here.",
      local: "Waiting here returns the result sooner, or about as soon.",
      unsure: "The facts given do not make the answer clear.",
    },
    abstain: "unsure",
  };
}

/** The version of the question about one of the person's own computers. */
export const OWN_RUN_QUESTION_VERSION = "ow1";

/** What the question about another of the person's own computers reads. */
export type OwnRunFacts = Pick<
  GithubRunFacts,
  "minutesWaited" | "runsAhead" | "expectedFurtherWaitMinutes" | "usualMinutesHere"
> & {
  /** From dispatch to a finished result there. */
  usualMinutesThere?: number;
  processorsThere: number;
};

export function ownRunState(facts: OwnRunFacts): DecisionState {
  // i18n-exempt: served only to the decision model, never shown to a person
  return {
    facts: {
      ...waitFacts(facts),
      usual_minutes_on_other_computer_to_result: minutes(facts.usualMinutesThere),
      other_computer_processors: String(facts.processorsThere),
    },
  };
}

/** Whether a waiting run's turn is soon, or it goes to a free computer of the person's own. */
export function ownRunQuestion(): DecisionQuestion {
  // i18n-exempt: served only to the decision model, never shown to a person
  return {
    type: "choice",
    version: OWN_RUN_QUESTION_VERSION,
    instructions: [
      "A build or test run is waiting in line for processors and memory on the person's computer. Another computer of theirs is free and could run it now, at no cost.",
      "Answer whether its turn here is likely soon. Its turn is likely soon when the further wait is a few minutes at most. When that wait is unknown, judge by how long it has waited and the runs ahead: none ahead does not mean soon, since it waits for running work to end.",
      "Going there adds about 3 minutes to copy files and set up when the usual minutes there are unknown.",
    ].join("\n"),
    criteria: {
      other: "Its turn here is not likely soon, and the other computer returns the result sooner.",
      local: "Its turn here is likely soon, or waiting here returns the result about as soon.",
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
