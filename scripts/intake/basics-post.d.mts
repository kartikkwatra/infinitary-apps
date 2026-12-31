import type { Basic } from "./outside.mjs";
import type { TurnItem } from "./turn-facts.mjs";
/** What one version lacks, by kind. */
export type Missing = {
  conflict?: { files: string[] };
  size?: { lines: number };
  /** No problem named means the change adds no note at all. */
  releaseNote?: { problems: string[] };
  languages?: { problems: string[] };
  commits?: { shas: string[] };
  /** `organization`: an organization owns the copy, where GitHub offers no such switch. */
  maintainerEdits?: { organization: boolean };
};
export type Finding = {
  number: number;
  head: string;
  /** Whether its author could be asked when it was read. */
  askable: boolean;
  missing: Missing;
};
export type Findings = {
  readAt: string;
  /** The commit of main they were compared with. */
  main: string;
  pulls: Finding[];
  /** The versions a review may read as they stand. */
  ready: { number: number; head: string }[];
  /** The pull requests that could not be read. */
  failed: number[];
};
/** One open outside pull request as scripts/intake/basics.ts takes it. */
export type SavedPull = {
  number: number;
  head: string;
  /** The lines GitHub counts, generated files and translations included. */
  lines: number;
  /** Commits whose author GitHub links to no account. */
  unlinked: string[];
  maintainerEdits: boolean;
  forkOwner: string | null;
  /** Whether its author answered a request about its commits' account, so they are asked for nothing more. */
  commitsSettled: boolean;
  /** Whether a review asked for changes since it was accepted, so its size is the next review's to judge. */
  sizeSettled: boolean;
  /** Whether a review may read it once it lacks no basic. */
  reviewable: boolean;
  /** Whether its author may be asked for what it lacks. */
  askable: boolean;
};
export type AskFacts = {
  on: boolean;
  open: boolean;
  toMain?: boolean;
  /** Whether the copy of the project it comes from still exists. */
  reachable?: boolean;
  accepted?: boolean;
  draft?: boolean;
  sameVersion?: boolean;
  ours?: boolean;
  answeredHere?: boolean;
  said?: boolean;
  crewUpdate?: boolean;
  approved?: boolean;
  lacks?: boolean;
};
type Core = {
  info(text: string): void;
  setFailed(why: string): void;
  summary: { addRaw(text: string): unknown; write(): Promise<unknown> };
};
export const MOST_COMMENTS: number;
export function basicsComment(ask: {
  head: string;
  missing: Missing;
  project: string;
  passed?: boolean;
  unanswered?: boolean;
}): string;
export function askFacts(read: { on: boolean; item: TurnItem | null; head: string; missing: Missing; now: number }): AskFacts;
export function askVerdict(facts: AskFacts): string | null;
export function basicsPulls(script: {
  github: unknown;
  context: unknown;
  core: Core;
  crewmateLine?: string;
  now?: () => number;
}): Promise<{ readAt: string; pulls: SavedPull[] }>;
export function readFindings(text: string): Finding[];
export function postBasics(script: {
  github: unknown;
  context: unknown;
  core: Core;
  findings: readonly Finding[];
  dryRun?: boolean;
  crewmateLine?: string;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
}): Promise<{ asked: number[]; passedOver: { number: number; why: string }[]; failed: number[]; left: number }>;
export type { Basic };
