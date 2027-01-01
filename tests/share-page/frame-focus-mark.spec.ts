import { expect, test } from "@playwright/test";
import { FRAME_ALLOW, FRAME_SANDBOX } from "../../src/shared/plugins/containment";
import { FRAME_BRIDGE_SCRIPT } from "../../src/shared/plugins/frameScript";

/**
 * A frame's bridge says of each focus whether a script brought it
 * (docs/browser-door.md, "What the times can order"), from the finding on
 * Tabs between frames (2026-12-28). It tells by when the browser runs a
 * microtask, so each engine shows it here;
 * `src/renderer/src/plugins/frames/frameEntry.bounded.test.ts` plays what the
 * window makes of it.
 */

// Chromium refuses a script the focus itself from version 158, and Playwright's own Firefox loses focus between frames.
test.use({
  launchOptions: async ({ browserName }, provide) =>
    provide(
      browserName === "chromium"
        ? { args: ["--disable-blink-features=BlockingFocusWithoutUserActivation"] }
        : browserName === "firefox"
          ? { channel: "moz-firefox", executablePath: process.env.STOCK_FIREFOX }
          : {},
    ),
});

const BODY = `<label>Name <input></label><script>
  const take = () => document.querySelector("input").focus();
  addEventListener("message", ({ data }) => {
    if (data === "take") take();
    if (data === "take in a while") setTimeout(take, 5);
  });
</script>`;

test("a frame says that a script brought focus to it, and never of a click or a Tab", async ({
  page,
  viewport,
}) => {
  test.skip((viewport?.width ?? 0) < 1000, "a phone's width draws the same two frames");
  await page.route("https://window.test/**", (route) => {
    const frame = (id: string) =>
      `<iframe id="${id}" sandbox="${FRAME_SANDBOX}" allow="${FRAME_ALLOW}" src="/frame"></iframe>`;
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: route.request().url().endsWith("/frame")
        ? `<!doctype html><script>${FRAME_BRIDGE_SCRIPT}</script>${BODY}`
        : `<!doctype html><script>
            const said = [];
            addEventListener("message", ({ ports: [port], source }) => {
              if (port) port.onmessage = ({ data: [word, , byScript] }) => {
                const frame = [...document.querySelectorAll("iframe")].find((each) => each.contentWindow === source);
                if (word === "focus") said.push(frame.id + (byScript ? " by a script" : ""));
              };
            });
          </script>${frame("card")}${frame("panel")}`,
    });
  });
  await page.goto("https://window.test");
  const field = (frame: string) => page.frameLocator(`#${frame}`).locator("input");
  const tell = (frame: string, word: string) =>
    page.evaluate(
      ([id, data]) =>
        document.querySelector<HTMLIFrameElement>(`#${id}`)?.contentWindow?.postMessage(data, "*"),
      [frame, word] as const,
    );
  const said = () => page.evaluate("said");
  await expect(field("panel")).toBeVisible();

  await field("card").click();
  await expect.poll(said).toEqual(["card"]);
  await page.keyboard.press("Tab");
  await expect.poll(said).toEqual(["card", "panel"]);
  await tell("card", "take");
  await expect.poll(said).toEqual(["card", "panel", "card by a script"]);
  await page.keyboard.press("Tab");
  await expect.poll(said).toEqual(["card", "panel", "card by a script", "panel"]);
  await tell("card", "take in a while");
  await expect
    .poll(said)
    .toEqual(["card", "panel", "card by a script", "panel", "card by a script"]);
});
