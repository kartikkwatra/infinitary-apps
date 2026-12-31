import { expect, onTestFinished, test } from "vitest";
import { commands } from "vitest/browser";

/**
 * A card on a phone or tablet whose web view is older than the page's Chromium (INF-22965). Android's System WebView
 * 124.0.6367.219, which Google's Play tablet image carries, has the web's camera calls and no `Permissions`: the bridge
 * named that interface as it started and stopped there, so no card drew and none could be answered. The app supports a
 * web view back to Chromium 120 (`ANDROID_WEBVIEW_TARGET`). The phones' own card page (`cardHost.ts`) runs beside a
 * stand-in for their native code, which takes a press on a choice only once it heard `drawn`.
 */

const BODY =
  `<fieldset><legend>Which photo should lead the page?</legend>` +
  `<label><input type="radio" name="photo" value="harbour"> The harbour</label>` +
  `<label><input type="radio" name="photo" value="market"> The market</label></fieldset>`;

type Told = { type: string; reading?: { answers: { name: string; values: string[] }[] } };

test("a card draws and hears a pick in a web view that has no Permissions interface", async () => {
  onTestFinished(() => commands.startFramesWithout(null));
  await commands.startFramesWithout(["Permissions"]);
  const told: Told[] = [];
  window.webkit = {
    messageHandlers: {
      cardHost: {
        postMessage: async (message) => {
          told.push(message as Told);
          return null;
        },
      },
    },
  };
  await import("../../ios/Infinitary/CardRuntime/cardHost");
  await window.phoneCard.mount({
    body: BODY,
    theme: "dark",
    fill: [],
    readOnly: false,
    actions: [],
    width: "wide",
  });

  await expect.poll(() => told.some(({ type }) => type === "drawn")).toBe(true);
  expect(
    await commands.evaluateInFrame(
      { title: "Card body" },
      ((names: string[]) => names.filter((name) => name in globalThis)).toString(),
      ["Permissions", "MediaDevices", "MediaStreamTrackGenerator"],
    ),
  ).toEqual(["MediaDevices", "MediaStreamTrackGenerator"]);

  await commands.clickInFrame("Card body", "input[value=market]", { x: 0.5, y: 0.5 });
  await expect
    .poll(
      () =>
        told
          .findLast(({ type }) => type === "answers")
          ?.reading?.answers.find(({ name }) => name === "photo")?.values,
    )
    .toEqual(["market"]);
});
