import type { Basic } from "./outside.mjs";
import type { TurnFacts } from "./whose-turn.mjs";
/** What a pull request's own scripts ask of it beside whose turn it is. */
export type PullFacts = {
  base: string;
  /** Whether its author allows edits by maintainers. */
  maintainerEdits: boolean;
  /** GitHub's kind of account that owns the copy of the project it comes from; null once that copy is gone. */
  forkOwner: string | null;
  /** Whether both required checks passed on its newest version. */
  requiredPass: boolean;
  /** Whether a review passed its newest version and nobody who can write took that back. */
  passed: boolean;
  /** The same for GitHub's own review, which starts no checks. */
  passedByGitHub: boolean;
  /** When a review last asked its author for something no later pass or mark settled, missing basics left out. */
  askedAt: number | null;
  /** Whether someone who can write approved its newest version. */
  approved: boolean;
  /** Whether the crew gave its newest version back beside a run card and no review asked for anything since. */
  givenBack: boolean;
  /** Whether a review asked for changes after the pull request was accepted, missing basics left out. */
  askedSinceAccepted: boolean;
  /** Each comment that asks about a version for missing basics or gives it back (./outside.mjs). */
  scripted: readonly { sha: string; asks: Basic[]; at: number }[];
};
export type TurnItem = { number: number; labels: string[]; head: string | null; pull?: PullFacts; facts: TurnFacts };
export type Points = { spent: number; left: number | null };
/** The reaction that sets an author's comment aside as answering nothing. */
export const SET_ASIDE: "+1";
/** The dispositions that ask a pull request's author for something. */
export const ASKS: ReadonlySet<string>;
export const PAGE: Readonly<{ issues: number; pullRequests: number }>;
export function writers(script: { github: unknown; owner: string; repo: string }): (login: string) => Promise<boolean>;
export function turnReader(script: { github: unknown; owner: string; repo: string; crewmateLine?: string }): {
  open(scope?: { pullsOnly?: boolean }): Promise<{
    items: TurnItem[];
    /** The items GitHub refused a read of. */
    failed: { number: number; why: string }[];
    points: Points;
  }>;
  one(number: number): Promise<TurnItem | null>;
};
