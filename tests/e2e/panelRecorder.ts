import type { Page } from "@playwright/test";

/** What a rail panel showed for `ms` milliseconds: its header's words, and its page drawn or not. */
export type PanelMoment = { ms: number; head: string; page: "drawn" | "blank" | "none" };

/**
 * Records what a rail panel shows, frame by frame, while `during` runs: a
 * blank of one frame, which a poll or a picture passes over, is a moment of
 * its own. The page read is the one on screen; a newer one that draws out of
 * sight until it can take its place comes after it (`FrameMount`).
 */
export async function recordPanel(
  page: Page,
  id: string,
  during: () => Promise<void>,
): Promise<PanelMoment[]> {
  const recording = await page.evaluateHandle((id) => {
    const moments: { ms: number; head: string; page: "drawn" | "blank" | "none" }[] = [];
    let since = performance.now();
    let running = true;
    const look = () => {
      if (!running) return;
      const section = document.querySelector<HTMLElement>(`[data-side-panel="${id}"]`);
      const frame = section?.querySelector("iframe") ?? null;
      const head = (section?.querySelector("header")?.innerText ?? "").replace(/\s+/g, " ").trim();
      const shown = frame === null ? "none" : pageShows(frame) ? "drawn" : "blank";
      const now = performance.now();
      const last = moments.at(-1);
      if (last) last.ms += now - since;
      since = now;
      if (last?.head !== head || last.page !== shown) moments.push({ ms: 0, head, page: shown });
      requestAnimationFrame(look);
    };
    const pageShows = (frame: HTMLIFrameElement) =>
      frame.hasAttribute("data-frame-drawn") && getComputedStyle(frame).opacity !== "0";
    requestAnimationFrame(look);
    return {
      moments,
      stop: () => {
        running = false;
      },
    };
  }, id);
  await during();
  return recording.evaluate(({ moments, stop }) => {
    stop();
    return moments.map((moment) => ({ ...moment, ms: Math.round(moment.ms) }));
  });
}
