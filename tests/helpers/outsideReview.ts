/**
 * One outside pull request as GitHub's review reads it, and both readers' answers, for
 * tests/outside-review*.test.ts. The change is the one #2160 made: a shorter wait before an idle
 * reader closes, in one file, with its test.
 */

import { decide, type Review, type Second } from "../../scripts/intake/review/decide";
import type { Facts } from "../../scripts/intake/review/material";

export const HEAD = "b".repeat(40);
export const FILE = "src/core/reader.ts";
export const REQUEST_URL =
  "https://github.com/infinitary-labs/infinitary-apps/pull/50#issuecomment-100";

/** A first look at an accepted pull request with nothing asked before. */
export const facts = (more: Partial<Facts> = {}): Facts => ({
  number: 50,
  head: HEAD,
  key: `${HEAD}:1798214400000`,
  state: `${HEAD} 1798214400000`,
  kind: "first",
  accepted: true,
  author: "octo-contributor",
  open: [],
  asked: 0,
  agreedIssues: [],
  lines: { [FILE]: [[30, 52]], "tests/reader.test.ts": [[1, 40]] },
  fresh: null,
  inGitHub: [],
  words: [],
  ...more,
});

/** The reviewer finds nothing to change. */
export const review = (more: Partial<Review> = {}): Review => ({
  readAll: true,
  criteria: {
    strategy: "fits",
    problem: "confirmed",
    duplicate: null,
    need: { kind: "no", issue: null, where: "", why: "" },
  },
  requests: [],
  reply: null,
  findings: [],
  handOver: [],
  verdict: "pass",
  ...more,
});

/** The second reader agrees with a review that found nothing. */
export const second = (more: Partial<Second> = {}): Second => ({
  readAll: true,
  findings: [],
  requests: [],
  need: { agrees: true },
  criteria: { agrees: true },
  reply: null,
  missed: [],
  handOver: [],
  ...more,
});

export const FINDING: Review["findings"][number] = {
  file: FILE,
  line: 41,
  severity: "ordinary",
  title: "The timer outlives the reader",
  problem: "`close` returns before it clears the idle timer, so a closed reader wakes once more.",
  change: "Clear the timer first.",
};
export const HOLDS: Second["findings"][number] = { index: 0, verdict: "holds", serious: false };

/** Decides both answers in the shape each reader's prompt has it give. */
export const decideOn = (given: { facts: Facts; review: Review | null; second: Second | null }) =>
  decide({
    facts: given.facts,
    review: { review: given.review },
    second: { second: given.second },
  });
