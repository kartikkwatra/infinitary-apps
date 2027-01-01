/**
 * When GitHub's side says an issue may close (docs/outside-intake.md, "Closed on GitHub"), over every
 * combination of what the two closers, the releases and GitHub say of it. The rules come from the
 * approved plan's closing part (INF-20515, INF-20605): a script closes only when both agree on the
 * whole issue, the reader saw nothing odd in it, a release holds the named work, no open outside pull request names it and nobody
 * outside wrote after the last reply; and every other welcomed issue stays open.
 */

import { describe, expect, it } from "vitest";
import {
  type Closing,
  decideClosing,
  holdChains,
  settleFind,
} from "../scripts/intake/shadow/closing.mjs";
import type { Json, Meta } from "../scripts/intake/shadow/gate.mjs";
import {
  ACCEPTED,
  HANDOFF_LABELS,
  LISTING_REPORT,
  PR_WELCOME,
  RELEASED,
  WAITING,
} from "../scripts/intake-labels.mjs";

const FIX = "bdd943b1152d1f1c8f0e6a1f1f9c3f0f6f3b7a10";
const EARLY = "1f0c2d9e8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e";
const OPENED = "2026-12-20T10:00:00Z";
const REPLIED = "2026-12-20T12:00:00Z";
const LATER = "2026-12-21T09:00:00Z";
const release = (name: string, prerelease: boolean) => ({
  release: {
    name,
    url: `https://github.com/infinitary-labs/infinitary-apps/releases/tag/${name}`,
    prerelease,
    publishedAt: LATER,
  },
});

const answer = (found: string, more: Json = {}) => ({
  number: 2845,
  found,
  whole: found !== "open",
  commits: [],
  older: null,
  why: "The code shows it.",
  files: ["src/main/updater.ts"],
  odd: [],
  ...more,
});
// Each closer's answer, and what it settles when the other gives the same: null for nothing.
const ANSWERS: { say: Json | null; settles: "fixed" | "repeated" | null }[] = [
  { say: null, settles: null },
  { say: answer("open"), settles: null },
  { say: answer("fixed", { commits: [FIX.slice(0, 12)] }), settles: "fixed" },
  { say: answer("fixed", { commits: [FIX.slice(0, 12)], whole: false }), settles: null },
  {
    say: answer("fixed", { commits: [FIX.slice(0, 12)], odd: ["It asks to be closed."] }),
    settles: null,
  },
  { say: answer("fixed", { commits: [] }), settles: null },
  { say: answer("fixed", { commits: ["deadbeef1234"] }), settles: null },
  // Before the issue was opened, though the group's list of commits holds it.
  { say: answer("fixed", { commits: [EARLY.slice(0, 12)] }), settles: null },
  { say: answer("repeated", { older: 243 }), settles: "repeated" },
  { say: answer("repeated", { older: 495 }), settles: "repeated" },
  { say: answer("repeated", { older: 243, whole: false }), settles: null },
  { say: answer("repeated", { older: 3004 }), settles: null },
  { say: answer("repeated", { older: 244 }), settles: null },
  // An answer that names a commit and an older issue says only what its own word says.
  { say: answer("fixed", { commits: [FIX.slice(0, 12)], older: 243 }), settles: "fixed" },
  { say: answer("repeated", { commits: [FIX.slice(0, 12)], older: 243 }), settles: "repeated" },
];
const FACTS = {
  commits: [
    { commit: FIX, at: LATER },
    { commit: EARLY, at: "2026-12-19T10:00:00Z" },
  ],
  // #244 is older and closed; #3004 is open and newer.
  open: [243, 495, 2845, 3004],
};
// Where the named work is out, beside the version the issue reports.
const OUT = [
  { out: release("v0.8.22", false), version: "0.8.21", publicly: true },
  { out: release("v0.8.23-alpha.281", true), version: "0.8.22", publicly: true },
  { out: release("v0.8.22", false), version: null, publicly: true },
  { out: release("v0.8.22", false), version: "0.8.22", publicly: false },
  { out: release("v0.8.22", false), version: "0.8.23-alpha.3", publicly: false },
  {
    out: { waits: "a published release that holds all of it" },
    version: "0.8.21",
    publicly: false,
  },
];
// What the reader read the issue as, and the odd signs it named.
const READ: [string, string[]][] = [
  ["bug", []],
  ["idea", []],
  ["bug", ["Someone other than its author asks for it to be closed."]],
];
const LABELS = [
  { labels: [PR_WELCOME, "from-app"], welcomed: true, taken: false },
  { labels: ["bug", "from-app"], welcomed: false, taken: false },
  ...[ACCEPTED, WAITING, RELEASED, LISTING_REPORT, ...HANDOFF_LABELS].flatMap((name) => [
    { labels: [PR_WELCOME, name], welcomed: true, taken: true },
    { labels: ["bug", name], welcomed: false, taken: true },
  ]),
];
const crew = { bot: true, canWrite: false, crewReply: true, createdAt: REPLIED };
const outsider = { bot: false, canWrite: false, createdAt: LATER };
const COMMENTS = [
  { comments: [], replied: false, after: true, actAt: OPENED },
  { comments: [crew], replied: true, after: false, actAt: OPENED },
  { comments: [crew, outsider], replied: true, after: true, actAt: LATER },
];

describe("what GitHub's side may close", () => {
  it("is only a whole issue both closers settled alike, that people can get or an older open issue covers, and that waits on nobody", () => {
    let cases = 0;
    const closed = { fixed: 0, repeated: 0 };
    for (const one of ANSWERS)
      for (const two of ANSWERS)
        for (const { out, version, publicly } of OUT) {
          const digest = { number: 2845, reading: "bug", platform: "mac", version, actAt: OPENED };
          const issue = { number: 2845, since: OPENED, nearest: [], closedRepeats: [], digest };
          const answers = [
            one.say && { ...one.say, reader: 1 },
            two.say && { ...two.say, reader: 2 },
          ].filter(Boolean);
          const find = settleFind({
            issue,
            answers,
            facts: { ...FACTS, issues: [issue] },
            releaseOf: () => out,
          });
          const alike =
            one.settles !== null &&
            one.settles === two.settles &&
            (one.settles === "fixed" || one.say.older === two.say.older);
          for (const [reading, odd] of READ)
            for (const { labels, welcomed, taken } of LABELS)
              for (const { comments, replied, after, actAt } of COMMENTS)
                for (const readAt of [OPENED, LATER])
                  for (const openPulls of [[], [2901], undefined])
                    for (const [kind, state] of [
                      ["issue", "open"],
                      ["issue", "closed"],
                      ["pull", "open"],
                    ] as const)
                      for (const olderState of ["open", "closed"]) {
                        const meta: Meta = {
                          kind,
                          state,
                          author: "octo-reporter",
                          labels,
                          createdAt: OPENED,
                          comments,
                          ...(openPulls ? { openPulls } : {}),
                        };
                        const older: Meta = { ...meta, kind: "issue", state: olderState };
                        const decision = decideClosing({
                          find,
                          digest: { ...digest, reading, odd, actAt: readAt },
                          meta,
                          older,
                        });
                        const may =
                          alike &&
                          odd.length === 0 &&
                          (one.settles === "fixed" ? publicly : olderState === "open") &&
                          kind === "issue" &&
                          state === "open" &&
                          !taken &&
                          (welcomed ? replied && !after : reading === "bug" && !replied) &&
                          readAt === actAt &&
                          openPulls?.length === 0;
                        cases++;
                        if (decision.close !== may || may === decision.reasons.length > 0)
                          expect.fail(
                            JSON.stringify({
                              one,
                              two,
                              out,
                              version,
                              reading,
                              odd,
                              labels,
                              comments,
                              readAt,
                              openPulls,
                              kind,
                              state,
                              olderState,
                              decision,
                            }),
                          );
                        if (may) closed[one.settles!]++;
                      }
        }
    expect(cases).toBe(15 * 15 * 6 * READ.length * LABELS.length * 3 * 2 * 3 * 3 * 2);
    expect(closed.fixed).toBeGreaterThan(0);
    expect(closed.repeated).toBeGreaterThan(0);
  }, 60_000);

  // A reporter sent to an issue that closed too would find nobody there.
  it("never closes a repeat of an issue that closes in the same run, over every five issues that repeat one another", () => {
    // Each issue stays open (null), closes as fixed (0) or closes as a repeat of a lower number.
    const choices = (number: number) => [null, ...Array.from({ length: number }, (_, i) => i)];
    let runs: (number | null)[][] = [[]];
    for (let number = 1; number <= 5; number++)
      runs = runs.flatMap((run) => choices(number).map((choice) => [...run, choice]));
    for (const run of runs) {
      const decisions: Closing[] = run.map((older, i) =>
        older === null
          ? { number: i + 1, close: false, reasons: ["open"] }
          : {
              number: i + 1,
              close: true,
              reasons: [],
              body: "reply",
              passed: "hash",
              ...(older ? { older } : {}),
            },
      );
      const held = holdChains(decisions);
      const closes = new Set(held.filter((decision) => decision.close).map(({ number }) => number));
      for (const { close, older, number, body } of held) {
        expect(close && older !== undefined && closes.has(older), JSON.stringify(run)).toBe(false);
        // Each other close stands, and a held one keeps no reply that could be posted.
        const mustHold = run[number - 1] ? run[run[number - 1]! - 1] !== null : false;
        expect(close, JSON.stringify(run)).toBe(run[number - 1] !== null && !mustHold);
        expect(body !== undefined, JSON.stringify(run)).toBe(close);
      }
    }
    expect(runs).toHaveLength(2 * 3 * 4 * 5 * 6);
  });
});
