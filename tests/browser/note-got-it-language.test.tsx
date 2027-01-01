import type { InvokeResponse } from "@shared/ipc";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { inLanguage } from "../../src/shared/i18n/current";
import * as m from "../../src/shared/i18n/messages.generated";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, shownEntry } from "./stack";
import { openSize, openWindow } from "./window";

// INF-11056: with Arabic saved as the window's language, a note's Got it
// button and the words it shows at rest read the English typed into the core.
// The home here speaks English, as a phone or another computer's window may
// speak a language other than the home's.
const LANGUAGE = "ar";
const WORDS = {
  title: "خطة الوصول جاهزة",
  body: "لم يبق شيء لتقرره. اكتب في الحقل إن أردت إضافة شيء.",
};

test("a note's Got it button reads in the language the window speaks", async () => {
  const seeded = subscribed(await seededHome(WORDS));
  const prefs = seeded["inf:shell:preferences"] as InvokeResponse<"inf:shell:preferences">;
  const home = {
    ...seeded,
    "inf:shell:preferences": { ...prefs, appearance: { ...prefs.appearance, language: LANGUAGE } },
  };
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await openSize();
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: WORDS.title, exact: true })).toBeVisible();

  const gotIt = inLanguage(LANGUAGE, () => m.cardGotIt());
  // An accessible description folds the space between two facts into one.
  const rest = inLanguage(LANGUAGE, () => m.cardGotItRest()).replace(/\s+/g, " ");
  // The Arabic words must differ from the English, or this test could not see the defect.
  expect(gotIt).not.toBe(inLanguage("en", () => m.cardGotIt()));
  expect(rest).not.toBe(inLanguage("en", () => m.cardGotItRest()));
  const button = page
    .elementLocator(shownEntry() as HTMLElement)
    .getByRole("button", { name: new RegExp(`^${gotIt}`) });
  await expect.element(button).toBeVisible();
  await expect.element(button).toHaveAttribute("data-note-done", "got-it");
  await expect.element(button).toHaveAccessibleDescription(rest);
});
