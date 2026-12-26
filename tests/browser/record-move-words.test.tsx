import type { InvokeResponse } from "@shared/ipc";
import type { ThisMac } from "@shared/thisMac";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * A task's Move to a computer, in a German window (INF-17464): "The record's
 * Move to a computer, Move to, Move, Cancel, Cancel move and Move without it
 * buttons, and the lines beside them (out of reach, how long ago, what stays
 * behind), read in the person's language from the catalog". Its picker opens
 * on a press, so it is read here; the row of a move that waits is read by
 * `RecordPaneChrome.test.tsx`.
 */

const TASK = "chart-harbour";
const inRecord = <T extends HTMLElement>(selector: string) =>
  document.querySelector<T>(`[data-task-record="${TASK}"] ${selector}`);
/** A button's visible words; a pending button keeps its pending words hidden beside them. */
const label = (button: Element) => {
  const shown = button.cloneNode(true) as Element;
  for (const hidden of shown.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return shown.textContent?.trim();
};
const slot = (name: string) =>
  [...(inRecord(`[data-record-slot="${name}"]`)?.querySelectorAll("button") ?? [])].map(label);
const picker = () => ({
  asks: inRecord('[role="radiogroup"] > span')?.textContent,
  computers: [...(inRecord('[role="radiogroup"]')?.querySelectorAll('[role="radio"]') ?? [])].map(
    label,
  ),
  leftBehind: inRecord("[data-record-move-left-behind]")?.textContent,
  cancel: slot("end"),
  move: slot("next"),
});

/** What `ComputerMoves.moveOptions` answers for a task whose computer, the Mac mini, went out of reach. */
const OPTIONS: InvokeResponse<"inf:task:move-options"> = {
  ok: true,
  from: "Mac mini",
  destinations: [
    { id: "this-mac", name: "this computer" },
    {
      id: "air",
      name: "MacBook Air",
      unavailable: "MacBook Air is out of reach.",
      unavailableSaid: { m: "recordMoveOutOfReach", a: { computer: "MacBook Air" } },
    },
  ],
  leftBehind: "It continues from commit 9f3c2ab.",
  leftBehindSaid: {
    m: "recordMoveLeavesBehindSince",
    a: {
      commit: "9f3c2ab",
      computer: "Mac mini",
      home: { m: "placeThisComputer" },
      ago: { m: "recordMoveMinutesAgo", a: { count: 1 } },
    },
  },
};

const STAYS =
  "Was nur Mac mini hat, bleibt dort: spätere Commits, nicht committete Änderungen, Dateien, die git nicht verfolgt, und die Dateien in ihren Aufgabenordnern dort.";

const CONTROLLING: ThisMac = {
  role: "view",
  name: "Studio",
  address: "192.168.1.20",
  joinedAt: Date.now() - 3_600_000,
  contact: "in-reach",
  readOnly: null,
  heardAt: Date.now(),
  caughtUp: 0,
};

test("Move to a computer and its picker read in the window's language", async () => {
  await openSize();
  const home = subscribed(await seededHome());
  const prefs = home["inf:shell:preferences"] as InvokeResponse<"inf:shell:preferences">;
  const bridge = fakeBridge({
    ...home,
    "inf:shell:preferences": {
      ...prefs,
      appearance: { ...prefs.appearance, language: "de" },
    },
    "inf:task:move-options": OPTIONS,
  });
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("the seeded home answers its task's record");
  bridge.answer("inf:tasks:detail", (...request) => ({ ...detailOf(...request), movable: true }));
  await openWindow(bridge);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openRecord(TASK);

  await expect
    .poll(() => inRecord("[data-record-move-open]")?.textContent)
    .toContain("Auf Computer verschieben");
  await userEvent.click(inRecord("[data-record-move-open]") as HTMLElement);
  await expect.poll(picker).toEqual({
    asks: "Verschieben auf",
    computers: ["diesen Computer", "MacBook Air"],
    leftBehind: `Sie macht mit dem Commit 9f3c2ab weiter, der vor 1 Minute von diesem Computer geholt wurde. ${STAYS}`,
    cancel: ["Abbrechen"],
    move: ["Ohne das verschieben"],
  });
  expect(inRecord('[data-record-move-to="air"]')?.getAttribute("aria-description")).toBe(
    "MacBook Air ist außer Reichweite.",
  );

  // docs/view.md, "The first mate's own words": a window that controls the
  // first mate from another computer names its computer, never this one.
  bridge.push("inf:devices:this-mac", CONTROLLING);
  await expect.poll(() => picker().computers).toEqual(["Studio", "MacBook Air"]);
  expect(picker().leftBehind).toBe(
    `Sie macht mit dem Commit 9f3c2ab weiter, der vor 1 Minute von Studio geholt wurde. ${STAYS}`,
  );
});
