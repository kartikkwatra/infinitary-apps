import type { Card } from "@shared/cards";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { type AheadItem, NewVersionOffers } from "./newVersionOffers";
import { shareMarker, TAKE_BACK_MARKER } from "./shareFromApp";

/**
 * What every window is told of an offer as a share opens and closes (the ask:
 * "an item that is not shared shows no offer", and it works "on every window
 * and phone that shows the card"; docs/listing-share.md, "Offered when a
 * change is finished"). The home also reads its cards for itself, which sends
 * them to nobody, so each story runs with such a reading at none of its
 * moments, at each one alone and at every one.
 */

const COMMIT = "4f1c0de2b7a94c55a0f3d6e8b1c27f90a3e5d614";
const CLOCK: AheadItem = {
  kind: "panel",
  id: "tokyo-clock",
  name: "Tokyo",
  version: "1.0.0",
  commits: [COMMIT],
};
const { commits: _, ...OFFERED } = CLOCK;
const NOTE: Pick<Card, "author" | "actions" | "taskId"> = {
  author: "crewmate",
  actions: [],
  taskId: "changes",
};

const ticks = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** A home whose crewmate changed a shared clock; `readsAt` names the moments something reads its cards. */
async function home(readsAt: (moment: number) => boolean) {
  const tasks = new TaskService({ db: freshDatabase() });
  for (const id of ["changes", "shares"]) seedTask(tasks, { id, title: id, status: "idle" });
  tasks.note("changes", "Committed the clock.", { news: true, data: { commit: COMMIT } });
  let listed: AheadItem[] = [CLOCK];
  let answer = () => {};
  let sent: Card["newVersions"];
  let moment = 0;
  /** A moment something may read the cards at. */
  const gap = () => {
    if (readsAt(moment++)) offers.of(NOTE);
  };
  const relist = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        answer = resolve;
      }),
  );
  const send = () => {
    sent = offers.of(NOTE);
  };
  const offers: NewVersionOffers = new NewVersionOffers({
    ahead: async () => listed,
    tasks,
    relist,
    // Cards go out a moment after a redraw is asked for.
    redraw: () => setImmediate(send),
  });
  tasks.onChange((change) => {
    offers.heard(change);
    gap();
  });
  send();
  await offers.refresh();
  gap();
  await ticks();
  return {
    tasks,
    relist,
    gap,
    send,
    sent: () => sent,
    moments: () => moment,
    /** The public list as read again, whose answer asks for a second reading as the home's does. */
    listAnswers: async (next: AheadItem[]) => {
      listed = next;
      void offers.refresh();
      answer();
      for (let i = 0; i < 16; i++) {
        await Promise.resolve();
        gap();
        if (i === 1) void offers.refresh();
      }
      await ticks();
    },
  };
}

const MOMENTS = 48;
/** No reading, one at each of the story's moments, and one at all of them. */
const READINGS: [string, (moment: number) => boolean][] = [
  ["none", () => false],
  ...Array.from({ length: MOMENTS }, (_, at): [string, (moment: number) => boolean] => [
    `at moment ${at}`,
    (moment) => moment === at,
  ]),
  ["at every moment", () => true],
];

describe("the offer as a share opens and closes, with the cards read", () => {
  it.each(READINGS)("%s: every window is told each change", async (_name, readsAt) => {
    const { tasks, relist, gap, send, sent, moments, listAnswers } = await home(readsAt);
    expect(sent()).toEqual([OFFERED]);

    tasks.replaceMarkers("shares", [shareMarker(CLOCK)], "host");
    gap();
    await ticks();
    expect(sent()).toEqual([{ ...OFFERED, preparing: true }]);

    // A close draws the cards at once, before anything reads the list.
    tasks.close("shares", { status: "done", reason: "finished", actor: "firstmate" });
    send();
    expect(sent()).toBeUndefined();
    gap();
    await ticks();
    // More work on the crewmate's task while the list is read asks for it no second time.
    tasks.note("changes", "Read the clock again.", { news: false });
    await ticks();
    expect(sent()).toBeUndefined();
    expect(relist).toHaveBeenCalledTimes(1);

    // The share was not published, so the change still waits for a version.
    await listAnswers([CLOCK]);
    expect(sent()).toEqual([OFFERED]);

    // The change is kept to oneself: nothing else changes the card.
    await listAnswers([]);
    expect(sent()).toBeUndefined();
    // Each moment had its own turn above.
    expect(moments()).toBeLessThanOrEqual(MOMENTS);
  });

  it("offers an item just taken back at no moment", async () => {
    const { tasks, send, sent, listAnswers } = await home(() => false);
    tasks.replaceMarkers("shares", [shareMarker(CLOCK), TAKE_BACK_MARKER], "host");
    await ticks();
    expect(sent()).toBeUndefined();
    tasks.close("shares", { status: "done", reason: "finished", actor: "firstmate" });
    send();
    expect(sent()).toBeUndefined();
    await ticks();
    expect(sent()).toBeUndefined();
    await listAnswers([]);
    expect(sent()).toBeUndefined();
  });

  // The item had no unshared change while its task was open, so nothing but
  // the close itself could ask for the list.
  it.each([
    ["taken back while level", true, false, [TAKE_BACK_MARKER]],
    ["shared for the first time", false, true, []],
  ] as const)("goes by the list as it is now for an item %s and then changed", async (...story) => {
    const [, before, after, asked] = story;
    const tasks = new TaskService({ db: freshDatabase() });
    for (const id of ["changes", "shares"]) seedTask(tasks, { id, title: id, status: "idle" });
    let held: boolean = before;
    let changed = false;
    let sent: Card["newVersions"];
    const offers = new NewVersionOffers({
      ahead: async () => (held && changed ? [CLOCK] : []),
      tasks,
      relist: async () => {
        held = after;
      },
      redraw: () =>
        setImmediate(() => {
          sent = offers.of(NOTE);
        }),
    });
    tasks.onChange((change) => offers.heard(change));
    sent = offers.of(NOTE);
    await offers.refresh();
    tasks.replaceMarkers("shares", [shareMarker(CLOCK), ...asked], "host");
    await ticks();
    tasks.close("shares", { status: "done", reason: "finished", actor: "firstmate" });
    await ticks();

    changed = true;
    tasks.note("changes", "Committed the clock.", { news: true, data: { commit: COMMIT } });
    await ticks();
    expect(sent).toEqual(after ? [OFFERED] : undefined);
  });
});
