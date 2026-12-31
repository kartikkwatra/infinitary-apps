import type { FrameAnswer, FrameAnswers } from "@shared/plugins/bridge";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { inCardBody } from "./stack";

/**
 * INF-21585: a card page "shows the newest draft once it comes forward". A
 * card leaving the front keeps its page a moment longer, whose readings the
 * window no longer takes. Another window's change in that moment stays with
 * the window, since the page showing it goes with the card.
 */

const CARD_ID = "harbour";
const TITLE = "Choose where the survey starts";
const BODY = `<fieldset><legend>Which harbour?</legend>
  <label><input type="radio" name="harbour" value="north"> North Basin</label>
  <label><input type="radio" name="harbour" value="south"> South Basin</label>
</fieldset>`;
const harbour = (value: string): FrameAnswer => ({
  name: "harbour",
  values: [value],
  changed: true,
});

test("a page takes another window's change for the window only while the window takes its readings", async () => {
  const bridge = fakeBridge(freshHome());
  Object.defineProperty(window, "infinitary", { value: bridge.api, configurable: true });
  const { HtmlCardBody } = await import("../../src/renderer/src/cards/PrototypeBody");
  const { fillShownBodies } = await import("../../src/renderer/src/cards/draftFill");
  let leaving = false;
  let reading: FrameAnswers | undefined;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() =>
    root.render(
      <HtmlCardBody
        cardId={CARD_ID}
        body={BODY}
        theme="light"
        title={TITLE}
        declaredActionIds={[]}
        onAction={() => Promise.resolve()}
        admit={() => !leaving}
        form={{
          fill: () => [],
          onAnswers: (next) => {
            reading = next;
          },
        }}
      />,
    ),
  );
  const picked = () =>
    inCardBody(TITLE, () => document.querySelector<HTMLInputElement>("input:checked")?.value);
  await expect.poll(() => reading?.of).toBe(1);

  expect(fillShownBodies(CARD_ID, [harbour("south")])).toBe(true);
  await expect.poll(picked).toBe("south");
  leaving = true;
  expect(fillShownBodies(CARD_ID, [harbour("north")])).toBe(false);
  await expect.poll(picked).toBe("north");

  root.unmount();
  expect(fillShownBodies(CARD_ID, [harbour("south")])).toBe(false);
  host.remove();
});
