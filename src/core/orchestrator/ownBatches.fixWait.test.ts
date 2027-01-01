import { expect, it } from "vitest";
import { standInGit } from "../../../tests/helpers/batchHost";
import {
  approvalOf,
  branchOf,
  type Change,
  EXPORT,
  home,
  look,
  PARSER,
  REPO,
  fixSteered as steeredOf,
  fixTold as toldOf,
} from "../../../tests/helpers/ownBatchesHome";
import { insertTask } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { CombineInput } from "../batches/combine";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";

// Intent: the captain's ask to treat a held batch that "spent a long time and still not merged" as
// an incident, and its approved plan, "bound the silent wait": the first mate and the repair hear
// promptly why a combine failed, or once after five minutes with no step forward, with nothing
// repeated across looks or a restart and nothing about a wait that ended. A git read that never
// ends counts too. A combine real git fails is
// `ownBatches.fixWait.git.test.ts`; the rules of the queue and the idle request are `fixWait.test.ts`.

const FIX: Change = {
  id: "fix04",
  title: "fix(export): read dates through the parser's new form",
  head: "3c2b1a0918f7e6d5c4b3a2918070f6e5d4c3b2a1",
};
const MINUTE = 60_000;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

type Home = ReturnType<typeof home>;
const gitFailed = () =>
  Object.assign(new Error("Command failed: git fetch"), {
    code: 128,
    stderr: "fatal: bad object 9d1c7e2a4b6f8091a3c5e7d9f1b3a5c7e9d1f3b5",
  });

/** A held batch of two whose declared fix, a repair's own change, waits for its approval. */
async function heldForFix(combine?: (input: CombineInput) => Promise<void>) {
  const at = home((forge) => {
    const git = standInGit(forge);
    return {
      ...git,
      combine: async (input) => {
        await combine?.(input);
        return git.combine(input);
      },
    };
  });
  at.approve(PARSER);
  at.approve(EXPORT);
  await at.pass();
  at.forge.report([{ name: "unit-tests", state: "failure" }]);
  await at.pass();
  insertTask(at.tasks, { id: FIX.id, repoId: REPO, branch: branchOf(FIX) });
  expect(await at.batches().declareFix(REPO, FIX.id, FIX.head)).toBeUndefined();
  await at.pass();
  return at;
}

function approveFix(at: Home, head = FIX.head, admittedAt = 7_000) {
  const version = { ...FIX, head };
  seedDelivery(at.tasks, FIX.id, { mergeAuthorization: approvalOf(version) });
  return at.enqueue({
    taskId: FIX.id,
    branch: branchOf(FIX),
    head,
    title: FIX.title,
    body: "",
    at: admittedAt,
  });
}

it("tells both once that a git read never ended, and starts nothing beside it", async () => {
  let combines = 0;
  let hangs = false;
  const at = await heldForFix(async () => {
    combines += 1;
    if (hangs) await new Promise(() => {});
  });
  hangs = true;
  const before = combines;
  await approveFix(at);
  await settle();
  expect(combines).toBe(before + 1);
  for (let minute = 1; minute <= 4; minute++) {
    at.advance(MINUTE);
    look(at);
    void at.pass();
    await settle();
  }
  expect(toldOf(at)).toEqual([]);
  for (let minute = 5; minute <= 12; minute++) {
    at.advance(MINUTE);
    look(at);
    void at.pass();
    await settle();
  }
  expect(combines).toBe(before + 1);
  expect(toldOf(at)).toMatchObject([
    {
      stage: "combining",
      quiet: { state: "running", doing: { kind: "pass", reads: "git" } },
    },
  ]);
  expect(steeredOf(at).map(({ taskId }) => taskId)).toEqual([FIX.id]);
});

it("tells the recorded repair rather than the fix's own crewmate, and takes a notice back when the approval ends", async () => {
  let hangs = false;
  const at = await heldForFix(async () => {
    if (hangs) await new Promise(() => {});
  });
  const repair = "task-repair";
  insertTask(at.tasks, { id: repair, repoId: REPO });
  expect(await at.batches().markRepair(REPO, repair)).toBeUndefined();
  await at.pass();
  hangs = true;
  await approveFix(at);
  await settle();
  at.advance(6 * MINUTE);
  look(at);
  expect(steeredOf(at)).toMatchObject([{ taskId: repair, facts: { lane: "crewmate" } }]);
  expect(steeredOf(at)[0]?.facts.fix.own).toBeUndefined();
  const waiting = () =>
    [FIRSTMATE_RECIPIENT, repair].flatMap((lane) =>
      at.undelivered(lane).filter((row) => row.facts?.kind === "batch-fix-stopped"),
    );
  expect(waiting()).toHaveLength(2);
  await at.batches().withdraw(REPO, FIX.id);
  expect(waiting()).toEqual([]);
  at.advance(6 * MINUTE);
  look(at);
  expect(toldOf(at)).toHaveLength(1);
});

it("tells of a read that never ends after a failed pass was told, and of nothing more while passes only fail", async () => {
  let git: "works" | "fails" | "hangs" = "works";
  const at = await heldForFix(async () => {
    if (git === "fails") throw gitFailed();
    if (git === "hangs") await new Promise(() => {});
  });
  const minutes = async (count: number) => {
    for (let minute = 0; minute < count; minute++) {
      at.advance(MINUTE);
      look(at);
      void at.pass();
      await settle();
      await settle();
    }
  };
  git = "fails";
  await approveFix(at);
  await at.pass();
  await minutes(12);
  expect(toldOf(at)).toMatchObject([
    { stage: "combining", reason: expect.stringMatching(/^fatal/) },
  ]);
  expect(toldOf(at)[0]?.quiet).toBeUndefined();

  git = "hangs";
  await minutes(4);
  expect(toldOf(at)).toHaveLength(1);
  await minutes(8);
  expect(toldOf(at).slice(1)).toMatchObject([
    { quiet: { state: "running", doing: { kind: "pass", reads: "git" } } },
  ]);
  expect(steeredOf(at)).toHaveLength(2);
});

it("tells of a second stop once checks run again and fail again at the same held version", async () => {
  let fails = false;
  const at = await heldForFix(async () => {
    if (fails) throw gitFailed();
  });
  fails = true;
  await approveFix(at);
  await at.pass();
  const held = at.record().open?.head;
  expect(toldOf(at)).toHaveLength(1);

  at.advance(MINUTE);
  at.forge.report([{ name: "unit-tests", state: "pending" }]);
  await at.pass();
  expect(at.record().open?.hold).toBeUndefined();
  expect(at.undelivered(FIRSTMATE_RECIPIENT)).toEqual([]);
  at.advance(MINUTE);
  at.forge.report([{ name: "unit-tests", state: "failure" }]);
  await at.pass();
  await at.pass();
  expect(at.record().open?.head).toBe(held);
  expect(toldOf(at)).toHaveLength(2);
  expect(steeredOf(at)).toHaveLength(2);
});

it("takes a notice back from an earlier repair too, once another task repairs the batch", async () => {
  let fails = false;
  const at = await heldForFix(async () => {
    if (fails) throw gitFailed();
  });
  insertTask(at.tasks, { id: "task-repair", repoId: REPO });
  insertTask(at.tasks, { id: "task-next-repair", repoId: REPO });
  expect(await at.batches().markRepair(REPO, "task-repair")).toBeUndefined();
  fails = true;
  await approveFix(at);
  await at.pass();
  const waiting = () =>
    at.undelivered("task-repair").filter((row) => row.facts?.kind === "batch-fix-stopped");
  expect(waiting()).toHaveLength(1);
  expect(await at.batches().markRepair(REPO, "task-next-repair")).toBeUndefined();
  expect(waiting()).toHaveLength(1);
  await at.batches().withdraw(REPO, FIX.id);
  expect(waiting()).toEqual([]);
});

// Intent: the ask to check a git read that fails while a change joins the line. The pass then
// starts over and the queue keeps the failure to itself (`stepAside`), so no failed pass is told.
it("tells five minutes after the fix last moved, when a pass whose git failed starts over for a change that joined", async () => {
  let combines = 0;
  let waits = false;
  let fail = () => {};
  const at = await heldForFix(async () => {
    combines += 1;
    if (waits)
      await new Promise<void>((_, reject) => {
        fail = () => reject(gitFailed());
      });
  });
  waits = true;
  const before = combines;
  const minute = async () => {
    at.advance(MINUTE);
    look(at);
    void at.pass();
    await settle();
    await settle();
  };
  await approveFix(at);
  await settle();
  for (let minutes = 0; minutes < 3; minutes++) await minute();
  expect(combines).toBe(before + 1);

  const joined: Change = {
    id: "legend05",
    title: "feat(chart): name each line in a legend",
    head: "d4c3b2a190817263544536271809fae0b1c2d3e4",
  };
  at.approve(joined);
  await settle();
  fail();
  await settle();
  await settle();
  expect(at.record().line.map(({ taskId }) => taskId)).toContain(joined.id);
  expect(combines).toBe(before + 2);
  expect(toldOf(at)).toEqual([]);

  await minute();
  expect(toldOf(at)).toEqual([]);
  await minute();
  expect(toldOf(at)).toMatchObject([
    {
      stage: "combining",
      passes: 0,
      quiet: { state: "running", doing: { kind: "pass", reads: "git" } },
    },
  ]);
  expect(steeredOf(at)).toHaveLength(1);

  // The pass that started over ends on a failure of its own, which is told as it fails.
  fail();
  await settle();
  await settle();
  expect(toldOf(at).slice(1)).toMatchObject([{ stage: "combining", passes: 1 }]);
  expect(toldOf(at)[1]?.quiet).toBeUndefined();
});
