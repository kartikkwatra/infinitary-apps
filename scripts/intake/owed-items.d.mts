export const BATCH_SIZE: number;
export const PAGE_SIZE: number;
export type SavedItem = {
  number: number;
  created_at: string;
  updated_at?: string;
  closed_at?: string;
  comments?: number;
  user?: { login?: string; type?: string };
  author_association?: string;
  labels?: ({ name: string } | string)[];
  pull_request?: { url?: string };
};
export type SavedComment = {
  id?: number;
  /** A reply GitHub's side of intake posted, which counts as the crew's. */
  crewReply?: boolean;
  issue_url?: string;
  issue?: number;
  user?: { login?: string; type?: string };
  author_association?: string;
  created_at: string;
};
export type Saved = {
  open?: SavedItem[];
  closed?: SavedItem[];
  comments?: SavedComment[];
  permissions?: Record<string, string>;
  pulls?: { number: number; head?: { sha?: string }; head_sha?: string; base?: { ref?: string }; base_ref?: string }[];
  pushes?: { head_sha: string; created_at: string }[];
  /** How many items each saved page holds, by file name; a saved permission counts 1. */
  pages?: Record<string, number>;
  /** GitHub's newest hand-off: its run, its artifact and the artifact's index; null where it holds none. */
  handoff?: { run?: number | null; artifact?: number | null; index?: HandoffIndexItem[] | null };
};
export type HandoffIndexItem = { number: number; actAt: string | null; file: string | null };
/** A read of GitHub by its path and fields, or a whole command. */
export type GithubRead = { file: string; path: string; fields: string[] } | { file: string; command: string };
/** What only a local round knows, which shares the open issues with GitHub's side. */
export type LocalSide = { now: number; sends: boolean; news?: { number: number; at: string }[]; waiting?: number[] };
export type OwedItems = {
  since: string | null;
  listed: number;
  noReply: number;
  batches: number[][];
  skipped: { registry: number; waitingOnAuthor: number; canWrite: number; automation: number; inFlight: number; unchanged: number; onGitHub?: number };
  /** The listed items with no crew reply. */
  fresh: number[];
  acts: Record<number, string | null>;
};
export function loginsToRead(saved: Saved): string[];
export function owedItems(input: Saved & { since?: string | null; inFlight?: number[]; local?: LocalSide | null; batchSize?: number }): OwedItems;
export function splitDigests<T extends Pick<OwedItems, "batches" | "acts">>(
  listing: T,
  handoff: { run?: number | null; artifact?: number | null; items: HandoffIndexItem[] } | null,
  batchSize?: number,
): T & { digests: { run: number; artifact: number; file: string; items: number[] }[] };
export function botCommentsToRead(saved: Saved): number[];
export function parseSaved(text: string, file?: string): unknown;
export function readSaved(dir: string, refused?: { file: string; reason: string }[]): Required<Saved>;
export function readsToSave(
  saved: Saved,
  options: { repo: string; since?: string | null; now?: number; pageSize?: number; handoff?: boolean },
): GithubRead[];
export function previousRound(value: string): string | null | undefined;
