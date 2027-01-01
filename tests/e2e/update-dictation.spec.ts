import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { UPDATE_WORDS, UPDATE_WORK_WORDS } from "../../src/shared/updateWords";
import { scratchDir } from "../helpers/scratchDirs";
import { DICTATION_KEY, holdPastTheHold, voiceSettled } from "./dictation";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { HELD_CALL_MARKER, heldCall, heldCallPipe, releaseHeldCall } from "./scenarios/heldCall";
import { provideSpeech, waitForSpeechCapture } from "./speech";
import { focusOn, pressKey } from "./windowKeys";

/**
 * Intent: outside issue #3530, "an app update the person started never
 * replaces or restarts the app while a dictation is still recording or its
 * words are not yet safe" (docs/alpha.md, "Words not yet sent"), in the order
 * the lab reproduced it: the update waits for a crewmate's call, a dictation
 * begins, and the call ends while the key is still held. The real update
 * controller, the crew's save, the real keys and the window's own word on
 * what it holds; the release feed and the copy's replacement are stood in
 * (`INFINITARY_MAC_UPDATE_STAND_IN`, src/main/host/macUpdateStandIn.ts), as
 * are the speech model and its sound (`speech.ts`). Voice stays in the
 * serial desktop lane.
 */
const OFFERED = "99.0.0";
const TRANSCRIPT = "an ocean of stars";

test("an update already started waits for a dictation, and installs once its words are sent", async () => {
  test.setTimeout(180_000);
  const scratch = scratchDir("infinitary-update-dictation-");
  const pipe = heldCallPipe(scratch);
  const installs = join(scratch, "installs");
  /** Each version that reached the copy's replacement, where a release quits. */
  const installed = () =>
    existsSync(installs) ? readFileSync(installs, "utf8").trim().split("\n") : [];
  const launched = await launchApp({
    withMockProvider: true,
    voiceTranscript: TRANSCRIPT,
    scenarios: [heldCall(pipe)],
    env: {
      INFINITARY_MAC_UPDATE_STAND_IN: OFFERED,
      INFINITARY_MAC_UPDATE_STAND_IN_INSTALLS: installs,
    },
  });
  try {
    const { app, page } = launched;
    await resizeWindow(app, page, { width: 1280, height: 800 });
    await provideSpeech(page);
    await voiceSettled(page);
    const work = () => page.evaluate(async () => (await window.infinitary.update.status()).work);
    const prompt = promptInput(page);
    await prompt.fill(`${SPAWN_PROMPT_MARKER} ${HELD_CALL_MARKER}`);
    await pressKey(prompt, "Enter");
    await expect
      .poll(
        async () => (await page.evaluate(() => window.infinitary.update.home.status())).stops.tasks,
        { timeout: 60_000 },
      )
      .toEqual([HELD_CALL_MARKER]);

    const notice = page.getByRole("button", {
      name: m.shellUpdateAvailable({ version: OFFERED }),
    });
    const panel = page.locator("[data-update-channel]");
    await pressKey(notice, "Enter");
    await pressKey(panel.getByRole("button", { name: UPDATE_WORDS.restart }), "Enter");
    await expect(panel).toContainText(UPDATE_WORK_WORDS.waitingFor(HELD_CALL_MARKER));
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    await focusOn(prompt);
    await page.keyboard.down(DICTATION_KEY);
    await expect(page.getByRole("button", { name: "Abandon", exact: true })).toBeVisible();
    await waitForSpeechCapture(page);
    await expect.poll(() => releaseHeldCall(pipe)).toBe(true);
    // The crew's work is saved, so nothing but the dictation is left to wait for.
    await expect.poll(async () => (await work())?.tasks ?? []).toEqual([]);
    expect(installed(), "installed while the dictation was recording").toEqual([]);

    await holdPastTheHold(page);
    await page.keyboard.up(DICTATION_KEY);
    await expect(prompt).toHaveValue(new RegExp(`^${TRANSCRIPT}`));
    await pressKey(notice, "Enter");
    await expect(panel.locator("[data-update-line]")).toHaveText(UPDATE_WORK_WORDS.words);
    await regionShot(panel, test.info().outputPath("evidence/update-waits-for-words.png"));
    expect(installed(), "installed before the dictated words were sent").toEqual([]);
    await page.keyboard.press("Escape");

    await pressKey(prompt, "Enter");
    await expect.poll(installed, { timeout: 60_000 }).toEqual([OFFERED]);
  } finally {
    await launched.close();
  }
});
