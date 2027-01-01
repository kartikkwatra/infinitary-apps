import type { PersonalExtensionView } from "@shared/personal/manifest";
import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameMountUrl } from "@shared/plugins/frameDocument";
import { expect } from "vitest";
import { commands } from "vitest/browser";
import { NOTES, notesWindow } from "./notesPanel";
import { openSize, openWindow } from "./window";

/**
 * The Notes panel's pages as one takes another's place, its version changed as
 * a saved file changes it. Each page is played over the bridge from inside its
 * own iframe: born, asking, drawing. The main process holds its word to the
 * watchdog until a test answers it.
 */

const V = FRAME_BRIDGE_VERSION;
export const frames = () => [
  ...document.querySelectorAll<HTMLIFrameElement>('[data-side-panel="notes"] iframe'),
];
export const mounts = () => frames().map((frame) => frame.dataset.frameMount);
/** The pages on screen: laid out, opaque and not waiting out of sight. */
export const onScreen = () =>
  frames()
    .filter((frame) => getComputedStyle(frame).opacity !== "0" && frame.offsetHeight > 0)
    .map((frame) => frame.dataset.frameMount);
/**
 * Runs `script` in the page of `mount`. Its iframe is titled apart from the
 * other's for the call: the two share the panel's title, and an address that
 * serves nothing here leaves the frame without its name.
 */
export async function inPage(mount: string | undefined, script: string): Promise<void> {
  const frame = frames().find((each) => each.dataset.frameMount === mount);
  if (!frame || !mount) throw new Error(`no page ${mount}`);
  const { title } = frame;
  frame.title = mount;
  await commands.evaluateInFrame({ title: mount }, script);
  frame.title = title;
}

/** The page is born, and answers pings from then on. */
export const born = (mount: string | undefined) =>
  inPage(
    mount,
    `() => {
      window.say = (message) => parent.postMessage({ fm: ${V}, ...message }, "*");
      addEventListener("message", ({ data }) => {
        if (data?.type === "ping" && !window.stuck) say({ type: "pong", seq: data.seq });
      });
      say({ type: "ready", document: "page" });
    }`,
  );
export const draws = (mount: string | undefined, height: number) =>
  inPage(
    mount,
    `() => say({ type: "resize", document: "page", height: ${height}, width: 200, initialized: true })`,
  );

type Mounted = { mountId: string; url: string } | { refused: "no-entry" };

/** The window with the Notes panel's first page drawn; `answers` stands between a mount asked for and served. */
export async function notesDrawn(answers: (mount: Mounted) => Mounted | Promise<Mounted>) {
  let asked = 0;
  const unmounted: string[] = [];
  const bridge = notesWindow(() => {
    asked += 1;
    return answers({ mountId: `notes-${asked}`, url: frameMountUrl(`notes-${asked}`) });
  });
  bridge.answer("inf:frames:alive", () => new Promise(() => {}));
  bridge.answer("inf:frames:unmount", (mountId) => {
    unmounted.push(String(mountId));
    return { ok: true };
  });
  /** A saved file gives the panel a new version, which its page is mounted anew for. */
  let version = 0;
  const save = () => {
    version += 1;
    const next: PersonalExtensionView = {
      ...NOTES,
      frame: { version: `${version}`.padStart(16, "0") },
    };
    bridge.push("inf:plugins:personal", { extensions: [next] });
  };
  /** Saves, and answers with the page that then waits behind `shown`. */
  const saved = async (shown: string | undefined) => {
    save();
    await expect.poll(() => mounts().length === 2 && mounts()[0] === shown).toBe(true);
    return mounts()[1];
  };
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => frames().length).toBe(1);
  // The dev build's StrictMode asks for each first mount twice, and the fonts may mount it once more.
  await new Promise((done) => setTimeout(done, 500));
  const [first] = mounts();
  await born(first);
  await draws(first, 90);
  await expect.poll(onScreen).toEqual([first]);
  return { bridge, unmounted, save, saved, first };
}
