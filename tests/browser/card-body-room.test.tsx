import { DECLINE_ACTION_ID } from "@shared/cardLeave";
import type { Card } from "@shared/cards";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { CARD_FILE_WORDS, cardFilesAllWords } from "../../src/renderer/src/cards/cardFileWords";
import { FIELD_KEEPS } from "../../src/renderer/src/cards/footerLift";
import { fakeBridge } from "./bridge";
import { ACTIONS, BODY, box, FILES, frames, part, shown, TASK_TITLE, TITLE } from "./cardBodyRoom";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, inCardBody, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * Issue #627: on a wide decision card with files, an outside user saw only
 * about two lines of the card's own words; the header, three file rows and
 * the reply box with two rows of buttons took the rest, and the top line of
 * the words sat cut under the line above it. They expected the words they
 * decide from to take most of the card. Built as INF-9659's plan with the
 * captain's picks: the body's top air outside its scroller with a fade, two
 * or more files folded to one named row only when the body scrolls, the You
 * asked label and bubble on one row, and the count and Decline beside the
 * field only when the buttons would need two rows. Data: the issue's card,
 * an intake round's decision with three questions, three notes files and
 * three choices, about a message that held only a picture.
 */

/** The words the issue's card had room for once nothing above or below it took more than it needs. */
const LINES_AT = [
  { width: 1200, height: 800, lines: 8 },
  { width: 1200, height: 640, lines: 5 },
];
/** The air between the line above the body and its words (ResponseCard's body). */
const BODY_AIR = 12;

/** Lines of the body's words in sight, at their own line height: the frame as the body's scroller and the middle clip it. */
function bodyLines(lineHeight: number): number {
  const body = shown("[data-card-body]") as HTMLElement;
  const frame = body.querySelector("iframe") as HTMLIFrameElement;
  const middle = part("[data-card-middle]") as HTMLElement;
  const top = Math.max(box(frame).top, box(body).top, box(middle).top);
  const bottom = Math.min(box(frame).bottom, box(body).bottom, box(middle).bottom);
  return Math.max(0, bottom - top) / lineHeight;
}

/**
 * Where the footer's count and Decline stand, how many rows the buttons' row
 * takes, and whether its buttons fit one row at their whole labels' widths.
 */
function footer() {
  const comment = part("[data-card-comment-row]") as HTMLElement;
  const actions = part("[data-card-actions]") as HTMLElement;
  const buttons = [...actions.querySelectorAll("button")];
  const tops = new Set(buttons.map((b) => Math.round(box(b).top)));
  const field = comment.querySelector("[data-card-reply]") as HTMLElement;
  const style = getComputedStyle(actions);
  const room =
    actions.clientWidth -
    Number.parseFloat(style.paddingInlineStart) -
    Number.parseFloat(style.paddingInlineEnd);
  const oneRow =
    buttons.reduce((sum, b) => sum + box(b).width, 0) +
    Number.parseFloat(style.columnGap) * (buttons.length - 1);
  return {
    lifted: comment.querySelector("[data-card-declines]") !== null,
    countLifted: comment.querySelector("[data-card-footer-queue]") !== null,
    rows: tops.size,
    fits: oneRow <= room + 0.5,
    field: box(field).width,
  };
}

test("the issue's card gives its words the room: folded files, one-row asked line, count and Decline beside the field, and a faded top edge", async () => {
  const home = subscribed(
    await seededHome({
      title: TITLE,
      taskTitle: TASK_TITLE,
      body: BODY,
      files: FILES,
      actions: ACTIONS,
    }),
  );
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  bridge.answer("inf:cards:saved-files", { files: [], batch: null });
  await page.viewport(1200, 800);
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();
  await bodyDrawn(TITLE);
  const lineHeight = await inCardBody(TITLE, () =>
    Number.parseFloat(getComputedStyle(document.querySelector("p") as Element).lineHeight),
  );

  // Section: at the default window and at 1200 x 640, the body shows its floor of lines.
  for (const size of LINES_AT) {
    await page.viewport(size.width, size.height);
    await stageAtRest();
    await frames(10);
    expect(bodyLines(lineHeight), `${size.width} x ${size.height}`).toBeGreaterThanOrEqual(
      size.lines,
    );
  }
  await page.viewport(1200, 800);
  await stageAtRest();
  await frames(10);

  // Section: the body scrolls, so the three files fold to one row that names them all.
  const files = shown("[data-card-files]") as HTMLElement;
  expect(files.getAttribute("data-card-files")).toBe("named");
  expect(files.querySelectorAll("[data-card-file]")).toHaveLength(0);
  const count = files.querySelector("[data-card-files-count-line]") as HTMLElement;
  expect(count.textContent).toContain(cardFilesAllWords(FILES.length));
  for (const file of FILES) expect(count.textContent).toContain(file.name);
  const buttons = [...files.querySelectorAll("button")].map((b) => b.textContent?.trim());
  expect(buttons).toEqual([CARD_FILE_WORDS.showAll, CARD_FILE_WORDS.saveAll]);

  // Section: beside the choices the count and Decline would need a second row, so they stand beside the field.
  const lifted = footer();
  expect(lifted).toMatchObject({ lifted: true, countLifted: true, rows: 1 });
  expect(lifted.field).toBeGreaterThanOrEqual(FIELD_KEEPS);

  // Section: the You asked label and its bubble share one row.
  const label = shown("[data-card-asked-label]") as HTMLElement;
  const bubble = shown("[data-question-bubble]") as HTMLElement;
  expect(box(bubble).top).toBeLessThan(box(label).bottom);
  expect(box(bubble).left).toBeGreaterThan(box(label).right);

  // Section: the body's words stand 12 px under the asked line; scrolled, both go up together
  // under the head, and the top edge fades only then.
  const body = shown("[data-card-body]") as HTMLElement;
  const words = body.querySelector("[data-card-lead] + *") as HTMLElement;
  const asked = shown("[data-card-asked-row]") as HTMLElement;
  const head = shown("[data-card-head]") as HTMLElement;
  expect(box(words).top - box(asked).bottom).toBeCloseTo(BODY_AIR, 0);
  expect(box(body).top).toBeCloseTo(box(head).bottom, 0);
  expect(getComputedStyle(body).maskImage).toBe("none");
  const from = box(asked).top;
  body.scrollTop = 30;
  await expect.poll(() => getComputedStyle(body).maskImage).not.toBe("none");
  expect(from - box(asked).top).toBeCloseTo(30, 0);
  expect(box(words).top - box(asked).bottom).toBeCloseTo(BODY_AIR, 0);
  expect(box(body).top).toBeCloseTo(box(head).bottom, 0);
  body.scrollTop = 0;
  await expect.poll(() => getComputedStyle(body).maskImage).toBe("none");

  const shownCard = (home["inf:cards:list"] as Card[]).find((each) => each.title === TITLE) as Card;
  // Section: across window widths the footer settles in one place and stays there a frame later;
  // the narrowest keep the field its room, so their buttons wrap as before. Beside the field the
  // count and Decline leave the choices with Chat one row whenever those fit it; where they do
  // not, the choices wrap onto another row rather than breaking their labels (INF-14504).
  const places = new Set<boolean>();
  for (let width = 480; width <= 1240; width += 40) {
    await page.viewport(width, 800);
    await stageAtRest();
    await frames(4);
    const settled = footer();
    await frames(4);
    expect(footer(), `${width} wide`).toEqual(settled);
    places.add(settled.lifted);
    if (settled.lifted) {
      if (settled.fits) expect(settled.rows, `${width} wide`).toBe(1);
      expect(settled.field, `${width} wide`).toBeGreaterThanOrEqual(FIELD_KEEPS);
    }
  }
  expect([...places].sort()).toEqual([false, true]);

  // Section: a window too short for the title and any words opens on the words, the title's name
  // in the head's line, and gives the title back when it has the room.
  await page.viewport(1200, 640);
  await stageAtRest();
  expect(body.scrollTop).toBe(0);
  // The tallest window the title gives way in: shorter still, the card's field and buttons need its last room.
  for (let height = 620; height > 440 && !shown("[data-card-back-to-title]"); height -= 20) {
    await page.viewport(1200, height);
    await stageAtRest();
    await frames(4);
  }
  expect(shown("[data-card-back-to-title]")?.textContent).toBe(TITLE);
  expect(bodyLines(lineHeight)).toBeGreaterThanOrEqual(1);
  await page.viewport(1200, 800);
  await stageAtRest();
  await expect.poll(() => body.scrollTop).toBe(0);
  expect(shown("[data-card-back-to-title]")).toBeNull();

  // Section: with one choice the buttons fit one row, so the count and Decline stay on it; a short body keeps whole file rows.
  const short = {
    ...shownCard,
    body: "<p>Eight outside ideas need your pick on a plan step.</p>",
    actions: shownCard.actions.filter((action) => action.default || action.declines),
  };
  bridge.push("inf:cards", [short]);
  await expect.poll(() => footer().lifted).toBe(false);
  await expect
    .poll(() => shown("[data-card-files]")?.getAttribute("data-card-files"))
    .toBe("whole");
  expect(document.querySelectorAll(`${SHOWN_ENTRY} [data-card-file]`)).toHaveLength(FILES.length);
  expect(footer().rows).toBe(1);
  // Section: Decline beside the field keeps its key, the fourth choice's.
  bridge.push("inf:cards", [shownCard]);
  await expect.poll(() => footer().lifted).toBe(true);
  const acts: unknown[][] = [];
  bridge.answer("inf:cards:act", (...args) => {
    acts.push(args);
    return {};
  });
  bridge.push("inf:keyboard:command", { command: "cards.choice-4" });
  await expect.poll(() => acts.map((args) => args[1])).toEqual([DECLINE_ACTION_ID]);
  expect(acts[0]?.[0]).toBe(shownCard.id);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
