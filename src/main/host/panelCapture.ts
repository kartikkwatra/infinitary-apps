import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hostPlatformProfile } from "@core/platform";
import { app, BrowserWindow, screen, type WebContents } from "electron";
import { frontWindows } from "../windows";
import { pngSize } from "./pageProtocol";
import {
  buildCaptureHtml,
  CAPTURE_WINDOW_BACKGROUND,
  type CaptureFrame,
  type CapturePlace,
  type CaptureTheme,
} from "./panelCaptureDocument";
import { CSS_COLLECTOR, panelMeasureScript, panelSnapshotScript } from "./panelCaptureScripts";
import { CAPTURE_WAIT_MS, CaptureDeadline } from "./panelCaptureWait";

/**
 * Photographs one docked side panel in one token theme.
 *
 * The picture is taken of a hidden window whose document is a copy of the
 * panel plus the page's CSS, with `data-theme` set only there. The live
 * window's theme attribute is never written: that write used to flash the
 * whole UI into the light theme (and back) on every `capture_panel`, because
 * the token files key `--bg-0` off `body`. The capture window is never shown:
 * it draws for the picture as a hidden capturer (`drawnPicture`) on the Mac,
 * and offscreen elsewhere (`DRAW_OFFSCREEN`). Every wait shares one bound
 * (`CaptureDeadline`), whose refusal names the step that never answered,
 * and the caller's stop ends every wait at once.
 */

/** A rail animates its width open; the box is read until two reads agree, bounded. */
const CAPTURE_STABLE_POLL_MS = 80;
const CAPTURE_STABLE_MAX_POLLS = 30;
/** A newer page takes the shown one's place within ten seconds of its mount (`PAGE_SETTLE_MOST_MS`): twelve here. */
const CAPTURE_RENEWED_MAX_POLLS = 150;

const captureWindows = new Set<BrowserWindow>();

/**
 * Linux and Windows draw the hidden copy offscreen, into memory, with no
 * window on the desktop at all. Under a Wayland compositor a window that is
 * never shown is never given a frame, so the screenshot command on it never
 * answers (outside issue #1111); X11 takes the same path, so the Linux
 * journeys, which run on X11, check the one Linux path. Windows gives a
 * never-shown window no frame either, shown, covered or minimized app window
 * alike (outside issues #846, #1371 and #1507), while the offscreen copy
 * draws there in a quarter of a second. Its scale is the display's under the
 * app's window, as a hidden window there draws at. The Mac draws the hidden
 * copy as a hidden capturer and keeps that path.
 */
const DRAW_OFFSCREEN = !hostPlatformProfile().mac;

/** Ready once the capture copy's own fonts are loaded. */
const FONTS_READY_SCRIPT =
  "document.fonts.ready.then(() => document.body.getBoundingClientRect().width)";

/**
 * Offscreen, a picture taken once the page's own fonts were ready could
 * still miss a framed panel's content (outside issue #1111, on Linux under
 * X11 and Wayland). The copy waits for each frame's fonts too and then two
 * animation frames, so a frame holding all of it is drawn before the
 * picture. A hidden window not drawn offscreen may never run an animation
 * frame, so only the offscreen copy waits for one.
 */
// i18n-exempt: script source the capture copy runs, never read by a person.
const PAINTED_SCRIPT = `Promise.all([
  document.fonts.ready,
  ...[...document.querySelectorAll("iframe")].map((frame) => frame.contentDocument?.fonts.ready),
])
  .then(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))))
  .then(() => document.body.getBoundingClientRect().width)`;

type Box = { width: number; height: number; pending: boolean; renewing: boolean };
/**
 * A framed panel's iframe, by the start of its address and its drawn size;
 * `auto` when the frame takes its document's height rather than filling the panel.
 */
type FramePlace = { prefix: string; width: number; height: number; auto?: boolean };
type Snapshot = {
  html: string;
  css: string;
  width: number;
  height: number;
  frames: FramePlace[];
  /** The window's color theme (docs/themes.md), or null for plain Dark or Light. */
  colorTheme: string | null;
  /** The window's color theme rule and the base it was laid on, or null for plain Dark or Light. */
  colorSheet: { rule: string; base: string | null } | null;
  place: CapturePlace;
};

function appWindow(): BrowserWindow | null {
  for (const win of frontWindows()) {
    if (!win.isDestroyed() && !captureWindows.has(win)) return win;
  }
  return null;
}

const FRAME_READ_SCRIPT = `(() => {
${CSS_COLLECTOR}
  const body = document.body ? document.body.cloneNode(true) : null;
  if (!body) return null;
  body.querySelectorAll("script, iframe, object, embed, link, meta").forEach((node) => node.remove());
  const height = document.body.getBoundingClientRect().height;
  return collectCss().then((css) => ({ css, bodyHtml: body.innerHTML, height }));
})()`;

/**
 * Each frame's document, and how much taller (or shorter) the panel is than
 * the window drew it. A frame out of sight - on a rail folded away for a
 * card - is throttled: its document lays out, but its height
 * report waits on an animation frame that never comes, so the iframe keeps
 * the height of whatever it drew last, or none for a version placed while
 * the rail was away. An auto-height frame is sized from its document here,
 * measured as the page measures itself (`resize` in frameScript.ts), so the
 * picture is the panel as it draws once the rail is back.
 */
async function readFrames(
  win: BrowserWindow,
  places: FramePlace[],
  deadline: CaptureDeadline,
): Promise<{ frames: CaptureFrame[]; grow: number }> {
  const subtree = win.webContents.mainFrame.framesInSubtree;
  const frames: CaptureFrame[] = [];
  let grow = 0;
  for (const place of places) {
    const frame = subtree.find((candidate) => candidate.url.startsWith(place.prefix));
    // A frame whose read fails is drawn empty; one that never answers ends the picture.
    const read = frame
      ? ((await deadline.step(
          "read",
          frame.executeJavaScript(FRAME_READ_SCRIPT, true).catch(() => null),
        )) as {
          css: string;
          bodyHtml: string;
          height: number;
        } | null)
      : null;
    const height = place.auto && read && read.height > 0 ? Math.ceil(read.height) : place.height;
    grow += height - place.height;
    frames.push({
      css: read?.css ?? "",
      bodyHtml: read?.bodyHtml ?? "",
      width: place.width,
      height,
    });
  }
  return { frames, grow };
}

async function stablePanelBox(
  win: BrowserWindow,
  panelId: string,
  deadline: CaptureDeadline,
): Promise<Box | null> {
  const measure = (): Promise<Box | null> =>
    deadline.step(
      "read",
      win.webContents.executeJavaScript(panelMeasureScript(panelId), true) as Promise<Box | null>,
    );
  let box = await measure();
  if (!box || box.width < 1 || box.height < 1) return null;
  // A framed panel still opening draws nothing yet, and one whose newer page is on its way
  // still shows the older one; a capture waits for both, bounded.
  for (
    let poll = 0;
    poll < (box.renewing ? CAPTURE_RENEWED_MAX_POLLS : CAPTURE_STABLE_MAX_POLLS);
    poll += 1
  ) {
    await new Promise((resolve) => setTimeout(resolve, CAPTURE_STABLE_POLL_MS));
    const next = await measure();
    if (!next || next.width < 1 || next.height < 1) return null;
    const same =
      !next.pending &&
      !next.renewing &&
      Math.round(next.width) === Math.round(box.width) &&
      Math.round(next.height) === Math.round(box.height);
    box = next;
    if (same) return box;
  }
  return box;
}

/**
 * The capture documents live in the app's own userData, never the shared
 * temp directory: each is removed once its picture is taken, and whatever a
 * killed process left there is cleared by the next process's first capture.
 */
let captureDir: Promise<string> | undefined;

function captureDocumentDir(): Promise<string> {
  captureDir ??= (async () => {
    const dir = join(app.getPath("userData"), "cache", "panel-capture");
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    return dir;
  })().catch((error: unknown) => {
    captureDir = undefined;
    throw error;
  });
  return captureDir;
}

/**
 * A picture of a frame the window draws after this call, never one from before.
 *
 * Electron's `capturePage` copies whichever frame the window drew last, and
 * asks for no new one. A window that has just loaded its document and laid
 * it out may not have drawn it yet: that copy is the bare window background,
 * a blank picture that reads as a broken panel. Chromium's own screenshot
 * command, which the task browser and Playwright use on hidden windows too,
 * makes the page draw a new frame and copies that frame once it is drawn. It
 * counts itself as a hidden capturer, so the window draws without appearing.
 */
async function drawnPicture(contents: WebContents, deadline: CaptureDeadline): Promise<Buffer> {
  contents.debugger.attach("1.3");
  try {
    const shot = (await deadline.step(
      "draw",
      contents.debugger.sendCommand("Page.captureScreenshot", { format: "png" }),
    )) as { data: string };
    return Buffer.from(shot.data, "base64");
  } finally {
    if (contents.debugger.isAttached()) contents.debugger.detach();
  }
}

async function renderSnapshot(
  anchor: BrowserWindow,
  snapshot: Snapshot,
  frames: CaptureFrame[],
  theme: CaptureTheme,
  deadline: CaptureDeadline,
): Promise<{ png: Buffer; width: number; height: number }> {
  const width = Math.max(1, Math.round(snapshot.width));
  const height = Math.max(1, Math.round(snapshot.height));
  const file = join(await captureDocumentDir(), `${randomUUID()}.html`);
  const shot = new BrowserWindow({
    show: false,
    x: anchor.getPosition()[0],
    y: anchor.getPosition()[1],
    width,
    height,
    useContentSize: true,
    frame: false,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    backgroundColor: CAPTURE_WINDOW_BACKGROUND[theme],
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      backgroundThrottling: false,
      ...(DRAW_OFFSCREEN
        ? {
            offscreen: {
              deviceScaleFactor: screen.getDisplayMatching(anchor.getBounds()).scaleFactor,
            },
          }
        : {}),
    },
  });
  captureWindows.add(shot);
  try {
    await writeFile(
      file,
      buildCaptureHtml({
        css: snapshot.css,
        panelHtml: snapshot.html,
        frames,
        theme,
        colorTheme: snapshot.colorTheme,
        colorSheet: snapshot.colorSheet,
        place: snapshot.place,
        width,
        height,
      }),
      "utf8",
    );
    await deadline.step("load", shot.loadFile(file));
    await deadline.step(
      "fonts",
      shot.webContents.executeJavaScript(
        DRAW_OFFSCREEN ? PAINTED_SCRIPT : FONTS_READY_SCRIPT,
        true,
      ),
    );
    const png = await drawnPicture(shot.webContents, deadline);
    return { png, ...pngSize(png) };
  } finally {
    captureWindows.delete(shot);
    if (!shot.isDestroyed()) shot.destroy();
    await rm(file, { force: true }).catch(() => undefined);
  }
}

export async function captureDockedPanel(
  input: {
    panelId: string;
    theme: CaptureTheme;
  },
  signal?: AbortSignal,
): Promise<{ png: Buffer; width: number; height: number } | null | "no-window"> {
  const win = appWindow();
  if (!win || win.isDestroyed()) return "no-window";
  const deadline = new CaptureDeadline(CAPTURE_WAIT_MS, Date.now, signal);
  const box = await stablePanelBox(win, input.panelId, deadline);
  if (!box) return null;
  const snapshot = (await deadline.step(
    "read",
    win.webContents.executeJavaScript(panelSnapshotScript(input.panelId), true),
  )) as Snapshot | null;
  if (!snapshot || snapshot.width < 1 || snapshot.height < 1) return null;
  const { frames, grow } = await readFrames(win, snapshot.frames ?? [], deadline);
  return renderSnapshot(
    win,
    { ...snapshot, height: Math.max(1, snapshot.height + grow) },
    frames,
    input.theme,
    deadline,
  );
}
