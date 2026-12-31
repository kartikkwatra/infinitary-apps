/** What both rules ask of a pull request and of GitHub's machines. */
export type SharedFacts = {
  on: boolean;
  open: boolean;
  outside: boolean;
  toMain: boolean;
  accepted: boolean;
  draft: boolean;
  /** Other outside versions whose runs have not ended. */
  othersRunning: number;
  /** Whether this version was made before the check was split in two, so its one run takes up to 22 Macs. */
  whole: boolean;
  /** Whether one of the others was, or a version made then waits for a place ahead of this one. */
  wholeRunning: boolean;
  /** Whether one of those is the same author's. */
  authorRunning: boolean;
};
export type StartFacts = SharedFacts & {
  pass: "passed" | "withdrawn" | "none";
  required: boolean;
  filesComplete: boolean;
  changesGitHub: boolean;
  sharedHead: boolean;
  /** Runs waiting to be allowed on the newest version. */
  waiting: number;
  /** How its runs that take no Mac stand: some still wait for their start, run, did not all pass, or passed. */
  linux: "waiting" | "running" | "failed" | "passed";
  /** Other outside versions whose checks started in the last 24 hours. */
  startedToday: number;
};
export type RerunFacts = SharedFacts & {
  /** Whether a batch or release of the project's own is on its way or running. */
  busy: boolean;
  askedForChanges: boolean;
  unfinished: boolean;
  conclusion: string | null;
  attempt: number;
  onlyMainFails: boolean;
};
export const AT_ONCE: number;
export const AT_ONCE_WHOLE: number;
export const A_DAY: number;
export const RERUNS: number;
/** Why a version's waiting runs may not start, or null when they may. */
export function startVerdict(facts: StartFacts): string | null;
/** Why one ended run may not run its failed and cancelled jobs again, or null when it may. */
export function rerunVerdict(facts: RerunFacts): string | null;
/** Runs until nothing waits for room and no run it started is still going. */
export function startChecks(script: {
  github: unknown;
  context: unknown;
  core: {
    info(text: string): void;
    setFailed(why: string): void;
    summary: { addRaw(text: string): unknown; write(): Promise<unknown> };
  };
  pullNumber?: string;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
}): Promise<void>;
