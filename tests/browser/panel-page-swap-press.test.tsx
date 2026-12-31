import { expect, test } from "vitest";
import { pushPanelAsk } from "../../src/renderer/src/plugins/panelCards";
import { born, draws, frames, inPage, mounts, notesDrawn } from "./notesPages";
import { messageBox } from "./prompt";

/**
 * docs/ui-plugins.md, "The bridge": a gesture counts only from the frame that
 * holds the window's focus. With two pages of one panel, that is the page the
 * person pressed, never the newer one still out of sight behind it.
 */
test("a page that waits out of sight acts on nothing, and takes only the focus the old page has", async () => {
  const { bridge, saved, first } = await notesDrawn((mount) => mount);
  /** The frame Chromium has focus in, where the page's own record may name another. */
  let focused = () =>
    document.activeElement instanceof HTMLIFrameElement ? document.activeElement.name : null;
  bridge.answer("inf:frames:focused", () => focused());
  bridge.answer("inf:plugins:pressed", true);
  const presses = () => bridge.requests("inf:plugins:pressed").length;
  /** Asks to write in the message box, which only the person's own press may, and says it was pressed. */
  const writes = async (mount: string | undefined, id: number) => {
    await inPage(
      mount,
      `() => new Promise((done) => {
        addEventListener("message", ({ data }) => {
          if (data?.type === "response" && data.id === ${id}) { window.answer = data.result; done(); }
        });
        say({ type: "pressed", document: "page" });
        say({ type: "request", id: ${id}, verb: "action", action: "point.draft", value: { text: "From ${mount}" } });
      })`,
    );
  };
  const told = async (mount: string | undefined, press: number) =>
    inPage(
      mount,
      `() => { if (JSON.stringify(window.asks ?? {}) !== '${press === 0 ? "{}" : `{"add":${press}}`}') throw new Error("told " + JSON.stringify(window.asks)); }`,
    );
  const listens = (mount: string | undefined) =>
    inPage(
      mount,
      `() => addEventListener("message", ({ data }) => { if (data?.type === "state") window.asks = data.state?.asks; })`,
    );

  const second = await saved(first);
  await listens(second);
  await born(second);
  frames()[0]?.focus();
  await writes(second, 1);
  expect(messageBox()?.value).toBe("");
  expect(presses()).toBe(0);
  // A header press while it waits is told to it once it is the page on screen.
  pushPanelAsk("notes", "add", "click");
  await new Promise((done) => setTimeout(done, 300));
  await told(second, 0);

  await draws(second, 120);
  await expect.poll(mounts).toEqual([second]);
  await expect.poll(() => document.activeElement === frames()[0]).toBe(true);
  await expect
    .poll(() =>
      told(second, 1).then(
        () => true,
        () => false,
      ),
    )
    .toBe(true);
  await writes(second, 2);
  expect(presses()).toBe(1);
  await expect.poll(() => messageBox()?.value).toBe(`From ${second}`);

  // The page still names the panel's frame, but the person has clicked into a card's.
  frames()[0]?.focus();
  focused = () => "a card's frame";
  const third = await saved(second);
  await born(third);
  await draws(third, 120);
  await expect.poll(mounts).toEqual([third]);
  await new Promise((done) => setTimeout(done, 100));
  expect(document.activeElement).not.toBe(frames()[0]);
}, 60_000);
