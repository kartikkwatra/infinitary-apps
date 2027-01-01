import { beforeAll, expect, test, vi } from "vitest";
import { commands } from "vitest/browser";
import { type CardNote, cardNoteSchema, pointedAtLines } from "../../src/shared/cardNotes";
import { withNoteWhere } from "../../src/shared/cardNoteWhere";
import {
  PREVIEW_BANNER,
  PREVIEW_BODY,
  PREVIEW_CAPTION,
  PREVIEW_HEADING,
  PREVIEW_NAME,
} from "../fixtures/previewCard";

/**
 * Intent: the captain, on a note whose words a card's script had drawn: "it's not clear what my words were
 * annotating... it should be made clear so this is a bug" (INF-23304). The author is told what was around the words
 * when they were picked. The iPhone's, iPad's and Android's card page (`cardHost.ts`) mounts the card here beside a
 * stand-in for the phone's native code, and its note is read as the host sends it.
 */

const FRAME = { title: "Card body" };
let notes: CardNote[] = [];

/** Runs `pick` in the drawn card, which notes something there, and answers the line the author reads. */
async function lineFor(pick: () => Promise<void>): Promise<string> {
  notes = [];
  await pick();
  await expect.poll(() => notes.length).toBe(1);
  const sent = notes.map((note) => ({ ...note, comment: "keep this" }));
  return pointedAtLines(withNoteWhere({ body: PREVIEW_BODY }, sent))[1] ?? "";
}

// The page draws one body in its life, as the phone loads a new page for each.
beforeAll(async () => {
  let drawn = false;
  window.webkit = {
    messageHandlers: {
      cardHost: {
        postMessage: async (message) => {
          const { type, note } = message as { type: string; note?: unknown };
          if (type === "drawn") drawn = true;
          if (type === "annotate") notes.push(cardNoteSchema.parse(note));
          return null;
        },
      },
    },
  };
  await import("../../ios/Infinitary/CardRuntime/cardHost");
  await window.phoneCard.mount({
    body: PREVIEW_BODY,
    theme: "light",
    fill: [],
    readOnly: false,
    actions: ["a"],
    width: "regular",
  });
  await vi.waitFor(() => {
    if (!drawn) throw new Error("the body never drew");
  });
  window.phoneCard.annotate({ mode: false, queued: [] });
});

test("words under a banner a preview drew name that banner, the heading, and the preview with its settings", async () => {
  const line = await lineFor(async () => {
    await commands.evaluateInFrame(
      FRAME,
      `() => { getSelection().selectAllChildren(document.querySelector('[data-out="banners"] .caption')); }`,
    );
    window.phoneCard.annotateSelection();
  });
  expect(line.replace(/ \(characters \d+–\d+\)/, "")).toBe(
    `- text "${PREVIEW_CAPTION}", body line 3, as the card's own script drew it, beside the picture "${PREVIEW_BANNER}", under heading "${PREVIEW_HEADING}", in the part "${PREVIEW_NAME}", with "SHOW: Proposed", "DEVICE: Phone", "Show Harbour large" chosen, the captain wrote: "keep this"`,
  );
});

test("the whole preview, pointed at, is named with its settings as they stood", async () => {
  await commands.evaluateInFrame(FRAME, "() => { getSelection().removeAllRanges(); }");
  window.phoneCard.annotate({ mode: true, queued: [] });
  const line = await lineFor(async () => {
    await commands.evaluateInFrame(
      FRAME,
      `() => { document.querySelector('[data-out="info"] dd').click(); }`,
    );
  });
  expect(line.replace(/^- figure "(?:\\.|[^"\\])*"/, "- figure")).toBe(
    `- figure, body line 3, as the card's own script drew it, under heading "${PREVIEW_HEADING}", in the part "${PREVIEW_NAME}", with "SHOW: Proposed", "DEVICE: Phone", "Show Harbour large" chosen, the captain wrote: "keep this"`,
  );
});
