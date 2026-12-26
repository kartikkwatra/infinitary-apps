import * as m from "@shared/i18n/messages.generated";
import { expect } from "vitest";
import { userEvent } from "vitest/browser";
import { notesWindow } from "./notesPanel";
import { expectSlicesCover, sequencesFrom, settle } from "./panelRemoveSequences";
import { openSize, openWindow } from "./window";

/**
 * Formal verification, rule 2 on the main window (the captain's report that
 * a panel could not be removed by hand, and the approved plan's question
 * before every removal): a panel is removed only after Remove is pressed in
 * its question. Bounded: every sequence of up to three of the inputs a
 * person gives the window - a press on the panel's header, a move over the
 * remove zone, the rail or elsewhere, letting go, Escape, ⌫, Enter, Tab,
 * Cancel, Remove and the window losing focus - run through the real drag,
 * the chevron's keys and the question, counting the window's remove
 * requests. `src/renderer/src/plugins/panelRemoveFlow.test.ts` carries the
 * same rule over six steps of the question's own inputs.
 *
 * Each step's oracle is read from the window before the step: a request
 * goes out exactly when the question asks and the step is a press on its
 * Remove, or Enter with focus on Remove; and a question opens only on
 * letting go over the lit zone or ⌫ on the panel's chevron. The core's
 * answer refuses, so the question's refusal is among the states reached.
 *
 * The sequences run in the slices below, each from its own test file
 * `panel-remove-inputs-<slice>.test.tsx` (./panelRemoveSequences.ts).
 */

const INPUTS = [
  "press",
  "zone",
  "rail",
  "elsewhere",
  "up",
  "Escape",
  "Backspace",
  "Enter",
  "Tab",
  "cancel",
  "remove",
  "blur",
] as const;
type Input = (typeof INPUTS)[number];

/** Each slice holds a first input that reaches Remove within three steps, so every slice sends a request. */
const SLICES = {
  "press-zone": ["press", "zone"],
  "rail-elsewhere": ["rail", "elsewhere"],
  "up-escape": ["up", "Escape"],
  "backspace-enter": ["Backspace", "Enter"],
  "tab-cancel": ["Tab", "cancel"],
  "remove-blur": ["remove", "blur"],
} as const satisfies Record<string, readonly Input[]>;

type Point = { x: number; y: number };

const header = () => document.querySelector<HTMLElement>('[data-side-panel="notes"] header');
const chevron = () =>
  document.querySelector<HTMLButtonElement>(
    '[data-side-panel="notes"] header [data-side-panel-chevron]',
  );
const question = () => document.querySelector<HTMLElement>("[data-panel-remove-question]");
const button = (words: string) =>
  [...(question()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    // A pending-capable button also holds its pending words, after its own.
    (candidate) => candidate.textContent?.startsWith(words),
  ) ?? null;
const held = () => document.documentElement.hasAttribute("data-panel-dragging");
const zone = () => document.querySelector<HTMLElement>("[data-panel-remove-zone]");

function pointer(type: string, at: Point): void {
  const init = {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    isPrimary: true,
    clientX: at.x,
    clientY: at.y,
  };
  const target = type === "pointerdown" ? header() : document.body;
  target?.dispatchEvent(new PointerEvent(type, init));
}

function centre(element: Element): Point {
  const box = element.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

/**
 * Opens the window and gives it every sequence of the slice, checking each
 * step's oracle; answers how many sequences ran and the remove requests the
 * window sent.
 */
export async function windowRemovals(
  slice: keyof typeof SLICES,
): Promise<{ checked: number; sent: unknown[][] }> {
  expectSlicesCover(INPUTS, SLICES);
  const bridge = notesWindow(() => ({ refused: "other-version" }));
  bridge.answer("inf:plugins:remove", () => ({ removed: false, why: "unknown" }));
  await openSize();
  await openWindow(bridge);
  await expect.poll(chevron).not.toBeNull();

  // Where the person's moves go: the zone as the drag draws it, the rail
  // below the panel, and the middle of the window.
  const handle = header() as HTMLElement;
  const start = centre(handle);
  pointer("pointerdown", start);
  pointer("pointermove", { x: start.x + 200, y: start.y + 200 });
  await settle();
  const drawnZone = zone();
  if (!drawnZone) throw new Error("holding the panel drew no remove zone");
  const points: Record<"zone" | "rail" | "elsewhere", Point> = {
    zone: centre(drawnZone),
    rail: { x: start.x, y: start.y + 200 },
    elsewhere: { x: window.innerWidth / 2, y: window.innerHeight / 3 },
  };
  pointer("pointerup", points.elsewhere);
  await settle();

  let last: Point = start;
  const give = async (input: Input) => {
    switch (input) {
      case "press":
        last = start;
        pointer("pointerdown", last);
        break;
      case "zone":
      case "rail":
      case "elsewhere":
        last = points[input];
        pointer("pointermove", last);
        break;
      case "up":
        pointer("pointerup", last);
        break;
      case "cancel":
        button(m.panelRemoveCancel())?.click();
        break;
      case "remove":
        button(m.panelRemoveConfirm())?.click();
        break;
      case "blur":
        window.dispatchEvent(new Event("blur"));
        break;
      default:
        await userEvent.keyboard(`{${input}}`);
    }
    await settle();
  };

  const reset = async () => {
    if (held()) window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 }));
    for (let tries = 0; question() && tries < 5; tries += 1) {
      (button(m.panelRemoveOk()) ?? button(m.panelRemoveCancel()))?.click();
      await settle();
    }
    expect(question()).toBeNull();
    chevron()?.focus();
    expect(document.activeElement).toBe(chevron());
    last = start;
    await settle();
  };

  const sent = () => bridge.requests("inf:plugins:remove") as unknown[][];
  let checked = 0;
  const run = async (sequence: readonly Input[]) => {
    await reset();
    for (const input of sequence) {
      const asking = question() !== null && button(m.panelRemoveConfirm()) !== null;
      const removeButton = button(m.panelRemoveConfirm());
      const onRemove = removeButton !== null && document.activeElement === removeButton;
      const pending = removeButton?.getAttribute("aria-busy") === "true";
      const lit = zone()?.hasAttribute("data-lit") === true;
      const onChevron = document.activeElement === chevron();
      const open = question() !== null;
      const before = sent().length;
      await give(input);
      const expected =
        asking && !pending && (input === "remove" || (input === "Enter" && onRemove)) ? 1 : 0;
      expect(sent().length - before, `${sequence.join(" ")} at ${input}`).toBe(expected);
      if (!open && question() !== null) {
        expect(
          (input === "up" && lit) || (input === "Backspace" && onChevron),
          `${sequence.join(" ")}: asked at ${input}`,
        ).toBe(true);
      }
    }
    checked += 1;
  };

  for (const sequence of sequencesFrom(INPUTS, SLICES[slice])) await run(sequence);
  return { checked, sent: sent() };
}
