import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { BrowserCommandContext } from "vitest/node";
import type { IdleReading, LayoutProbe, LayoutReading } from "./browserProvided";

/**
 * The journeys' own Playwright helpers, run on a plain page of the browser
 * layer's Chromium, with no Electron and no app (docs/testing.md, "The
 * browser layer"). A helper that takes a Playwright `Page` is checked here
 * on the inputs its own test builds, where a journey launched the whole app
 * only to replace its page (INF-2456, repairing INF-2417's ledger rows for
 * helper tests that launched the app). Each command opens its own page in
 * the test's browser and closes it, so the test's window is left as it was.
 */

async function onPlainPage<T>(
  context: BrowserCommandContext,
  run: (page: Page) => Promise<T>,
): Promise<T> {
  const page = await context.page.context().newPage();
  try {
    return await run(page);
  } finally {
    await page.close();
  }
}

/**
 * Places a surface and a control, each 40 by 40 at (200, 200), then moves
 * the surface to each probe in turn and reads it with the layout helpers of
 * `tests/e2e/layout.ts`: `clearOfLosses` for every probe, and `expectClearOf`
 * only where the losses are none, as a journey asks it of a settled layout.
 */
export async function layoutReadings(
  context: BrowserCommandContext,
  probes: LayoutProbe[],
): Promise<LayoutReading[]> {
  const { clearOfLosses, expectClearOf } = await context.project.import<
    typeof import("../e2e/layout")
  >(join(context.project.config.root, "tests/e2e/layout.ts"));
  return onPlainPage(context, async (page) => {
    await page.setViewportSize({ width: 800, height: 600 });
    await page.setContent("<!doctype html><body></body>");
    await page.evaluate(() => {
      for (const name of ["surface", "control"]) {
        const element = document.createElement("div");
        element.dataset.layoutProbe = name;
        element.textContent = name;
        element.style.cssText =
          "position:fixed;left:200px;top:200px;width:40px;height:40px;z-index:99999";
        document.body.append(element);
      }
    });
    const surface = page.locator('[data-layout-probe="surface"]');
    const control = page.locator('[data-layout-probe="control"]');
    const readings: LayoutReading[] = [];
    for (const probe of probes) {
      await surface.evaluate(
        (element, at) => {
          (element as HTMLElement).style.left = `${at.left}px`;
          (element as HTMLElement).style.top = `${at.top}px`;
        },
        { left: probe.left, top: probe.top },
      );
      if (probe.controlRemoved) await control.evaluate((element) => element.remove());
      const losses = await clearOfLosses(page, surface, control);
      const accepted =
        losses.length === 0 &&
        (await expectClearOf(page, surface, control).then(
          () => true,
          () => false,
        ));
      readings.push({ losses, accepted });
    }
    return readings;
  });
}

/**
 * Drives the opening order the first mate's character goes through at
 * launch on a stand-in canvas, and reads `waitForFirstmateIdle` of
 * `tests/e2e/crew.ts` after each step: an undrawn idle, a drawn greet, then
 * an idle on a hidden canvas, drawn or, with `released`, given back as the
 * character does while it cannot be seen (0 x 0). Each reading waits until
 * the helper has read the step's label, so whether it resolved is read after
 * it looked.
 */
export async function firstmateIdleReadings(
  context: BrowserCommandContext,
  released = false,
): Promise<IdleReading[]> {
  const { waitForFirstmateIdle } = await context.project.import<typeof import("../e2e/crew")>(
    join(context.project.config.root, "tests/e2e/crew.ts"),
  );
  return onPlainPage(context, async (page) => {
    await page.setContent('<canvas role="img" aria-label="First mate - idle" hidden></canvas>');
    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('[role="img"]');
      if (!canvas) throw new Error("Missing character fixture");
      const read = canvas.toDataURL.bind(canvas);
      canvas.toDataURL = (...args) => {
        canvas.dataset.read = canvas.getAttribute("aria-label") ?? "";
        return read(...args);
      };
    });
    const character = page.getByRole("img", { name: /^First mate - /, includeHidden: true });
    let resolved = false;
    const idle = waitForFirstmateIdle(page).then(() => {
      resolved = true;
    });
    const readings: IdleReading[] = [];
    const readAfter = async (label: string) => {
      await character.evaluate(
        (node, label) =>
          new Promise<void>((done) => {
            const check = () =>
              node.getAttribute("data-read") === label ? done() : requestAnimationFrame(check);
            check();
          }),
        label,
      );
      readings.push({ read: await character.getAttribute("data-read"), resolved });
    };
    // The helper has read the undrawn idle.
    await readAfter("First mate - idle");
    await character.evaluate((node) => {
      const canvas = node as HTMLCanvasElement;
      canvas.setAttribute("aria-label", "First mate - greet");
      canvas.getContext("2d")?.fillRect(0, 0, 10, 10);
    });
    await readAfter("First mate - greet");
    await character.evaluate((node, released) => {
      const canvas = node as HTMLCanvasElement;
      if (released) {
        canvas.width = 0;
        canvas.height = 0;
      }
      canvas.setAttribute("aria-label", "First mate - idle");
    }, released);
    await idle;
    readings.push({ read: await character.getAttribute("data-read"), resolved });
    return readings;
  });
}

/**
 * The element a press lands on when `clickOnPage` of `tests/e2e/taskBrowser.ts`
 * clicks the link of a page that has just opened. The page is a frame of
 * 1280 by 800, and the view's picture of it stands as the app draws it:
 * centred, at most 234 points high, its presses read at the size it is
 * labelled with. As Chrome's first picture can be, it is 1158 pixels wide
 * under that label, and the full one replaces it once the helper has read it
 * twice, or as the pointer reaches it, whichever comes first.
 */
export async function pressOnNewPicture(context: BrowserCommandContext): Promise<string | null> {
  const { clickOnPage } = await context.project.import<typeof import("../e2e/taskBrowser")>(
    join(context.project.config.root, "tests/e2e/taskBrowser.ts"),
  );
  return onPlainPage(context, async (page) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.setContent(`<!doctype html><body style="margin: 0">
      <div data-card-layer><div data-stage-entry="shown"><div data-task-browser="new"
        style="display: flex; justify-content: center; width: 886px">
        <canvas data-browser-canvas data-browser-frame-size="1280x800" width="1158" height="800"
          style="display: block; max-width: 100%; max-height: 234px"></canvas>
      </div></div></div>
      <iframe width="1280" height="800" style="border: 0"
        srcdoc='<!doctype html><body style="font: 18px sans-serif"><a id="shop" href="#shop">Shop</a>'></iframe>`);
    await page.evaluate(() => {
      const canvas = document.querySelector("canvas") as HTMLCanvasElement;
      const pen = canvas.getContext("2d") as CanvasRenderingContext2D;
      const read = pen.getImageData.bind(pen);
      const whole = () => {
        if (canvas.width !== 1280) canvas.width = 1280;
      };
      let reads = 0;
      pen.getImageData = (...at: Parameters<typeof read>) => {
        const pixels = read(...at);
        reads += 1;
        if (reads === 2) whole();
        return pixels;
      };
      canvas.addEventListener("mousemove", whole);
      canvas.addEventListener("mousedown", (event) => {
        const drawn = canvas.getBoundingClientRect();
        const under = document
          .querySelector("iframe")
          ?.contentDocument?.elementFromPoint(
            ((event.clientX - drawn.left) * 1280) / drawn.width,
            ((event.clientY - drawn.top) * 800) / drawn.height,
          );
        canvas.dataset.pressed = under?.id || under?.localName || "nothing";
      });
    });
    await page.frameLocator("iframe").locator("#shop").waitFor();
    const site = page.frames()[1];
    const app = {
      evaluate: (_read: unknown, wanted: { expression: string }) =>
        site?.evaluate(wanted.expression),
    } as unknown as Parameters<typeof clickOnPage>[0];
    await clickOnPage(app, page, "new", "about:srcdoc", "shop");
    return page.locator("canvas").getAttribute("data-pressed");
  });
}
