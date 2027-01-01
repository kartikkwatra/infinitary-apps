import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { PanelPreviewer } from "@core/listings/panelPreview";
import { APP_FRAME_SCHEME } from "@shared/csp";
import { SERVED_LOCALE } from "@shared/i18n/format";
import {
  PANEL_PREVIEW_CSS_WIDTH,
  PANEL_PREVIEW_MAX_CSS_HEIGHT,
  PANEL_PREVIEW_SCALE,
  type PanelPreviewDrawn,
} from "@shared/panelPreview";
import type { FrameLibPins } from "@shared/plugins/frameLib";
import {
  BrowserWindow,
  type Debugger,
  session as electronSession,
  nativeImage,
  type Session,
} from "electron";
import { FrameMountRegistry } from "./frames/frameMounts";
import { answerFrameRequest, type FrameFontFiles } from "./frames/frameProtocol";
import { CAPTURE_WAIT_MS, CaptureDeadline } from "./host/panelCaptureWait";

/**
 * Draws a shared panel's preview (docs/listing-share.md, "A panel's pictures") in a hidden window of its
 * own: sandboxed, with no preload and so no app bridge, in an in-memory session that serves the app's own
 * preview page, the panel library, the app's typefaces and the one panel's compiled files, and refuses
 * every other request, permission and download. The panel hears the made-up answers the page was handed
 * and nothing else, so no fact of the person's can reach the drawing, whatever the panel's code asks.
 *
 * The window draws offscreen on every system, two pixels to a CSS pixel whatever the display, so the
 * pixels never pass through a screen's color profile.
 */

const PARTITION = "fm-panel-preview";
const DEVTOOLS = "1.3";

const previewWindows = new WeakSet<BrowserWindow>();

/** A preview's window, which is never the app's (`appWindows`). */
export function isPanelPreviewWindow(win: BrowserWindow): boolean {
  return previewWindows.has(win);
}

export type PanelPreviewWindowOptions = {
  /** Where the built page lives, or the development server that serves it. */
  mainDir: string;
  devServerUrl?: string | undefined;
  lib: { dir: string; pins: FrameLibPins };
  fonts: FrameFontFiles;
  version: string;
};

/** The author's own clock and language would be drawn as a panel's dates and times are. */
async function plainPlace(send: (method: string, params?: object) => Promise<unknown>) {
  await send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
  await send("Emulation.setLocaleOverride", { locale: SERVED_LOCALE });
  // A drawing caught halfway through an entrance would differ from one time to the next.
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
}

/** Puts the page and every frame it opens in the same plain place before any of their code runs. */
async function holdPlainPlace(debug: Debugger): Promise<void> {
  debug.on("message", (_event, method, params: { sessionId?: string }) => {
    const { sessionId } = params;
    if (method !== "Target.attachedToTarget" || !sessionId) return;
    void plainPlace((name, value) => debug.sendCommand(name, value, sessionId))
      .then(() => debug.sendCommand("Runtime.runIfWaitingForDebugger", {}, sessionId))
      // A frame left waiting draws nothing, and the page then says so.
      .catch(() => undefined);
  });
  await debug.sendCommand("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
  });
  await plainPlace((name, value) => debug.sendCommand(name, value));
}

// i18n-exempt: a script
const FRAME_DRAWN = `Promise.all([
  document.fonts.ready,
  ...document.getAnimations()
    .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
    .map((a) => a.finished.catch(() => undefined)),
]).then(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => drawn(true)))))`;

function rgbaOf(png: Buffer): { width: number; height: number; rgba: Uint8Array } {
  const image = nativeImage.createFromBuffer(png);
  const { width, height } = image.getSize();
  const pixels = new Uint8Array(image.toBitmap());
  // The bitmap is blue, green, red.
  for (let at = 0; at < pixels.length; at += 4) {
    const blue = pixels[at] as number;
    pixels[at] = pixels[at + 2] as number;
    pixels[at + 2] = blue;
  }
  return { width, height, rgba: pixels };
}

export function createPanelPreviewer(options: PanelPreviewWindowOptions): PanelPreviewer {
  const page = options.devServerUrl
    ? new URL("panel-preview.html", options.devServerUrl).href
    : pathToFileURL(join(options.mainDir, "../renderer/panel-preview.html")).href;
  const own = new URL(".", page).href;
  let prepared: Session | undefined;
  /** The one panel being drawn now; the session answers no other. */
  let mounts: FrameMountRegistry | undefined;

  const previewSession = (): Session => {
    if (prepared) return prepared;
    const ses = electronSession.fromPartition(PARTITION, { cache: false });
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.on("will-download", (event) => event.preventDefault());
    ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, ({ url }, callback) => {
      callback({ cancel: !url.startsWith(`${APP_FRAME_SCHEME}://`) && !url.startsWith(own) });
    });
    ses.protocol.handle(APP_FRAME_SCHEME, async (request) => {
      if (!mounts) return new Response(null, { status: 404 });
      return answerFrameRequest(
        request.url,
        {
          mounts,
          fonts: options.fonts,
          lib: options.lib,
          // A preview names no kept picture; one it named anyway is not found.
          pictures: () => ({ fetch: () => Promise.reject(new Error("a preview has no pictures")) }),
        },
        undefined,
        { method: request.method, range: request.headers.get("range") },
      );
    });
    prepared = ses;
    return ses;
  };

  const drawOne: PanelPreviewer = async ({ job, files }, signal) => {
    const deadline = new CaptureDeadline(CAPTURE_WAIT_MS, Date.now, signal);
    const registry = new FrameMountRegistry({
      panels: {
        libPins: options.lib.pins,
        version: options.version,
        panelFiles: async () => ({
          builtFor: options.version,
          files: [...files].map(([path, bytes]) => ({
            path,
            data: Buffer.from(bytes).toString("base64"),
          })),
        }),
      },
    });
    mounts = registry;
    const win = new BrowserWindow({
      show: false,
      width: PANEL_PREVIEW_CSS_WIDTH,
      height: PANEL_PREVIEW_MAX_CSS_HEIGHT,
      useContentSize: true,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      webPreferences: {
        session: previewSession(),
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        backgroundThrottling: false,
        spellcheck: false,
        offscreen: { deviceScaleFactor: PANEL_PREVIEW_SCALE },
      },
    });
    previewWindows.add(win);
    const contents = win.webContents;
    contents.setAudioMuted(true);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    const run = <T>(script: string) => contents.executeJavaScript(script) as Promise<T>;
    try {
      // Attached to a window with no page yet, the debugger's emulation ends the whole process.
      await deadline.step("load", win.loadURL("about:blank"));
      contents.debugger.attach(DEVTOOLS);
      await deadline.step("load", holdPlainPlace(contents.debugger));
      await deadline.step("load", win.loadURL(page));
      const style = await deadline.step(
        "load",
        run<string>(`window.panelPreview.style(${job.size !== "fill"})`),
      );
      const mount = await registry.mountPanel({
        kind: "panel",
        title: job.title,
        theme: job.theme,
        style,
        panel: { source: "installed", id: job.id, version: "0000000000000000" },
        config: job.config,
      });
      // i18n-exempt: read by a crewmate, in English
      if ("refused" in mount) return { stopped: `the app could not open it (${mount.refused})` };
      const drawn = await deadline.step(
        "read",
        run<PanelPreviewDrawn>(
          `window.panelPreview.draw(${JSON.stringify(job)}, ${JSON.stringify(mount.url)})`,
        ),
      );
      if (drawn.stopped !== undefined)
        return { stopped: drawn.stopped, unanswered: drawn.unanswered };
      for (const frame of contents.mainFrame.framesInSubtree)
        await deadline.step("fonts", frame.executeJavaScript(FRAME_DRAWN));
      const height = Math.min(Math.max(1, drawn.height), PANEL_PREVIEW_MAX_CSS_HEIGHT);
      const shot = (await deadline.step(
        "draw",
        contents.debugger.sendCommand("Page.captureScreenshot", {
          format: "png",
          clip: { x: 0, y: 0, width: PANEL_PREVIEW_CSS_WIDTH, height, scale: 1 },
        }),
      )) as { data: string };
      return {
        pixels: rgbaOf(Buffer.from(shot.data, "base64")),
        cut: drawn.height > height,
        unanswered: drawn.unanswered,
      };
    } finally {
      mounts = undefined;
      if (!win.isDestroyed()) win.destroy();
    }
  };

  // The session answers one panel at a time.
  let queue: Promise<unknown> = Promise.resolve();
  return (ask, signal) => {
    const drawing = queue.then(() => drawOne(ask, signal));
    queue = drawing.catch(() => undefined);
    return drawing;
  };
}
