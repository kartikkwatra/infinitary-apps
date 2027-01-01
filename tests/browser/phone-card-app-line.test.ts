import { beforeAll, expect, test } from "vitest";
import { commands } from "vitest/browser";
import { type CardNote, cardNoteSchema } from "../../src/shared/cardNotes";

/**
 * Intent: INF-19245: the phone's menu offers Annotate on any selected words, so it opens a note on them. A line the app
 * adds under a question holds no words of the card, so its note takes the card's own around it (INF-23304). The
 * iPhone's, iPad's and Android's card page (`cardHost.ts`) runs here beside a stand-in for the phone's native code.
 */

/** A question with no words of its own to select, so a note on the line under it takes the question whole. */
const BODY =
  '<fieldset aria-label="Which day?"><select name="day"><option value="thu">Thursday</option>' +
  '<option value="fri" data-inf-recommended>Friday</option></select></fieldset><p>It can wait.</p>';

const notes: CardNote[] = [];
let drawn = false;

beforeAll(async () => {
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
});

test("Annotate on the app's own line under a question with no words of its own notes the question", async () => {
  await window.phoneCard.mount({
    body: BODY,
    theme: "light",
    fill: [],
    readOnly: false,
    actions: ["a"],
    width: "regular",
  });
  await expect.poll(() => drawn).toBe(true);
  window.phoneCard.annotate({ mode: false, queued: [] });
  await commands.evaluateInFrame(
    { title: "Card body" },
    `() => getSelection().selectAllChildren(document.querySelector("[data-inf-recommendation]"))`,
  );
  window.phoneCard.annotateSelection();
  await expect.poll(() => notes.map(({ kind }) => kind)).toEqual(["question"]);
});
