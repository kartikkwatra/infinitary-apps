/**
 * A task with several pull requests, closed as merged (outside request
 * #3599: a task closed on another pull request's merge while its own was
 * still open, and named its own as the merged one). Through the real check
 * reader, publication, change store and settle owners, over a stand-in host
 * that holds several pull requests:
 *
 * 1. The number, the name and the link a task keeps of a pull request are
 *    always one pull request's, and the task's are of the one it is on.
 * 2. Neither the first mate's merge call nor its close as done closes a task
 *    while a pull request the task opened is open, and the refusal names one
 *    that is really open.
 * 3. With none open, a task whose own pull request merged still closes.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deliveryFactsOf } from "@shared/deliveryFacts";
import { describe, expect, it, vi } from "vitest";
import { FakeForge } from "../../../tests/helpers/prCiHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type SettleWorld,
  settleWorld,
  standingApproval,
  TASK,
} from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ForgeChange, ForgePull } from "../forge";
import { ChangeStore } from "../storage/changeStore";
import { createChangeDelivery } from "./changeDelivery";
import { receiptMergedLine } from "./settleWords";

vi.setConfig({ testTimeout: 15_000 });

const FIRST = 7;
const FIRST_BRANCH = "inf/meter-1a2b";
const pullUrl = (number: number) => `https://github.com/o/meter/pull/${number}`;
const headOf = (number: number) => `${number}`.padStart(40, "a");
const mergeOf = (number: number) => `${number}`.padStart(40, "c");

type Pull = { number: number; branch: string; state: "open" | "merged" };

/** GitHub as `githubForge.ts` answers it: an open one by its branch, any one by its number. */
class ManyPulls extends FakeForge {
  pulls: Pull[] = [];
  /** Branches GitHub answers a server error for. */
  unanswered = new Set<string>();
  add(branch: string): Pull {
    const pull: Pull = { number: FIRST + this.pulls.length, branch, state: "open" };
    this.pulls.push(pull);
    return pull;
  }
  isOpen(number: number) {
    return this.pulls.some((pull) => pull.number === number && pull.state === "open");
  }
  merge(number: number) {
    const pull = this.pulls.find((each) => each.number === number);
    if (pull) pull.state = "merged";
  }
  override async openChange(input: { branch: string }) {
    return changeOf(this.add(input.branch));
  }
  override async changeFor(branch: string) {
    if (this.unanswered.has(branch)) throw new Error("GitHub answered 502.");
    const pull = this.pulls.findLast((each) => each.branch === branch && each.state === "open");
    return pull ? changeOf(pull) : null;
  }
  read({ number, branch, state }: Pull): ForgePull {
    const merged = state === "merged";
    return {
      number,
      url: pullUrl(number),
      state: merged ? "closed" : "open",
      merged,
      ...(merged ? { mergedSha: mergeOf(number) } : {}),
      headSha: headOf(number),
      headRepo: "o/meter",
      base: "main",
      branch,
      title: "fix: meter",
      readiness: "clean",
    };
  }
  async pull(number: number) {
    const pull = this.pulls.find((each) => each.number === number);
    if (!pull) throw new Error(`GitHub answered 404 to GET /repos/o/meter/pulls/${number}`);
    return this.read(pull);
  }
}

const changeOf = (pull: Pull): ForgeChange => ({
  number: pull.number,
  url: pullUrl(pull.number),
  branch: pull.branch,
  headSha: headOf(pull.number),
  base: "main",
  title: "fix: meter",
  body: "The meter reads right.",
});

const copy = scratchDir("infinitary-open-pulls-");
execFileSync("git", ["init", "--quiet", "--initial-branch", FIRST_BRANCH, copy]);
const as = ["-c", "user.name=Test", "-c", "user.email=test@localhost"];
execFileSync("git", ["-C", copy, ...as, "commit", "--quiet", "--allow-empty", "-m", "init"]);
const tip = execFileSync("git", ["-C", copy, "rev-parse", "HEAD"], { encoding: "utf8" });

/** The working copy has `branch` checked out, made at the first commit when it is new. */
function checkOut(branch: string) {
  const ref = join(copy, ".git/refs/heads", branch);
  mkdirSync(join(ref, ".."), { recursive: true });
  writeFileSync(ref, tip);
  writeFileSync(join(copy, ".git/HEAD"), `ref: refs/heads/${branch}\n`);
}

/** The task with its first pull request, #7, open from its own branch and read. */
async function taskWithPulls({ opened = true } = {}) {
  const forge = new ManyPulls();
  let delivery: ReturnType<typeof createChangeDelivery> | undefined;
  const world = settleWorld({
    projectPath: copy,
    worktreeDir: copy,
    branch: FIRST_BRANCH,
    openPulls: async (taskId) => delivery?.openPulls(taskId) ?? { open: [], unread: [] },
    // The app's own read, which answers no number the task's record never named.
    readPull: async (...read) => delivery?.merges.pullState(...read),
  });
  // The shared world starts on a pull request of its own; this one starts on the host's.
  seedDelivery(world.tasks, TASK, {
    prNumber: undefined,
    headSha: undefined,
    ci: undefined,
    ciAt: undefined,
  });
  new ChangeStore(world.db).deleteFor(TASK);
  delivery = createChangeDelivery({
    tasks: world.tasks,
    repos: world.repos,
    forgeFor: () => forge,
    validateRange: async () => {},
  });
  const owners = delivery;
  const check = (input = {}) => owners.checkTool.checkForCrew(TASK, input);
  const open = (branch?: string) =>
    owners.publication.open(TASK, {
      title: "fix: meter",
      body: "The meter reads right.",
      ...(branch ? { branch } : {}),
    });
  const branchNow = () => world.tasks.get(TASK)?.branch ?? "";
  const ownNumber = () => forge.pulls.findLast((pull) => pull.branch === branchNow())?.number;
  const settling = <T>(settle: () => Promise<T>) => {
    // Nothing here approves a merge now, so only one already made can close the task.
    world.merge = async () => ({ ok: false, text: "Nothing was merged." });
    // The crewmate's turn ended and it reported, so only a pull request can hold a close.
    world.tasks.turns.markIdle(TASK);
    seedDelivery(world.tasks, TASK, { finishedAt: 950 });
    return settle();
  };
  checkOut(FIRST_BRANCH);
  if (opened) await open();
  return {
    world,
    forge,
    owners,
    check,
    open,
    branchNow,
    ownNumber,
    /**
     * The captain's click on the merge card of the task's own pull request,
     * which keeps the task open. The card's offer stays on the record, as
     * `recordCompletionOffer` keeps it: the reported close took #7's number
     * from the oldest one.
     */
    clickMerge: async () => {
      const number = ownNumber() ?? 0;
      const offers = world.tasks.get(TASK)?.delivery?.completionOffers ?? [];
      seedDelivery(world.tasks, TASK, {
        completionOffers: [
          ...offers,
          {
            cardId: `card-${number}`,
            offerId: `offer-${number}`,
            headSha: headOf(number),
            prNumber: number,
            shownFor: number,
            continues: true,
            destination: {
              repoId: "project",
              origin: "https://github.com/o/meter.git",
              branch: branchNow(),
            },
            at: 900 + number,
          },
        ],
        mergeAuthorization: standingApproval({
          target: { ...standingApproval().target, prNumber: number, branch: branchNow() },
          approvedHead: headOf(number),
          after: "continue",
        }),
      });
      await settling(async () => {
        world.merge = async () => {
          forge.merge(number);
          return {
            ok: true,
            text: `Merged #${number} on GitHub.`,
            receipt: { head: headOf(number), sha: mergeOf(number) },
          };
        };
        await world.settle.reportCardSettle(TASK, "merge-pr");
      });
    },
    /** The merged branch's work carries on from a new branch, with a pull request of its own. */
    nextBranch: async ({ opens = true } = {}) => {
      const branch = `fix/meter-${forge.pulls.length + 1}`;
      checkOut(branch);
      const moved = await check({ rebuild: { branch, evidence: "The rest is on a new branch." } });
      expect(branchNow(), moved).toBe(branch);
      if (opens) await open();
    },
    /** A pull request from another branch, which the task then has selected. */
    openAnother: async (branch = `fix/meter-${forge.pulls.length + 1}`) => {
      await open(branch);
      return forge.pulls.at(-1)?.number;
    },
    backToOwn: () => check({ change: world.tasks.changeFor(TASK)?.id }),
    /** The captain's click that merges the task's branch with the project's batch, under no number of its own. */
    batchMerge: () =>
      settling(async () => {
        seedDelivery(world.tasks, TASK, { headSha: headOf(0) });
        world.merge = async () => ({
          ok: true,
          text: "Merged with the batch.",
          receipt: { head: headOf(0), sha: mergeOf(0) },
        });
        await world.settle.reportCardSettle(TASK, "merge-pr");
      }),
    mergeCall: () => settling(() => world.settle.settleTaskDetailed(TASK, "merge-pr", true)),
    doneClose: (deliveredIn?: string, captainWords?: string) =>
      settling(() =>
        world.done.close(TASK, {
          why: "merged",
          ...(deliveredIn ? { deliveredIn } : {}),
          ...(captainWords ? { captainWords } : {}),
        }),
      ),
    status: () => world.tasks.get(TASK)?.status,
  };
}
type Pulls = Awaited<ReturnType<typeof taskWithPulls>>;

/** Rule 1, for the pull request the task has selected and each one it keeps a change of. */
function expectOneRequest(world: SettleWorld, trace: string) {
  const slot = world.tasks.get(TASK)?.delivery;
  const kept = [
    { number: slot?.prNumber, label: slot?.changeLabel, url: slot?.prUrl },
    ...world.tasks.changesFor(TASK).map((change) => change.handle),
  ];
  for (const handle of kept) {
    if (handle?.number === undefined) continue;
    if (handle.label) expect(handle.label, trace).toBe(`#${handle.number}`);
    if (handle.url) expect(handle.url, trace).toBe(pullUrl(handle.number));
  }
}

/** #7 merged on a click that kept the task open, #8 open from its new branch, #9 merged, and the task back on #8. */
async function shortestWrongClose() {
  const task = await taskWithPulls();
  await task.clickMerge();
  await task.nextBranch();
  await task.openAnother();
  task.forge.merge(9);
  await task.backToOwn();
  expect(task.forge.pulls).toEqual([
    { number: 7, branch: FIRST_BRANCH, state: "merged" },
    { number: 8, branch: "fix/meter-2", state: "open" },
    { number: 9, branch: "fix/meter-3", state: "merged" },
  ]);
  return task;
}

describe("a task with #7 and #9 merged and its own #8 open", () => {
  it("stays open on the first mate's merge call, which names no merge of #8", async () => {
    const task = await shortestWrongClose();
    const answer = await task.mergeCall();
    expect(answer.text).not.toContain("already merged");
    expect(task.status()).not.toBe("done");
    expect(task.world.tasks.get(TASK)?.delivery).toMatchObject({
      prNumber: 8,
      changeLabel: "#8",
      prUrl: pullUrl(8),
    });
  });

  it.each([undefined, "#7", "#8", "#9"])(
    "refuses the close as done in %s, naming #8",
    async (deliveredIn) => {
      const task = await shortestWrongClose();
      const answer = await task.doneClose(deliveredIn);
      expect(answer).toMatchObject({ ok: false });
      expect(answer.text).toMatch(/its own pull request #8 .*still open/);
      expect(task.status()).not.toBe("done");
    },
  );

  it("closes on the merge call once #8 merges too", async () => {
    const task = await shortestWrongClose();
    task.forge.merge(8);
    expect(await task.mergeCall()).toMatchObject({ ok: true });
    expect(task.world.tasks.get(TASK)).toMatchObject({ status: "done", closedReason: "merged" });
  });
});

it("corrects a record already saved with #7's number and #8's name and link when it is next read", async () => {
  const task = await taskWithPulls();
  await task.clickMerge();
  await task.nextBranch();
  // As the release that closed the task on #7's merge left it.
  seedDelivery(task.world.tasks, TASK, { prNumber: 7, changeLabel: "#8", prUrl: pullUrl(8) });
  expect((await task.mergeCall()).text).not.toContain("already merged");
  expect(task.status()).not.toBe("done");
  const mixed = task.world.tasks.get(TASK);
  const line = mixed && receiptMergedLine(mixed, { at: 950 }, undefined, "card-8");
  expect(line).toContain(pullUrl(8));
  expect(line).toContain("#8");
  expect(line).not.toContain("#7");
  await task.check();
  expect(savedSlot(task.world)).toMatchObject({
    prNumber: 8,
    changeLabel: "#8",
    prUrl: pullUrl(8),
  });
  expectOneRequest(task.world, "the next reading");
});

/** The number, name and link as the database holds them, before any reader corrects them. */
function savedSlot(world: SettleWorld) {
  const row = world.db
    .prepare("SELECT evidence_json FROM task_delivery_evidence WHERE task_id = ?")
    .get(TASK) as { evidence_json: string };
  return JSON.parse(row.evidence_json);
}

it("gives a rebuilt branch that has opened nothing no number of an earlier one's", async () => {
  const task = await taskWithPulls();
  await task.clickMerge();
  await task.nextBranch({ opens: false });
  await task.openAnother("fix/another");
  expect(task.world.tasks.changeFor(TASK)?.handle ?? null).toBeNull();
  await task.backToOwn();
  expect(task.world.tasks.get(TASK)?.delivery?.prNumber).toBeUndefined();
});

describe("a task whose pushed branch merges with the project's batch", () => {
  it("stays open while another pull request it opened is open", async () => {
    const task = await taskWithPulls({ opened: false });
    task.forge.add("fix/unnamed");
    checkOut("fix/unnamed");
    await task.batchMerge();
    expect(task.world.tasks.get(TASK)?.delivery?.ci).toBe("merged");
    expect(task.status()).not.toBe("done");
  });

  // The close as done's rule: a pull request it only reviewed or checked never holds its close.
  it("closes while someone else's pull request it only read is open", async () => {
    const task = await taskWithPulls({ opened: false });
    const { number } = task.forge.add("fix/someone-else");
    await task.check({ pull: number });
    await task.backToOwn();
    expect(task.world.tasks.get(TASK)?.delivery?.mergeReviews).toMatchObject([{ number }]);
    await task.batchMerge();
    expect(task.world.tasks.get(TASK)).toMatchObject({ status: "done", closedReason: "merged" });
  });

  it("closes with none open", async () => {
    const task = await taskWithPulls({ opened: false });
    await task.batchMerge();
    expect(task.world.tasks.get(TASK)).toMatchObject({ status: "done", closedReason: "merged" });
  });
});

it("says a branch the host could not answer for: the merge call stays open on it, and the close as done records it", async () => {
  const task = await taskWithPulls();
  task.forge.merge(7);
  task.forge.unanswered.add(FIRST_BRANCH);
  const called = await task.mergeCall();
  expect(called.ok).toBe(false);
  expect(called.text).toContain(`open from this task's branch ${FIRST_BRANCH}`);
  expect(task.status()).not.toBe("done");
  const closed = await task.doneClose("#7");
  const words = `Whether a pull request is open from its branch ${FIRST_BRANCH} could not be read`;
  expect(closed).toMatchObject({ ok: true });
  expect(closed.text).toContain(words);
  expect(task.status()).toBe("done");
  const facts = task.world.tasks
    .timeline(TASK)
    .flatMap((event) => deliveryFactsOf(event.data ?? undefined));
  expect(facts).toContainEqual(expect.objectContaining({ basis: "unread", text: words }));
});

describe("a pull request the record never named", () => {
  it.each([
    { from: "the task's own branch", branch: FIRST_BRANCH, checkedOut: FIRST_BRANCH },
    { from: "the branch checked out", branch: "fix/unnamed", checkedOut: "fix/unnamed" },
  ])("holds both closes while it is open from $from", async ({ branch, checkedOut }) => {
    const task = await taskWithPulls();
    task.forge.merge(7);
    task.forge.add(branch);
    checkOut(checkedOut);
    for (const answer of [
      await task.mergeCall(),
      await task.doneClose("#7"),
      await task.doneClose("#8"),
    ]) {
      expect(answer.ok).toBe(false);
      expect(answer.text).toMatch(/#8 .*still open/);
      expect(task.status()).not.toBe("done");
    }
  });

  // docs/task-record.md, "One close as done": the record says it is still open.
  it.each(["#7", "#8"])(
    "is recorded as left open when the captain closes the task anyway as done in %s",
    async (deliveredIn) => {
      const task = await taskWithPulls();
      task.forge.merge(7);
      task.forge.add(FIRST_BRANCH);
      const closed = await task.doneClose(deliveredIn, "Close it anyway.");
      expect(closed.text).toMatch(/#8 is (still )?open/);
      expect(task.status()).toBe("done");
      const facts = task.world.tasks
        .timeline(TASK)
        .flatMap((event) => deliveryFactsOf(event.data ?? undefined));
      expect(facts).toContainEqual(
        expect.objectContaining({ basis: "checked", text: expect.stringMatching(/#8 is .*open/) }),
      );
      expect(facts.filter((fact) => fact.basis === "unread")).toEqual([]);
    },
  );

  it("closes the task while it is open only from a branch that is not the task's", async () => {
    const task = await taskWithPulls();
    task.forge.merge(7);
    task.forge.add("fix/someone-else");
    expect(await task.mergeCall()).toMatchObject({ ok: true });
    expect(task.status()).toBe("done");
  });
});

/** Up to this many events after #7 is open, over up to three pull requests; the shortest wrong close is five. */
const DEPTH = 5;
const NUMBERS = 3;

type Event = "click" | "next branch" | "open another" | "back" | `merge ${number}`;
/** What the events say happened: each pull request's state, which is the task's own, and which it has selected. */
type Story = { open: number[]; merged: number[]; own: number; selected: number };

const STARTED: Story = { open: [FIRST], merged: [], own: FIRST, selected: FIRST };

function nextEvents({ open, merged, own, selected }: Story): Event[] {
  const count = open.length + merged.length;
  const onOwn = selected === own;
  return [
    ...(onOwn && open.includes(own) ? (["click"] as const) : []),
    ...(onOwn && merged.includes(own) && count < NUMBERS ? (["next branch"] as const) : []),
    ...(count < NUMBERS ? (["open another"] as const) : []),
    ...(onOwn ? [] : (["back"] as const)),
    ...open.map((number) => `merge ${number}` as const),
  ];
}

function told(story: Story, event: Event): Story {
  const fresh = FIRST + story.open.length + story.merged.length;
  if (event === "back") return { ...story, selected: story.own };
  if (event === "next branch")
    return { ...story, open: [...story.open, fresh], own: fresh, selected: fresh };
  if (event === "open another") return { ...story, open: [...story.open, fresh], selected: fresh };
  const number = event === "click" ? story.own : Number(event.slice("merge ".length));
  return {
    ...story,
    open: story.open.filter((each) => each !== number),
    merged: [...story.merged, number],
  };
}

function orders(): Event[][] {
  const all: Event[][] = [];
  const walk = (story: Story, path: Event[]) => {
    if (path.length > 0) all.push(path);
    if (path.length === DEPTH) return;
    for (const event of nextEvents(story)) walk(told(story, event), [...path, event]);
  };
  walk(STARTED, []);
  return all;
}

async function apply(task: Pulls, event: Event) {
  if (event === "click") await task.clickMerge();
  else if (event === "next branch") await task.nextBranch();
  else if (event === "open another") await task.openAnother();
  else if (event === "back") await task.backToOwn();
  else task.forge.merge(Number(event.slice("merge ".length)));
}

it(`never closes over an open pull request of its own in any order of up to ${DEPTH} events over ${NUMBERS} pull requests`, async () => {
  const cases = orders();
  for (const events of cases) {
    const trace = events.join(", ");
    const task = await taskWithPulls();
    let story = STARTED;
    for (const event of events) {
      story = told(story, event);
      await apply(task, event);
      expectOneRequest(task.world, `rule 1 after ${trace}`);
      expect(
        task.world.tasks.get(TASK)?.delivery?.prNumber,
        `rule 1, the one the task is on after ${trace}`,
      ).toBe(story.selected);
    }
    expect(
      task.forge.pulls.filter((pull) => pull.state === "open").map((pull) => pull.number),
      `the pull requests open after ${trace}`,
    ).toEqual([...story.open].sort((a, b) => a - b));
    if (story.open.length > 0) {
      const called = await task.mergeCall();
      const closed = await task.doneClose(story.merged[0] ? `#${story.merged[0]}` : undefined);
      expect(task.status(), `rule 2 after ${trace}: ${called.text} ${closed.text}`).not.toBe(
        "done",
      );
      expect(closed.ok, `rule 2 after ${trace}`).toBe(false);
      const named = [called.text, closed.text].flatMap((text) =>
        [...text.matchAll(/#(\d+)[^#]* still open/g)].map((match) => Number(match[1])),
      );
      expect(named.length, `rule 2, one named after ${trace}: ${closed.text}`).toBeGreaterThan(0);
      for (const number of named)
        expect(story.open, `rule 2, the one named after ${trace}`).toContain(number);
    } else {
      const closed = await task.doneClose(`#${story.own}`);
      expect(task.status(), `rule 3 after ${trace}: ${closed.text}`).toBe("done");
    }
    task.world.db.close();
  }
  expect(cases).toHaveLength(277);
}, 180_000);
