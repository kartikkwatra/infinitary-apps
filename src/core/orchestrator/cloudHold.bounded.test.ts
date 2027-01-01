import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { expect, it } from "vitest";
import { cloudCrew } from "../../../tests/helpers/cloudCrew";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";

// Formal verification (bounded check), intent: the approved plan for a cloud sandbox in Runs on.
// Rules: 1. "The place is set once at the start and only a move changes it." 2. "No code reaches an
// account without a yes for that project and account." 3. "A named sandbox never leads to a run
// elsewhere without the captain's yes."
// Bound: every order of up to 4 of the steps below, and of up to 4 more once the card asks, on one
// task of one project with one account, through the real supervisor, records, card and choice of account. The oracle is what the person
// said, kept by the test alone. Not reached: a restart between two steps, a second account, a task
// with a parent or a builder (taskRunsOn.bounded.test.ts), and two steps at one moment.

fakeCrewTimersEachTest();

const TASK = "links";

function world() {
  const h = cloudCrew();
  h.queue(TASK, "Repair links in the docs");
  return {
    ...h,
    says: { task: null as string | null, project: null as string | null },
    yes: false,
  };
}
type World = ReturnType<typeof world>;
const wanted = ({ says }: World) => says.task ?? says.project ?? RUNS_ON_THIS_MAC;

const says = (ask: string) => (w: World) => {
  if (w.says.task === ask || !w.name(TASK, ask)) return false;
  w.says.task = ask;
};
const project = (place: string | null) => (w: World) => {
  if (w.says.project === place) return false;
  w.repos.setRunsOn("tides", place);
  w.says.project = place;
};
/** Each step answers false when it changed nothing: what follows was then checked without it. */
const STEPS: Record<string, (w: World) => unknown> = {
  "the task is named for a cloud sandbox": says(CLOUD),
  "the task is named for this computer": says(RUNS_ON_THIS_MAC),
  "the project is set to Cloud sandbox": project(CLOUD),
  "the project is set to this computer": project(null),
  "the task is tried": (w) => w.supervisor.starts.dispatchQueuedTask(TASK),
  "Allow is pressed": (w) => {
    const card = w.ask();
    if (!card) return false;
    w.yes = true;
    w.supervisor.cardActions.act(card.id, "allow");
  },
  "Run on a computer is pressed": (w) => {
    const card = w.ask();
    if (!card) return false;
    w.supervisor.cardActions.act(card.id, "computer");
    w.says.task = RUNS_ON_THIS_MAC;
  },
  "the account is paused, or turned on": (w) => {
    w.account.paused = !w.account.paused;
    w.supervisor.starts.cloud.recheck();
  },
};
const LENGTH = 4;
const ASKING = ["the task is named for a cloud sandbox", "the task is tried"];

it("starts a task in a cloud sandbox only where it is named and allowed, never elsewhere instead, and leaves it there, in any order", {
  timeout: 300_000,
}, async () => {
  const seen = { orders: 0, cloud: 0, computer: 0, waited: 0 };
  const queue = [[], ASKING].flatMap((before) =>
    Object.keys(STEPS).map((step) => ({ before, order: [step] })),
  );
  for (let next = queue.pop(); next; next = queue.pop()) {
    const { before, order } = next;
    const w = world();
    let still = false;
    let place: string | undefined;
    for (const step of [...before, ...order]) {
      still = (await STEPS[step]?.(w)) === false;
      await tick();
      // A start that began reads and writes real files, which the fake clock does not wait for.
      while (w.tasks.get(TASK)?.status !== "open" && !w.sessionSpecs.length)
        await new Promise(setImmediate);
      const about = [...before, ...order].join(", ");
      const kept = w.tasks.get(TASK)?.runsIn ?? null;
      if (place === undefined && w.sessionSpecs.length) {
        place = w.opened.length ? CLOUD : RUNS_ON_THIS_MAC;
        expect(place, about).toBe(wanted(w));
        if (place === CLOUD) expect([w.yes, w.account.paused], about).toEqual([true, false]);
      }
      if (place === undefined) expect(w.opened, about).toEqual([]);
      else {
        expect(kept, about).toBe(place === CLOUD ? CLOUD : null);
        expect(w.sessionSpecs, about).toHaveLength(1);
      }
      if (w.waits(TASK) && place === undefined) seen.waited++;
    }
    if (!still && order.length < LENGTH)
      for (const step of Object.keys(STEPS)) queue.push({ before, order: [...order, step] });
    seen.orders++;
    if (place === CLOUD) seen.cloud++;
    if (place === RUNS_ON_THIS_MAC) seen.computer++;
    await w.supervisor.disposeAll();
    w.db.close();
    await freeSpentMemory();
  }
  // The orders reach tasks that start at each place, and tasks that wait.
  expect(seen.orders).toBeGreaterThan(1000);
  expect(seen.cloud).toBeGreaterThan(50);
  expect(seen.computer).toBeGreaterThan(100);
  expect(seen.waited).toBeGreaterThan(100);
});
