import type { TurnItem } from "../turn-facts.mjs";
type Said = {
  id: number;
  user?: { login?: string; type?: string } | null;
  body?: string | null;
  html_url?: string;
};
export type Comment = Said & { created_at: string; updated_at?: string };
export type PullReview = Said & { submitted_at?: string | null; state?: string };
export type InlineComment = Said & { created_at: string; updated_at?: string; path?: string; line?: number | null };
export type Request = { id: string; by: "crew" | "github"; at: number; url?: string; text: string; stood: boolean };
export type Words = { id: number; where: "comment" | "review" | "inline"; at: number; text: string; path: string | null; line: number | null };
export type Thread = {
  author: string;
  open: Request[];
  asked: number;
  lastAsk: { at: number } | null;
  /** The newest version known to have been read whole. */
  lastRead: string | null;
  words: Words[];
  before: Words[];
  others: { id: number; where: string; login: string; at: number }[];
};
export type ReviewMark = { sha: string; kind: "request" | "answer" | "pass" | "accept"; asks: number; settled: string[]; stands: string[] };
export function reviewMark(mark: { sha: string; kind: ReviewMark["kind"]; asks?: number; settled?: readonly string[]; stands?: readonly string[] }): string;
export function readReview(body: string | null | undefined): ReviewMark | null;
export function showsPicture(text: string | null | undefined): boolean;
export function readThread(read: {
  pull: { user?: { login?: string } | null };
  comments: readonly Comment[];
  reviews?: readonly PullReview[];
  inline?: readonly InlineComment[];
  canWrite: ReadonlySet<string>;
  crewmateLine: string;
}): Thread;
export function stateOf(read: {
  item: TurnItem;
  comments: readonly Comment[];
  reviews: readonly PullReview[];
  inline: readonly InlineComment[];
}): string;
