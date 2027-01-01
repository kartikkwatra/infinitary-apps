import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HourlyLimit } from "../../../tests/helpers/hourlyLimit";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { OWNER, PROJECT, type WatchedRunFixture } from "../../../tests/helpers/watchedGitHub";
import { FIRST_PULL, MINUTE, move, START, watchWorld } from "../../../tests/helpers/watchWorld";
import type { Forge } from "../forge/forge";

/**
 * INF-21728's approved fix: every waiting pull request is still checked every
 * five minutes, many in one request, and only those that changed are read
 * whole. The real check watcher, round, check reader, count of calls and
 * GitHub client over a stand-in GitHub; which changes a question notices is
 * `waitingPulls.bounded.test.ts`'s.
 */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type World = ReturnType<typeof watchWorld>;

/** Two whole passes, after which nothing about any pull request is unread. */
async function settled(count: number, options: Parameters<typeof watchWorld>[1] = {}) {
  const w = watchWorld(count, { ...options, waiting: true });
  for (const minute of [0, 5]) await w.tick(minute);
  return w;
}

const wholeReads = (made: Awaited<ReturnType<World["tick"]>>) =>
  made.filter(({ path }) => /\/pulls|\/commits\/|\/actions\//.test(path)).map(({ path }) => path);

it("asks about 45 unchanged pull requests in two requests, and records each reading as before", async () => {
  const w = await settled(45);
  const made = await w.tick(10);
  expect(made.filter(({ path }) => path === "/graphql")).toHaveLength(2);
  expect(made.filter(({ counted }) => counted)).toEqual([]);
  expect(wholeReads(made)).toEqual([]);
  for (const id of w.taskIds)
    expect(w.tasks.get(id)?.delivery).toMatchObject({ ci: "red", ciAt: START + 10 * MINUTE });
});

it("tells of a merge and of passed checks on the pass that follows them, reading only those whole", async () => {
  const w = await settled(4);
  const [, passed, merged] = w.taskIds as [string, string, string];
  const told = w.woken(passed, "checks-settled").length;
  move(w.runs[1] as WatchedRunFixture, "passed", 9);
  w.control.pulls[FIRST_PULL + 2] = { state: "closed", merged: true };
  const made = await w.tick(10);
  expect(w.merged).toEqual([merged]);
  expect(w.woken(passed, "checks-settled").slice(told)).toMatchObject([
    { outcome: "observed", checks: [{ name: "unit-tests", state: "success" }] },
  ]);
  const quiet = [w.runs[0], w.runs[3]] as WatchedRunFixture[];
  for (const run of quiet)
    expect(
      wholeReads(made).filter((path) => path.includes(run.head) || path.includes(`${run.pull}`)),
    ).toEqual([]);
});

it("names the refresh's calls in the hour's line of the calls log", async () => {
  const w = watchWorld(3, { waiting: true });
  w.control.limits = {
    rest: new HourlyLimit(15_000, Date.now, "core"),
    graphql: new HourlyLimit(10_000, Date.now, "graphql"),
    points: () => 1,
  };
  let rest = 0;
  for (const minute of [0, 5, 10, 15])
    rest += (await w.tick(minute)).filter(({ counted }) => counted).length;
  await w.tick(75);
  expect(rest).toBeGreaterThan(0);
  expect(w.callsLog.toSorted()).toEqual([
    expect.stringContaining(
      `core: highest ${rest} of 15000 in the hour; watches 0, waiting pull requests ${rest}, batch line 0, other app work 0, tasks 0,`,
    ),
    expect.stringContaining(
      "graphql: highest 4 of 10000 in the hour; watches 0, waiting pull requests 4, batch line 0, other app work 0, tasks 0,",
    ),
  ]);
});

it("reads whole after a crewmate's turn, whose push the last question cannot know", async () => {
  const w = await settled(1);
  const [id] = w.taskIds as [string];
  w.tasks.turns.endIdle(id);
  w.tasks.turns.markIdle(id, { at: START + 5 * MINUTE + 1 });
  const made = await w.tick(6);
  expect(made.filter(({ path }) => path === "/graphql")).toEqual([]);
  expect(wholeReads(made)).toContain(`/repos/${OWNER}/${PROJECT}/pulls/${FIRST_PULL}`);
});

it("lets a kept merge read GitHub afresh, though the refresh that ran it did not", async () => {
  const reads: Promise<unknown>[] = [];
  const w = watchWorld(1, {
    waiting: true,
    onKept: async (forge: Forge) => {
      reads.push(Promise.resolve(forge.pull?.(FIRST_PULL)));
    },
  });
  const [id] = w.taskIds as [string];
  const [run] = w.runs as [WatchedRunFixture];
  move(run, "passed", 0);
  seedDelivery(w.tasks, id, {
    mergeAuthorization: {
      version: 1,
      id: "kept-1",
      generation: 1,
      issuer: "captain",
      at: 1,
      card: { id: "card-merge", offerId: "offer-1", actionId: "merge" },
      target: {
        repoId: "infinitary-meter",
        host: "github.com",
        owner: OWNER,
        name: PROJECT,
        prNumber: FIRST_PULL,
        branch: run.branch,
        delivery: "direct-pr",
        method: "squash",
      },
      approvedHead: run.head,
      lineage: [],
      proceedWithOpen: false,
      status: "standing",
      waiting: { on: "protected", head: run.head, at: 1 },
    },
  });
  for (const minute of [0, 5]) await w.tick(minute);
  const before = reads.length;
  const made = await w.tick(10);
  await Promise.all(reads);
  expect(reads.length).toBe(before + 1);
  expect(wholeReads(made)).toEqual([`/repos/${OWNER}/${PROJECT}/pulls/${FIRST_PULL}`]);
});

it("reads each pull request whole on a host that cannot say which changed", async () => {
  const w = watchWorld(2, { waiting: true });
  (w.forge as Forge).waitingPulls = undefined as never;
  for (const minute of [0, 5]) await w.tick(minute);
  const made = await w.tick(10);
  expect(made.filter(({ path }) => path === "/graphql")).toEqual([]);
  for (const { pull } of w.runs)
    expect(wholeReads(made)).toContain(`/repos/${OWNER}/${PROJECT}/pulls/${pull}`);
});
