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
  pulls?: { number: number; head?: { sha?: string }; head_sha?: string }[];
  pushes?: { head_sha: string; created_at: string }[];
  /** How many items each saved page holds, by file name; a saved permission counts 1. */
  pages?: Record<string, number>;
};
export type GithubRead = { file: string; path: string; fields: string[] };
export type OwedItems = {
  since: string | null;
  listed: number;
  noReply: number;
  batches: number[][];
  skipped: { waitingOnAuthor: number; canWrite: number; automation: number; inFlight: number; unchanged: number };
  acts: Record<number, string | null>;
};
export function loginsToRead(saved: Saved): string[];
export function owedItems(input: Saved & { since?: string | null; inFlight?: number[]; batchSize?: number }): OwedItems;
export function parseSaved(text: string, file?: string): unknown;
export function readSaved(dir: string, refused?: { file: string; reason: string }[]): Required<Saved>;
export function readsToSave(
  saved: Saved,
  options: { repo: string; since?: string | null; now?: number; pageSize?: number },
): GithubRead[];
export function previousRound(value: string): string | null | undefined;
