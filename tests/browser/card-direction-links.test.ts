import { FRAME_BRIDGE_VERSION, type FrameEntryRef } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands } from "vitest/browser";

/**
 * A standing direction's id in a card body is a link (the captain: "unify
 * them to just render the direction as a link - hover would show the full
 * content ... click will open the knowledge panel"; docs/knowledge.md,
 * "Directions a card names"). The body goes through the real bridge script
 * and frame document in a sandboxed frame, and the test plays the host as a
 * card's mount does: it answers `ready` with the directions it can read, and
 * records what the frame posts.
 */

const BODY = `
  <p id="host"><span data-inf-direction-revision="2">Under your direction d:d-k0ymxe.</span></p>
  <p id="same">The author names d:d-k0ymxe, and d:d-04f0 by its start.</p>
  <p id="other">d:d-zzzzzz names nothing, and id:d-k0ymxe is another word.</p>
  <p id="skipped"><a href="https://example.com/">d:d-k0ymxe</a> <button type="button">d:d-k0ymxe</button></p>`;

const TOLD: FrameEntryRef[] = [
  { id: "d:d-k0ymxe", label: "Direction d:d-k0ymxe", tone: "none", direction: { revision: 2 } },
  { id: "d:d-k0ymxe", label: "Direction d:d-k0ymxe", tone: "none", direction: {} },
  { id: "d:d-04f0", label: "Direction d:d-04f0\u2003Retired", tone: "none", direction: {} },
];

type Heard = { type: string; gesture?: string; id?: string; revision?: number; box?: object };

const NAME = "direction-card";

function mount(): Heard[] {
  const frame = document.createElement("iframe");
  frame.name = NAME;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width:600px;height:400px;border:0";
  const heard: Heard[] = [];
  const tell = (message: object) =>
    frame.contentWindow?.postMessage({ fm: FRAME_BRIDGE_VERSION, ...message }, "*");
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const data = event.data as Heard & { document?: unknown };
    heard.push(data);
    if (data.type !== "ready") return;
    tell({ type: "keys", pictures: true, escape: true });
    tell({ type: "entries", entries: TOLD });
    tell({ type: "initialize", document: data.document });
  });
  frame.srcdoc = buildFrameDocument({ csp: frameCsp([]), theme: "dark", style: "", html: BODY });
  document.body.replaceChildren(frame);
  return heard;
}

/** Runs `read`, which closes over nothing, inside the frame. */
function inFrame<T>(read: () => T): Promise<T> {
  return commands.evaluateInFrame(NAME, read.toString()) as Promise<T>;
}

test("links each direction the host told it, and rests, leaves and opens naming the revision its line read", async () => {
  const heard = mount();
  const links = () =>
    inFrame(() =>
      [...document.querySelectorAll("[data-inf-entry]")].map((link) => ({
        in: link.closest("p")?.id,
        words: link.textContent,
        name: link.getAttribute("aria-label"),
        title: link.getAttribute("title"),
        stop: (link as HTMLElement).tabIndex,
      })),
    );
  const link = (at: string, words: string, name = `Direction ${words}`) => ({
    in: at,
    words,
    name,
    // Its words are the window's to draw, never a native title.
    title: null,
    stop: 0,
  });
  await expect
    .poll(links)
    .toEqual([
      link("host", "d:d-k0ymxe"),
      link("same", "d:d-k0ymxe"),
      link("same", "d:d-04f0", "Direction d:d-04f0\u2003Retired"),
    ]);
  expect(await inFrame(() => document.getElementById("host")?.textContent)).toBe(
    "Under your direction d:d-k0ymxe.",
  );

  // Section: the pointer rests on the host line's id and leaves it, then a click opens the author's.
  await inFrame(() => {
    const over = (target: Element | null, type: string) =>
      target?.dispatchEvent(
        new PointerEvent(type, { bubbles: true, relatedTarget: document.body }),
      );
    const [host, same] = document.querySelectorAll<HTMLElement>("[data-inf-entry]");
    over(host ?? null, "pointerover");
    over(host ?? null, "pointerout");
    same?.click();
  });
  await inFrame(() => new Promise((done) => requestAnimationFrame(done)));
  const said = heard
    .filter((message) => message.type === "entry")
    .map(({ gesture, id, revision, box }) => ({
      gesture,
      id,
      revision,
      placed: box !== undefined,
    }));
  expect(said).toEqual([
    { gesture: "rest", id: "d:d-k0ymxe", revision: 2, placed: true },
    { gesture: "leave", id: "d:d-k0ymxe", revision: 2, placed: false },
    { gesture: "open", id: "d:d-k0ymxe", revision: undefined, placed: false },
  ]);
});
