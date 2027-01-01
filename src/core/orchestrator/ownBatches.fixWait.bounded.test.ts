import { expect, it, vi } from "vitest";
import { standInGit } from "../../../tests/helpers/batchHost";
import {
  approvalOf,
  branchOf,
  type Change,
  EXPORT,
  home,
  PARSER,
  REPO,
} from "../../../tests/helpers/ownBatchesHome";
import { insertTask } from "../../../tests/helpers/prCiHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";

// Intent: the approved plan for a held batch that waited in silence after its fix was approved
// ("notify once after five minutes without progress", "deduplicate across repeated looks and
// restart", "never launch a competing pass", "no stale alert"). The rules, one sentence each:
//
// 1. For one wait - a held version, a fix's version and its approval - the first mate and the
//    repair each hear at most one notice that nothing moves and at most one that a pass failed.
// 2. While that wait lasts, a look five minutes after its last step forward always leaves them
//    told, and a pass that git fails leaves them told at once; a git read that hangs for five
//    minutes is told even after a failed pass was.
// 3. No notice that nothing moves comes sooner than those five minutes, however often passes are
//    asked for.
// 4. Once the wait ends, no notice about it is told or still waits to be handed over.
// 5. Two combines never run at once, and no version is pushed twice.
//
// Bounded check: every sequence of `BOUND` events below, on the real `Batches`, its turns, the
// app's wiring and the inbox store, from a held batch whose declared fix waits for its approval,
// and from the same batch once that approval met a git that fails or never ends.

vi.setConfig({ testTimeout: 60_000 });

const FIX: Change = {
  id: "fix04",
  title: "fix(export): read dates through the parser's new form",
  head: "3c2b1a0918f7e6d5c4b3a2918070f6e5d4c3b2a1",
};
const NEXT = "b8e1f04a7c2d9e5b3f6a0c8d1e4b7a2f5c9d0e3b";
const MINUTE = 60_000;
const QUIET = 5 * MINUTE;

const EVENTS = [
  "approve",
  "approve-next",
  "withdraw",
  "git-fails",
  "git-hangs",
  "git-works",
  "three-minutes",
  "restart",
] as const;
type Event = (typeof EVENTS)[number];
const BOUND = 3;
const STARTS: readonly (readonly Event[])[] = [
  [],
  ["git-fails", "approve"],
  ["git-hangs", "approve"],
];

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

async function play(sequence: readonly Event[]): Promise<{ broken: string[]; told: number }> {
  const broken: string[] = [];
  let git: "works" | "fails" | "hangs" = "works";
  let run = 0;
  let combining = 0;
  /** When the git read that hangs now began, by this test's clock. */
  let hungAt: number | undefined;
  let now = 0;
  let release: (() => void)[] = [];
  const pushed: string[] = [];
  const at = home((forge) => {
    const stand = standInGit(forge);
    return {
      ...stand,
      combine: async (input) => {
        const mine = run;
        combining += 1;
        if (combining > 1) broken.push("5: two combines at once");
        try {
          if (git === "hangs") {
            hungAt = now;
            await new Promise<void>((go) => release.push(go));
          }
          // The app that asked closed: its git goes nowhere.
          if (mine !== run) return await new Promise<never>(() => {});
          if (git === "fails")
            throw Object.assign(new Error("Command failed: git fetch"), {
              code: 128,
              stderr: "fatal: bad object 9d1c7e2a",
            });
          return await stand.combine(input);
        } finally {
          if (mine === run) combining -= 1;
        }
      },
      push: async (input) => {
        if (pushed.includes(input.head)) broken.push(`5: ${input.head} pushed twice`);
        pushed.push(input.head);
        return stand.push(input);
      },
    };
  });
  at.approve(PARSER);
  at.approve(EXPORT);
  await at.pass();
  at.forge.report([{ name: "unit-tests", state: "failure" }]);
  await at.pass();
  insertTask(at.tasks, { id: FIX.id, repoId: REPO, branch: branchOf(FIX) });
  await at.batches().declareFix(REPO, FIX.id, FIX.head);
  await at.pass();
  await settle();

  let approvals = 0;
  /** The approved fix the held batch waits to take, as the events say it, never as the app reads it. */
  let wait: { head: string; stepped: number } | undefined;
  const heard = () =>
    [
      ...at.heard.told.map(({ wake }) => ({ lane: "firstmate", wake })),
      ...at.heard.steered.map(({ wake }) => ({ lane: "repair", wake })),
    ].flatMap(({ lane, wake: { facts } }) =>
      facts.kind === "batch-fix-stopped" ? [{ lane, facts }] : [],
    );

  let quietHeard = 0;
  /** Judged by this test's clock, never by the minutes a notice names. */
  const early = () => {
    const quiet = heard().filter(({ facts }) => facts.quiet).length;
    if (quiet > quietHeard && wait && now - wait.stepped < QUIET)
      broken.push("3: told before five minutes");
    quietHeard = quiet;
  };

  for (const event of sequence) {
    const { told, steered } = at.heard;
    const seen = [told.length, steered.length] as const;
    switch (event) {
      case "approve":
      case "approve-next": {
        const head = event === "approve" ? FIX.head : NEXT;
        approvals += 1;
        seedDelivery(at.tasks, FIX.id, {
          mergeAuthorization: approvalOf({ ...FIX, head }, { id: `approval-${approvals}` }),
        });
        if (at.members()?.includes(FIX.id)) break;
        void at.enqueue({
          taskId: FIX.id,
          branch: branchOf(FIX),
          head,
          title: FIX.title,
          body: "",
          at: 7_000 + approvals,
        });
        // The same version approved again never left the line (docs/forge.md), so it waits on.
        if (wait?.head !== head) wait = { head, stepped: now };
        break;
      }
      case "withdraw":
        if (at.members()?.includes(FIX.id)) break;
        seedDelivery(at.tasks, FIX.id, {});
        void at.batches().withdraw(REPO, FIX.id);
        wait = undefined;
        break;
      case "git-fails":
      case "git-hangs":
      case "git-works":
        git = event === "git-fails" ? "fails" : event === "git-hangs" ? "hangs" : "works";
        if (git !== "hangs") {
          hungAt = undefined;
          for (const go of release.splice(0)) go();
        }
        break;
      case "three-minutes":
        for (let minute = 0; minute < 3; minute++) {
          at.advance(MINUTE);
          now += MINUTE;
          at.heard.ticks.find((tick) => tick.name === "batches")?.run(0);
          await settle();
          await settle();
          early();
        }
        break;
      case "restart":
        run += 1;
        combining = 0;
        release = [];
        hungAt = undefined;
        at.restart();
        if (wait) wait.stepped = now;
        break;
    }
    for (let turn = 0; turn < 3; turn++) await settle();
    if (at.members()?.includes(FIX.id)) wait = undefined;

    const all = heard();
    const causes = all.map(
      ({ lane, facts }) => `${lane} ${facts.wait} ${facts.quiet ? "quiet" : "failed"}`,
    );
    for (const name of new Set(causes)) {
      const count = causes.filter((other) => other === name).length;
      if (count > 1) broken.push(`1: ${name} told ${count} times`);
    }
    early();
    const waiting = [FIRSTMATE_RECIPIENT, FIX.id].flatMap((lane) =>
      at
        .undelivered(lane)
        .flatMap((row) => (row.facts?.kind === "batch-fix-stopped" ? [row.facts] : [])),
    );
    if (waiting.some((facts) => facts.fix.head !== wait?.head))
      broken.push("4: a notice about an ended wait still waits");
    const fresh = [...told.slice(seen[0]), ...steered.slice(seen[1])].some(
      ({ wake }) => wake.facts.kind === "batch-fix-stopped",
    );
    if (!wait && fresh) broken.push(`4: ${event} ended the wait and told of it`);
    const current = waiting.filter((facts) => facts.fix.head === wait?.head);
    if (wait && event === "three-minutes" && now - wait.stepped >= QUIET + MINUTE)
      if (current.length < 2) broken.push("2: five quiet minutes and nobody was told");
    if (wait && event === "three-minutes" && git === "fails" && current.length < 2)
      broken.push("2: a failed pass told nobody");
    if (wait && hungAt !== undefined && now - Math.max(hungAt, wait.stepped) >= QUIET)
      if (current.filter((facts) => facts.quiet).length < 2)
        broken.push("2: a read hung for five minutes and nobody was told");
  }
  for (const go of release) go();
  return { broken, told: heard().length };
}

const sequences = (length: number): Event[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1).flatMap((before) => EVENTS.map((event) => [...before, event]));

it.each(STARTS.map((start) => ({ from: start.join(", ") || "a fix not approved yet", start })))(
  `tells of a stopped fix once, on time and never after its wait, in every order of ${BOUND} events from $from`,
  async ({ start }) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken: string[] = [];
    let told = 0;
    const orders = sequences(BOUND).map((order) => [...start, ...order]);
    expect(orders).toHaveLength(8 ** BOUND);
    for (const order of orders) {
      const found = await play(order);
      told += found.told;
      broken.push(...found.broken.map((rule) => `${order.join(", ")}: ${rule}`));
      await freeSpentMemory();
    }
    expect(broken.slice(0, 20)).toEqual([]);
    expect(told).toBeGreaterThan(20);
  },
);
