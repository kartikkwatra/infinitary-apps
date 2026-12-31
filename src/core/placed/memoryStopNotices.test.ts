import { FIRSTMATE_SESSION_ID } from "@shared/firstmateSession";
import type { MemoryStopped } from "@shared/memoryStopped";
import { expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { renderWake, type TypedWake } from "../orchestrator/wakes";
import { InboxStore } from "../storage/inboxStore";
import { MemoryStopNotices } from "./memoryStopNotices";

/**
 * INF-24056's approved plan: "then tell its crewmate", once, wherever the
 * stop was made. Who hears it is asserted here on the home's real store; the
 * words are wakes.words.crewmate.jobs.test.ts's.
 */

const STOP: MemoryStopped = {
  id: "0a3cf0b4-6fd5-4a0b-9d5c-5b2b8f1c9b77",
  at: new Date(2026, 11, 30, 13, 36).getTime(),
  owner: "795ec4ec",
  heldBytes: 82_248_623_718,
  most: { name: "esbuild", count: 2 },
};
const LINE = "Infinitary stopped esbuild on Studio Mac: almost out of memory";

function home(
  inbox: InboxStore,
  {
    places = { [STOP.owner]: "studio-mac" } as Record<string, string | null>,
    takes = true,
    scheduler = true,
  } = {},
) {
  const steered: [string, TypedWake][] = [];
  const firstmate: TypedWake[] = [];
  const activity: [string, string][] = [];
  const general: string[] = [];
  const notices = new MemoryStopNotices({
    placeOf: (taskId) => places[taskId],
    woken: (taskId, once) => inbox.woken(taskId, once),
    recordOnce: (once) => inbox.recordOnce("", once),
    activity: (taskId, { text }) => activity.push([taskId, text]),
    general: ({ text }) => general.push(text),
    steer: (taskId, wake) => {
      steered.push([taskId, wake]);
      if (takes) inbox.recordOnce(taskId, wake.once ?? "");
    },
    notify: (wake) => (inbox.recordOnce("", wake.once ?? "") ? firstmate.push(wake) : null),
    labelOf: (id) => (id === "studio-mac" || id === null ? "Studio Mac" : undefined),
    schedulerOn: () => scheduler,
  });
  return { notices, steered, firstmate, activity, general };
}

function withInbox(run: (inbox: InboxStore) => void): void {
  const db = freshDatabase();
  try {
    run(new InboxStore(db));
  } finally {
    db.close();
  }
}

it("tells a stopped program's crewmate once and says it once in Activity, also when it is said again after a restart", () =>
  withInbox((inbox) => {
    const first = home(inbox);
    expect(first.notices.heard("studio-mac", STOP)).toBe(true);
    expect(first.steered).toEqual([
      [
        "795ec4ec",
        {
          facts: {
            kind: "memory-stopped",
            label: "Studio Mac",
            line: true,
            stop: { at: STOP.at, heldBytes: STOP.heldBytes, most: STOP.most },
          },
          once: `memory-stopped:${STOP.id}`,
        },
      ],
    ]);
    expect(first.activity).toEqual([["795ec4ec", LINE]]);
    const again = home(inbox);
    expect(again.notices.heard("studio-mac", STOP)).toBe(true);
    expect([again.steered, again.activity, again.general]).toEqual([[], [], []]);
  }));

it("asks to hear it again while the crewmate's lane did not take it, or the computer is not known", () =>
  withInbox((inbox) => {
    const { notices, activity } = home(inbox, { takes: false });
    expect(notices.heard("studio-mac", STOP)).toBe(false);
    expect(notices.heard("another-mac", STOP)).toBe(false);
    expect(activity).toEqual([]);
  }));

it.each([
  { whose: "a closed task", owner: STOP.owner, places: {} },
  {
    whose: "a task on another computer",
    owner: STOP.owner,
    places: { [STOP.owner]: "travel-mac" },
  },
  {
    whose: "a task on the first mate's own computer",
    owner: STOP.owner,
    places: { [STOP.owner]: null },
  },
  { whose: "the first mate", owner: FIRSTMATE_SESSION_ID, places: {} },
])(
  "takes a computer's stop for $whose, says it once in the general Activity and wakes nobody",
  ({ owner, places }) =>
    withInbox((inbox) => {
      const { notices, steered, firstmate, general } = home(inbox, { places });
      expect([1, 2].map(() => notices.heard("studio-mac", { ...STOP, owner }))).toEqual([
        true,
        true,
      ]);
      expect([steered, firstmate]).toEqual([[], []]);
      expect(general).toEqual([LINE]);
    }),
);

it("tells the first mate of its own command, once", () =>
  withInbox((inbox) => {
    const { notices, steered, firstmate, general } = home(inbox);
    const own = { ...STOP, owner: FIRSTMATE_SESSION_ID };
    expect([1, 2].map(() => notices.heard(null, own))).toEqual([true, true]);
    expect(steered).toEqual([]);
    expect(firstmate).toMatchObject([{ facts: { firstmate: true } }]);
    expect(general).toEqual([LINE]);
  }));

it("names no heavy-run line where the System resource scheduler is off", () =>
  withInbox((inbox) => {
    const { notices, steered } = home(inbox, { scheduler: false });
    notices.heard("studio-mac", STOP);
    const wake = steered[0]?.[1];
    if (!wake) throw new Error("nobody was told");
    expect(renderWake(wake)).toContain("It held 76.60 GB");
    expect(renderWake(wake)).not.toMatch(/line|infinitary-load-axi/);
  }));
