import type { BatchChange } from "@shared/batches";
import { describe, expect, it } from "vitest";
import { failed, passed, REPO, setup } from "../../../tests/helpers/batchesHarness";
import type { ForgeCheck, ForgeCheckState } from "../forge";
import { WORKFLOWS_WAIT_MS } from "../forge/awaitedWorkflows";

// Intent: INF-23273, "that branch name should be customizable", with the person's earlier words
// for this setting, "the project setting needs to handle cases where a user already started doing
// batches under the old naming": an open, held or rebuilding batch keeps the branch name it opened
// with, the next batch takes the new one, and a workflow that does not start on the first batch
// under a new name holds that batch. A check that batch skips holds it too, from the person's
// answer "Hold the batch and name the check that skipped" (INF-23273).
//
// The project and its host are `batchesHarness.ts`.

const HEADS = [
  "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  "0f9e8d7c6b5a49382716f5e4d3c2b1a009182736",
  "7e6d5c4b3a2918070f6e5d4c3b2a190817263544",
  "3c2b1a0918f7e6d5c4b3a2918070f6e5d4c3b2a1",
];
const TITLES = [
  "fix(parser): read dates with a time zone",
  "feat(export): add a CSV export",
  "fix(chart): keep the legend inside the chart",
  "fix(chart): label the time axis in local time",
  "fix(export): read dates through the parser's new form",
];
const CHANGES = HEADS.map(
  (head, index): BatchChange => ({
    taskId: `t-${index}`,
    branch: `fm/task-${index}`,
    head,
    title: TITLES[index] as string,
    body: "- One thing a person sees.",
    at: 1_000 * (index + 1),
  }),
);
const [FIRST, SECOND, THIRD, FOURTH, NEXT] = CHANGES as [
  BatchChange,
  BatchChange,
  BatchChange,
  BatchChange,
  BatchChange,
];

type Home = ReturnType<typeof setup>;

/** The open batch and the number of its pull request, which these cases follow to its end. */
function requested(home: Home) {
  const open = home.open();
  if (open.number === undefined) throw new Error("The batch has no pull request.");
  return { ...open, number: open.number };
}

/** The names a person gives the project in turn, the app's own first, and a branch under each. */
const NAMES = [
  { name: "infinitary-batch/", branch: /^infinitary-batch\/[0-9a-f]{8}$/ },
  { name: "acme/batch-", branch: /^acme\/batch-[0-9a-f]{8}$/ },
  { name: "release-train/", branch: /^release-train\/[0-9a-f]{8}$/ },
];

const named = (home: Home, index: number) =>
  home.repos.recordBatchNames(REPO, {
    inUse: NAMES[index % NAMES.length]?.name ?? "infinitary-batch/",
  });

/** Everything that may happen to an open batch before it merges, besides a new name. */
const STEPS = {
  /** Its checks fail, it holds, one change is sent back and the rest is combined and pushed again. */
  "send back": async (home: Home) => {
    home.host.report([failed("build")]);
    await home.pass();
    const { head, members, hold } = home.open();
    expect(hold).toBeDefined();
    const taskId = members.at(-1)?.taskId as string;
    const refused = await home.batches.answer(REPO, {
      action: "send-back",
      head,
      changes: [{ taskId, reason: "its date test fails" }],
    });
    expect(refused).toBeUndefined();
    await home.pass();
    expect(home.open().head).not.toBe(head);
  },
  /** Its checks fail and it stays held into the next step. */
  hold: async (home: Home) => {
    home.host.report([failed("build")]);
    await home.pass();
  },
  restart: (home: Home) => home.restart(),
};
type Step = keyof typeof STEPS | "rename";

const EVERY_STEP: Step[] = ["rename", "send back", "hold", "restart"];
const EVERY_ORDER = EVERY_STEP.flatMap((first) =>
  EVERY_STEP.flatMap((second) => EVERY_STEP.map((third): Step[] => [first, second, third])),
);

describe("an open batch as its project's batch branch name changes", () => {
  // Bounded check: a batch opened under each of the three names, and every order of three of the
  // four steps above, on the real Batches over its stand-in host.
  for (const [opened, { name, branch: shape }] of NAMES.entries())
    it(`keeps the branch it opened with, under ${name ?? "the app's own name"}, to its end in every order of three steps, and the next batch takes the present name`, async () => {
      for (const steps of EVERY_ORDER) {
        const order = steps.join(", ");
        const home = setup();
        let present = opened;
        named(home, present);
        for (const change of [FIRST, SECOND, THIRD, FOURTH]) home.approve(change);
        await home.pass();
        const { branch, number } = requested(home);
        expect(branch, order).toMatch(shape);

        for (const step of steps) {
          if (step === "rename") {
            present += 1;
            named(home, present);
            await home.pass();
          } else await STEPS[step](home);
          expect(home.open(), order).toMatchObject({ branch, number });
        }

        home.host.report([passed("build")]);
        home.host.ready("clean");
        await home.pass();
        await home.pass();
        expect(home.host.pulls.get(number)?.merged, order).toBe(true);
        expect(new Set(home.heard.pushes.map((push) => push.branch)), order).toEqual(
          new Set([branch]),
        );
        // Its branch is cleaned up under the name it had.
        expect(home.host.branches.has(branch), order).toBe(false);

        home.approve(NEXT);
        await home.pass();
        expect(home.open().branch, order).toMatch(NAMES[present % NAMES.length]?.branch as RegExp);
      }
    }, 60_000);

  it("saves its branch before the push, so a push that never came back can be cleaned up", async () => {
    const home = setup();
    named(home, 1);
    home.stopPushes(true);
    home.approve(FIRST);
    await home.pass().catch(() => {});
    const [push] = home.heard.pushTries;
    expect(push?.branch).toMatch(/^acme\/batch-[0-9a-f]{8}$/);
    expect(home.record().ownBranches).toEqual([expect.objectContaining({ branch: push?.branch })]);
  });
});

const BATCH = { id: 101, name: "CI", event: "pull_request" };
const REVIEW = { id: 202, name: "Careful review", event: "pull_request_target" };
const job = (state: ForgeCheckState, workflow: typeof BATCH): ForgeCheck => ({
  name: `${workflow.name} passed`,
  state,
  run: workflow.id * 1000,
  workflow: workflow.id,
  workflowName: workflow.name,
  event: workflow.event,
});
const REVIEW_ONLY = [job("success", REVIEW)];
const BOTH = [job("success", BATCH), ...REVIEW_ONLY];

/** The first batch merged under the app's own name with `ran` as its checks, and the second open under `index`'s name. */
async function secondBatch(
  index: number,
  changes: readonly BatchChange[] = [SECOND],
  ran: ForgeCheck[] = BOTH,
): Promise<Home> {
  const home = setup();
  home.approve(FIRST);
  await home.pass();
  home.host.report(ran);
  home.host.ready("clean");
  await home.pass();
  expect(home.host.merges).toHaveLength(1);
  named(home, index);
  for (const change of changes) home.approve(change);
  await home.pass();
  home.host.ready("clean");
  return home;
}

describe("a workflow that does not start on the first batch under another branch name", () => {
  it("holds that batch after the wait, naming the workflow, its branch and the earlier name", async () => {
    const home = await secondBatch(1);
    home.host.report(REVIEW_ONLY);
    await home.pass();
    expect(home.open().hold).toBeUndefined();
    expect(home.host.merges).toHaveLength(1);

    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    const { hold, branch } = home.open();
    expect(home.host.merges).toHaveLength(1);
    expect(branch).toMatch(/^acme\/batch-/);
    const notStarted = { checks: ["CI"], branch, before: "infinitary-batch/" };
    expect(hold).toMatchObject({ reason: "checks", checks: ["CI (not started)"], notStarted });
    // A batch of one change is repaired by that change's own task, which reads the cause here.
    expect(home.place(SECOND)).toMatchObject({ state: "failed", notStarted });
  });

  it("hands the same cause on when the batch carries several changes", async () => {
    const home = await secondBatch(1, [SECOND, THIRD]);
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    expect(home.heard.held).toHaveLength(1);
    expect(home.heard.held[0]?.batch.hold?.notStarted).toMatchObject({
      checks: ["CI"],
      before: "infinitary-batch/",
    });
  });

  it("holds the version combined again after a conflict too, while the workflow still does not start", async () => {
    const home = await secondBatch(1);
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    const { hold, head } = home.open();
    expect(hold).toBeDefined();
    home.host.branches.set("main", "2b4d6f8a0c1e3a5c7e9b1d3f5a7c9e1b3d5f7a9c");
    home.host.ready("conflict");
    await home.pass();
    expect(home.open().head).not.toBe(head);

    home.host.ready("clean");
    home.host.report(REVIEW_ONLY);
    await home.pass();
    expect(home.host.merges).toHaveLength(1);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    expect(home.host.merges).toHaveLength(1);
    expect(home.open().hold?.notStarted).toMatchObject({
      checks: ["CI"],
      before: "infinitary-batch/",
    });
  });

  it("ends the hold once the workflow runs and passes, and the batch merges", async () => {
    const home = await secondBatch(1);
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    expect(home.open().hold).toBeDefined();
    home.host.report(BOTH);
    await home.pass();
    await home.pass();
    expect(home.host.merges).toHaveLength(2);
  });

  it("merges once the hold is answered as passed, and the next batch no longer waits for it", async () => {
    const home = await secondBatch(1);
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    expect(await home.batches.declarePassed(REPO, home.open().head)).toBeUndefined();
    await home.pass();
    await home.pass();
    expect(home.host.merges).toHaveLength(2);

    home.approve(THIRD);
    await home.pass();
    home.host.ready("clean");
    home.host.report(REVIEW_ONLY);
    await home.pass();
    expect(home.host.merges).toHaveLength(3);
  });

  it("merges without it where the name did not change, as before", async () => {
    const home = await secondBatch(0);
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    expect(home.host.merges).toHaveLength(2);
  });

  it("holds the same way from one name of the project's own to another", async () => {
    const home = await secondBatch(1);
    home.host.report(BOTH);
    await home.pass();
    expect(home.host.merges).toHaveLength(2);
    named(home, 2);
    home.approve(THIRD);
    await home.pass();
    home.host.ready("clean");
    home.host.report(REVIEW_ONLY);
    home.advance(WORKFLOWS_WAIT_MS);
    await home.pass();
    const { hold, branch } = home.open();
    expect(branch).toMatch(/^release-train\//);
    expect(hold?.notStarted).toEqual({ checks: ["CI"], branch, before: "acme/batch-" });
  });
});

/** What a check of CI did in a batch: a job its own condition leaves out reads as skipped. */
const DID = ["ran", "skipped", "absent"] as const;
const DID_NOW = [...DID, "failed"] as const;
type Did = (typeof DID_NOW)[number];
const STATES = { ran: "success", skipped: "skipped", failed: "failure" } as const;

/** Both workflows of a batch, CI with two checks that did `browser` and `unit`. */
const reading = (browser: Did, unit: Did): ForgeCheck[] => [
  ...Object.entries({ "Browser tests": browser, "Unit tests": unit }).flatMap(([name, did]) =>
    did === "absent" ? [] : [{ ...job(STATES[did], BATCH), name }],
  ),
  ...REVIEW_ONLY,
];

describe("a check that is only skipped on the first batch under another branch name", () => {
  it("holds that batch at once, naming the check, its branch and the earlier name, until the check runs", async () => {
    const home = await secondBatch(1, [SECOND], reading("ran", "ran"));
    home.host.report(reading("skipped", "ran"));
    await home.pass();
    const { hold, branch } = home.open();
    expect(home.host.merges).toHaveLength(1);
    const notStarted = { checks: ["Browser tests"], branch, before: "infinitary-batch/" };
    expect(hold).toMatchObject({
      reason: "checks",
      checks: ["Browser tests (skipped)"],
      notStarted,
    });
    expect(home.place(SECOND)).toMatchObject({ state: "failed", notStarted });

    home.host.report(reading("ran", "ran"));
    await home.pass();
    await home.pass();
    expect(home.host.merges).toHaveLength(2);
  });

  it("merges once the hold is answered as passed, and the same skip holds no batch under a later name", async () => {
    const home = await secondBatch(1, [SECOND], reading("ran", "ran"));
    home.host.report(reading("skipped", "ran"));
    await home.pass();
    expect(await home.batches.declarePassed(REPO, home.open().head)).toBeUndefined();
    await home.pass();
    await home.pass();
    expect(home.host.merges).toHaveLength(2);

    named(home, 2);
    home.approve(THIRD);
    await home.pass();
    home.host.ready("clean");
    home.host.report(reading("skipped", "ran"));
    await home.pass();
    expect(home.host.merges).toHaveLength(3);
  });

  // Bounded check: two checks of one workflow, each run, skipped or absent in the last batch, and
  // any of those or failed in this one, on the real Batches over its stand-in host.
  for (const [index, name] of [
    [1, "under another name"],
    [0, "under the same name"],
  ] as const)
    it(`holds a batch ${name} for a failed check and for just what the last batch ran and it did not, suspecting a rule only where none of them failed`, async () => {
      const pairs = <D extends Did>(did: readonly D[]) =>
        did.flatMap((browser) => did.map((unit) => [browser, unit] as const));
      for (const last of pairs(DID))
        for (const present of pairs(DID_NOW)) {
          const names = ["Browser tests", "Unit tests"];
          const failing = names.filter((_, at) => present[at] === "failed");
          const known = index === 1 && last.some((did) => did !== "absent");
          const started = present.some((did) => did !== "absent");
          const skipped = names.filter(
            (_, at) => known && present[at] === "skipped" && last[at] !== "skipped",
          );
          const held = [
            ...failing,
            ...skipped.map((check) => `${check} (skipped)`),
            ...(known && !started ? ["CI (not started)"] : []),
          ];
          const suspected = failing.length ? [] : known && !started ? ["CI"] : skipped;

          const home = await secondBatch(index, [SECOND], reading(...last));
          home.host.report(reading(...present));
          home.advance(WORKFLOWS_WAIT_MS);
          await home.pass();
          const order = `${last.join(", ")} before; ${present.join(", ")} now`;
          const hold = home.record().open?.hold;
          expect([...(hold?.checks ?? [])].sort(), order).toEqual(held.sort());
          expect(hold?.notStarted?.checks ?? [], order).toEqual(suspected);
          expect(home.host.merges, order).toHaveLength(held.length ? 1 : 2);
        }
    }, 60_000);
});
