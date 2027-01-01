import { KEY_FORMATS } from "./keyFormats.ts";
import { AFTER_CODE } from "./writtenCodes.ts";

/** The private details the screen hides, as patterns alone, which a card's page carries too, apart from every other reading of private details (privateDetails.ts). */

export const LETTER = String.raw`\p{L}\p{N}`;
/** The characters of an email's name, before its @. */
export const EMAIL_NAME = `[${LETTER}._%+-]`;

/**
 * A pattern read the way `findAll` reads one, from each place in turn, that reads a whole run of characters, such as
 * an email's name up to its @: from `starts`, the places where `pattern` may begin, it reads as far as `reach` goes.
 * Where it finds nothing it finds nothing from any later place `reach` covers, since that place reads part of the
 * same run, so the search goes on after the run. The finds are `findAll`'s; read from every place, a run of n
 * characters with no match, such as a long word of encoded text, takes time that grows with n squared.
 */
export type RunPattern = { pattern: RegExp; starts: RegExp; reach: RegExp };

export const runPattern = (pattern: string, starts: string, reach: string): RunPattern => ({
  pattern: new RegExp(pattern, "uy"),
  starts: new RegExp(starts, "gu"),
  reach: new RegExp(reach, "uy"),
});

// An octet may carry leading zeros (`192.168.01.20`), as people and some tools write it.
const OCTET = String.raw`(?:25[0-5]|2[0-4]\d|[01]?\d?\d)`;

// An IPv6 address stands apart from words: no letter, digit or underscore touches it, so code such as `std::fs` or a
// style rule's `a::before` is never one. One colon after a word may lead it, as in `addr:fe80::1`; two never do.
const V6_BEFORE = String.raw`(?:(?<![\p{L}\p{N}_:])|(?<=[\p{L}\p{N}_]:)|${AFTER_CODE})`;

// A colon may end the sentence's clause after one ("answered on fe80::1: done"), never continue its groups.
const V6_AFTER = String.raw`(?![\p{L}\p{N}_]|:[\p{L}\p{N}_:])`;

/** IPv6 groups on either side of the `::` that leaves an address's zeros out. */
const V6_GROUPS = "[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*";
const V6_SHORT = `${V6_BEFORE}${V6_GROUPS}::(?:${V6_GROUPS})?${V6_AFTER}`;
/** Network addresses written as numbers in full: IPv4 and IPv6 with all eight groups (IPv6 written short: `V6_SHORT`). */
export const WHOLE_ADDRESSES = [
  // No computer has an address under 0. but `0.0.0.0`, so `0.8.21.1` is a version: a fork's build of 0.8.21.
  new RegExp(
    String.raw`(?<![\d.])(?!0\.(?!0\.0\.0(?!\d)))${OCTET}(?:\.${OCTET}){3}(?![\d.]*\d)`,
    "gu",
  ),
  new RegExp(`${V6_BEFORE}(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}${V6_AFTER}`, "gu"),
];
/** An IPv6 address may begin after a colon that follows a word (`addr:fe80::1`), so after each of its groups too. */
export const V6_SHORT_RUNS = /* @__PURE__ */ runPattern(
  V6_SHORT,
  `${V6_BEFORE}(?=[0-9A-Fa-f])`,
  V6_GROUPS,
);

// The name ends where no letter, hyphen or further label follows; a sentence's period may.
export const LOCAL_SUFFIX = String.raw`\.(?:local|lan|internal|home\.arpa)(?![${LETTER}-]|\.[${LETTER}])`;

/**
 * An email whose domain is no local network's name: `sam@studio-mac.local` is a user name on a computer, which the
 * screen leaves drawn (`SSH_ADDRESS`).
 */
const SCREEN_EMAIL = String.raw`${EMAIL_NAME}+@(?![${LETTER}.-]*${LOCAL_SUFFIX})[${LETTER}.-]+\.\p{L}{2,}`;
export const SCREEN_EMAIL_RUNS = /* @__PURE__ */ runPattern(
  SCREEN_EMAIL,
  `(?=${EMAIL_NAME})`,
  `${EMAIL_NAME}+`,
);

/**
 * The kinds the screen hides (the captain's answer on what counts: "only information that when exposed can be used
 * to affect the user. like email, ip address, keys etc."): names, computer names, user names and folder paths stay
 * drawn, as does a network address by its local name.
 */
export type OnScreenKind = "email" | "address" | "key";

/**
 * The patterns the screen hides, as `onScreenDetails` reads them, finds that overlap hidden as one; a card's page reads
 * the same sources in its bridge (`FRAME_PRIVATE_SCRIPT`). Paths are not among them,
 * so an email or a key inside a path is hidden while the rest of the path stays drawn. A pattern with `runs` is read
 * run by run (`findRuns`), as a long word of encoded text would otherwise take seconds; the others are read from every
 * place.
 */
export const ON_SCREEN_PATTERNS: ReadonlyArray<{
  kind: OnScreenKind;
  pattern: RegExp;
  runs?: RunPattern;
}> = [
  ...Object.values(KEY_FORMATS).map((pattern) => ({ kind: "key" as const, pattern })),
  { kind: "email", pattern: SCREEN_EMAIL_RUNS.pattern, runs: SCREEN_EMAIL_RUNS },
  ...WHOLE_ADDRESSES.map((pattern) => ({ kind: "address" as const, pattern })),
  { kind: "address", pattern: V6_SHORT_RUNS.pattern, runs: V6_SHORT_RUNS },
];

/**
 * Whether `text` may hold a detail the screen hides: every on-screen pattern needs one of these, so text without
 * any is skipped unread, which keeps a long page's pass short. A test plants a sample of every `KEY_FORMATS` name
 * and every other on-screen kind to hold it to `ON_SCREEN_PATTERNS`.
 */
export const ON_SCREEN_HINT =
  /@|\d\.\d|[0-9A-Fa-f]:[0-9A-Fa-f:]|sk-|xai-|gh[opusr]_|github_pat_|glpat-|ATATT|-----BEGIN|AKIA|xox[abprs]-|GOCSPX-|AIza/;
