import type { Listing } from "../../src/shared/listings.ts";
import type { GitHub } from "./github.mjs";
import type { ReviewVerdict } from "./review.mjs";

export type CheckedFacts = {
  action: string;
  head?: string;
  author?: number;
  why?: string[] | string;
  listing?: Listing;
};
type Answered = { gh: GitHub; number: number; checked: CheckedFacts; review: ReviewVerdict | null };
export function reviewsOn(gh: GitHub, day: string, now?: number): Promise<{ day: string; author: number; head: string }[]>;
export function reserve(ask: { gh: GitHub; kind: string; number: number; checked: CheckedFacts; day: string }): Promise<string>;
export function commitRegistry(
  gh: GitHub,
  commit: {
    message: string;
    parents?: string[];
    change: (at: string) => Promise<{ path: string; content?: string; sha?: string }[] | null>;
  },
): Promise<boolean>;
export function listingsAt(gh: GitHub, ref: string): Promise<Listing[]>;
export function settlePull(answer: Answered): Promise<string>;
export function settleReport(answer: Answered): Promise<string>;
