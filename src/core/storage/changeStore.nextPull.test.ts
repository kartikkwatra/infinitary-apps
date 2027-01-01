/**
 * A task kept open after a merge, then its next pull request on the same
 * branch (INF-15132, filed from the review of INF-14974), checked over every
 * order of events up to a bound, on the real settle the captain's merge
 * click runs, the real check reader and one task record and change store:
 *
 * 1. Once a task's record shows one of its pull requests merged, it still
 *    shows that merge, at its head and commit, and the commit still counts
 *    as the captain's for project files (docs/project-files.md, "Which text
 *    runs"), whatever pull request its branch names next.
 * 2. A pull request a task names on its own branch reads open - its own
 *    change unmerged, no merge for a close to read, and on the Info tab no
 *    merge and no checks but its own - until that pull request itself merges
 *    (docs/task-record.md, "A task's change").
 */
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { FakeForge } from "../../../tests/helpers/prCiHarness";
import {
  type SettleWorld,
  settleWorld,
  standingApproval,
  TASK,
} from "../../../tests/helpers/settleHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { createChangeDelivery } from "../orchestrator/changeDelivery";
import { captainMergeCommits } from "../projectFiles/captainMerges";
import { currentReceipt, taskPullRequestsOf } from "./changeProjection";
import { ChangeStore } from "./changeStore";

const BRANCH = "fm/task-meter";
const FIRST = 71;
/**
 * Five events over three pull requests reach two merges that keep the task
 * open and then a third pull request, or such a merge and then a closing one.
 */
const NUMBERS = 3;
const DEPTH = 5;
const pullUrl = (number: number) => `https://github.com/o/meter/pull/${number}`;
const headOf = (number: number, version: number) => `${number}${version}`.padEnd(40, "0");
const mergeOf = (number: number) => `${number}`.padStart(40, "c");

type Event =
  | { kind: "note"; number: number }
  | { kind: "push" }
  | { kind: "read" }
  | { kind: "approve" }
  | { kind: "merge"; after: "continue" | "close" };

/** What the events say happened, and so what the record must answer. */
interface Story {
  current?: number;
  versions: Map<number, number>;
  merged: Map<number, { head: string; sha: string }>;
  read: Set<number>;
  done: boolean;
}

const untold = (): Story => ({
  versions: new Map(),
  merged: new Map(),
  read: new Set(),
  done: false,
});
const headNow = (story: Story, number: number) => headOf(number, story.versions.get(number) ?? 0);

/**
 * The events that can come next: the branch names a pull request it has not
 * merged, its next new one or one it named before; and while the one it
 * names is open, a new version of it, a reading of its checks, the captain's
 * approval of it, or the captain's merge of it, keeping the task open or not.
 */
function nextEvents(story: Story): Event[] {
  if (story.done) return [];
  const fresh = FIRST + story.versions.size;
  const notes: Event[] = [...story.versions.keys(), ...(fresh < FIRST + NUMBERS ? [fresh] : [])]
    .filter((number) => number !== story.current && !story.merged.has(number))
    .map((number) => ({ kind: "note", number }));
  if (story.current === undefined || story.merged.has(story.current)) return notes;
  return [
    ...notes,
    { kind: "push" },
    { kind: "read" },
    { kind: "approve" },
    { kind: "merge", after: "continue" },
    { kind: "merge", after: "close" },
  ];
}

function told(story: Story, event: Event): Story {
  const next: Story = {
    ...story,
    versions: new Map(story.versions),
    merged: new Map(story.merged),
    read: new Set(story.read),
  };
  const current = story.current;
  if (event.kind === "note") {
    next.current = event.number;
    if (!next.versions.has(event.number)) next.versions.set(event.number, 0);
  } else if (current !== undefined && event.kind === "push")
    next.versions.set(current, (story.versions.get(current) ?? 0) + 1);
  else if (current !== undefined && event.kind === "read") next.read.add(current);
  else if (current !== undefined && event.kind === "merge") {
    next.merged.set(current, { head: headNow(story, current), sha: mergeOf(current) });
    next.done = event.after === "close";
  }
  return next;
}

function orders(): Event[][] {
  const all: Event[][] = [];
  const walk = (story: Story, path: Event[]) => {
    const events = nextEvents(story);
    if (path.length === DEPTH || events.length === 0) {
      all.push(path);
      return;
    }
    for (const event of events) walk(told(story, event), [...path, event]);
  };
  walk(untold(), []);
  return all;
}

const named = (event: Event) =>
  event.kind === "note"
    ? `note #${event.number}`
    : event.kind === "merge"
      ? `merge (${event.after})`
      : event.kind;

function approve(
  world: SettleWorld,
  number: number,
  head: string,
  after: "close" | "continue",
  id: number,
) {
  seedDelivery(world.tasks, TASK, {
    mergeAuthorization: standingApproval({
      id: `approval-${id}`,
      target: { ...standingApproval().target, prNumber: number },
      approvedHead: head,
      after,
    }),
  });
}

/** The captain's click on the merge card of pull request `number` at `head`, which merges it at `sha`. */
async function clickMerge(world: SettleWorld, number: number, head: string, sha: string) {
  world.live.pull = {
    number,
    state: "open",
    merged: false,
    headSha: head,
    branch: BRANCH,
    base: "main",
    readiness: "clean",
  };
  world.merge = async (guard) => {
    const refusal = guard?.beforeDispatch(head);
    return refusal
      ? { ok: false, text: `Cannot merge: ${refusal}` }
      : { ok: true, text: `Merged #${number} on GitHub.`, receipt: { head, sha } };
  };
  await world.settle.reportCardSettle(TASK, "merge-pr");
}

function runner() {
  const world = settleWorld({ projectPath: tmpdir() });
  // The shared world starts on a pull request read before readings named
  // theirs; this one starts with none, so every reading is the real reader's.
  seedDelivery(world.tasks, TASK, {
    prNumber: undefined,
    headSha: undefined,
    ci: undefined,
    ciAt: undefined,
  });
  new ChangeStore(world.db).deleteFor(TASK);
  const forge = new FakeForge();
  forge.states = ["success"];
  const delivery = createChangeDelivery({
    tasks: world.tasks,
    repos: world.repos,
    forgeFor: () => forge,
  });
  let approvals = 0;
  const change = (number: number, headSha: string) => {
    forge.change = { number, url: pullUrl(number), branch: BRANCH, headSha, title: "fix: meter" };
    return { number, url: pullUrl(number), branch: BRANCH, headSha };
  };
  const apply = async (event: Event, story: Story) => {
    const current = story.current;
    if (current === undefined) throw new Error(`${named(event)} names no pull request`);
    const head = headNow(story, current);
    if (event.kind === "note" || event.kind === "push")
      delivery.checks.noteChange(TASK, { change: change(current, head), forge });
    else if (event.kind === "read") {
      change(current, head);
      await delivery.checks.checkOverall(TASK);
    } else if (event.kind === "approve") approve(world, current, head, "continue", ++approvals);
    else {
      approve(world, current, head, event.after, ++approvals);
      await clickMerge(world, current, head, mergeOf(current));
    }
  };
  return { world, apply };
}

function expectRules(world: SettleWorld, story: Story, trace: string) {
  const changes = world.tasks.changesFor(TASK);
  const lines = taskPullRequestsOf(changes, undefined);
  for (const [number, merge] of story.merged) {
    expect(
      changes.find(
        (change) => change.handle?.number === number && change.receipt?.outcome === "merged",
      )?.receipt,
      `rule 1, #${number}'s receipt after ${trace}`,
    ).toMatchObject({ outcome: "merged", head: merge.head, sha: merge.sha, by: "captain" });
    expect(
      lines.find((line) => line.number === number)?.merged,
      `rule 1, #${number}'s Info line after ${trace}`,
    ).toBe(true);
  }
  expect(
    captainMergeCommits(new ChangeStore(world.db).list(), "project")
      .map((merge) => merge.sha)
      .sort(),
    `rule 1, the captain's merges for project files after ${trace}`,
  ).toEqual([...story.merged.values()].map((merge) => merge.sha).sort());

  const current = story.current;
  if (current === undefined || story.merged.has(current)) return;
  const record = world.tasks.get(TASK);
  const own = world.tasks.changeFor(TASK);
  expect(own?.handle?.number, `rule 2, the own change after ${trace}`).toBe(current);
  expect(own?.receipt?.outcome, `rule 2, #${current}'s receipt after ${trace}`).not.toBe("merged");
  expect(record && currentReceipt(record), `rule 2, the receipt a close reads after ${trace}`).toBe(
    null,
  );
  expect(
    lines.find((line) => line.number === current),
    `rule 2, #${current}'s Info line after ${trace}`,
  ).toEqual({
    number: current,
    url: pullUrl(current),
    ...(story.read.has(current) ? { ci: "green" } : {}),
  });
}

it(`keeps every merge and reads each next pull request open in every order of up to ${DEPTH} events over ${NUMBERS} pull requests`, async () => {
  const cases = orders();
  for (const events of cases) {
    const { world, apply } = runner();
    let story = untold();
    for (const [index, event] of events.entries()) {
      story = told(story, event);
      await apply(event, story);
      expectRules(
        world,
        story,
        events
          .slice(0, index + 1)
          .map(named)
          .join(", "),
      );
    }
    if (story.done)
      expect(world.tasks.get(TASK), events.map(named).join(", ")).toMatchObject({
        status: "done",
        closedReason: "merged",
      });
    await freeSpentMemory();
  }
  expect(cases).toHaveLength(608);
}, 75_000);
