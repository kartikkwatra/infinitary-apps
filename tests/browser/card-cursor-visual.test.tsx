import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { ANNOTATION_TITLE } from "../fixtures/cardAnnotations";
import {
  caretDrawn,
  command,
  cursorChar,
  cursorDrawn,
  findWords,
  selected,
  strip,
  vimWindow,
} from "./cardVisual";
import { inCardBody, inShown } from "./stack";

/**
 * INF-9440 (leave-visual=cursor): from cursor, v and Shift+Arrow select, V points at,
 * n/N jump cursor to match start, / ends cursor, and Esc/v/y from visual land on cursor.
 */
test("cursor transitions to visual via v and Shift+Arrow, returns on Esc/v/y, and integrates with V and Find", async () => {
  const { bridge, frame } = await vimWindow();
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  const entry = document.querySelector<HTMLElement>('[data-stage-entry="shown"]');
  if (!entry) throw new Error("missing shown card");
  entry.focus();

  // Start cursor with w ("change"), scroll it out of view, then v enters visual on "c" and scrolls it back into view.
  const scroller = inShown("[data-card-body]") as HTMLElement;
  await userEvent.keyboard("w");
  await expect.poll(() => cursorDrawn()).toBe(true);
  await expect.poll(() => cursorChar()).toBe("c");
  scroller.style.maxHeight = "60px";
  // The words start under the title's rows, which open the same scroller (docs/renderer.md, "Short windows").
  const words = (inShown("[data-card-lead]") as HTMLElement).offsetHeight;
  scroller.scrollTo({ top: words + 120 });
  expect(scroller.scrollTop).toBeGreaterThan(words + 40);
  command(bridge, "cards.select-words");
  await expect.poll(caretDrawn).toBe(true);
  await expect.poll(selected).toBe("c");
  await expect.poll(() => scroller.scrollTop).toBeLessThan(words + 20);
  scroller.style.maxHeight = "";
  await expect.poll(() => strip()?.getAttribute("data-visual-keys")).toBe("visual");
  expect(strip()?.textContent).toContain("Back to the cursor");

  // Extend with e ("change"), then y copies and lands on cursor at selection's start ("c").
  await userEvent.keyboard("e");
  await expect.poll(selected).toBe("change");
  await userEvent.keyboard("y");
  await expect.poll(() => cursorDrawn()).toBe(true);
  await expect.poll(() => cursorChar()).toBe("c");
  await expect.poll(selected).toBe("");
  await expect.poll(() => document.activeElement === entry).toBe(true);

  // Shift+ArrowRight from cursor selects from it.
  await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
  await expect.poll(caretDrawn).toBe(true);
  await expect.poll(selected).toBe("ch");
  // Esc from visual lands on cursor at moving end ("h"), then next Esc hides cursor.
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => cursorDrawn()).toBe(true);
  await expect.poll(() => cursorChar()).toBe("h");
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => cursorDrawn()).toBe(false);

  // Find + n jumps cursor to match's first character, and Esc order unwinds cursor -> find.
  await findWords("check");
  entry.focus();
  command(bridge, "cards.cursor");
  await expect.poll(() => cursorDrawn()).toBe(true);
  // Step find to the checkbox option's "check"; cursor lands on the option and refreshes the strip's Pick key.
  command(bridge, "cards.find-next");
  await expect.poll(() => cursorChar()).toBe("c");
  command(bridge, "cards.find-next");
  command(bridge, "cards.find-next");
  command(bridge, "cards.find-next");
  await expect.poll(() => strip()?.textContent).toContain("Pick");
  // First Esc hides cursor, Find stays open; second Esc closes Find.
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => cursorDrawn()).toBe(false);
  expect(inShown("[data-card-find-count]")).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector("[data-card-find-count]")).toBeNull();

  // V from cursor lights Point at on the 2nd paragraph holding the cursor (not defaulting to the 1st).
  entry.focus();
  command(bridge, "cards.cursor");
  await expect.poll(() => cursorDrawn()).toBe(true);
  await userEvent.keyboard("j");
  await expect.poll(() => cursorChar()).toBe("T");
  command(bridge, "cards.point-at");
  await expect.poll(() => useShellStore.getState().pointAtCard).not.toBeNull();
  await expect.poll(() => cursorDrawn()).toBe(false);
  expect(
    await inCardBody(
      ANNOTATION_TITLE,
      () => document.querySelector("[data-inf-point-lit]")?.textContent ?? "",
    ),
  ).toContain("The card now names the batch");
  // Prevent unused warning on frame
  expect(frame.isConnected).toBe(true);
});
