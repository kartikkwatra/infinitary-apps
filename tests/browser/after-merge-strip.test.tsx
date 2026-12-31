import { AFTER_MERGE_DOER_WORDS, AFTER_MERGE_LEAD } from "@shared/afterMerge";
import type { RiskAssessment } from "@shared/risk";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { REQUIRED_ACTIONS_LEAD } from "../../src/renderer/src/cards/requiredActionsWords";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { intersects } from "./layout";
import { bodyDrawn, inCardBody, SHOWN_ENTRY, stageAtRest } from "./stack";
import { openWindow } from "./window";

/**
 * INF-3149, the captain's direction C on a merge card's after-merge steps:
 * "the box takes too much prime real state space ... it blocks the main card
 * body". The steps move into the body, where they scroll with it, as one
 * strip: the captain's own steps first under a label in the warning color,
 * then the crew's. Nothing sits pinned between the body and the field, and
 * Merge stays in view. INF-8391, the captain's "it should be close to the
 * bottom": the strip ends the body, after the change's own account.
 */

const TITLE = "The alert triage skill is ready to merge";
const PARAGRAPH = "The skill reads the alert, finds the failing model and names who owns it.";
const RISK: RiskAssessment = {
  declared: {
    blast: { level: "low", why: "One new skill file" },
    behavior: { level: "medium", why: "Adds a skill you opt into" },
    undo: { level: "low", why: "Revert and done" },
    evidence: { level: "medium", why: "Read through; not run on a live alert" },
    sensitivity: { level: "low", why: "None" },
    novelty: { level: "medium", why: "A new skill beside the others" },
    deps: { level: "low", why: "Nothing added" },
  },
};

test("a merge card's after-merge steps end its body and scroll with it, the captain's first", async () => {
  const bridge = fakeBridge(await seededHome({ title: TITLE, risk: RISK, paragraph: PARAGRAPH }));
  bridge.answer("inf:cards:seen-update", { ok: true });
  // The app's usual window, where the captain's photo showed the body squeezed.
  await page.viewport(1200, 800);
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();
  const frame = await bodyDrawn(TITLE);
  await stageAtRest();
  expect(document.querySelector(`${SHOWN_ENTRY} [data-card-attachment-row]`)).toBeNull();

  // One strip ends the body: the captain's steps under a lead in the
  // warning color, then the crew's under an untinted lead, every word shown.
  const strip = await inCardBody(
    TITLE,
    (paragraph) => {
      const panel = document.querySelector("[data-inf-after-merge]");
      if (!panel) return null;
      const shown = [...document.body.children].filter(
        (part) => part instanceof HTMLElement && !part.hidden,
      );
      const account = [...document.body.querySelectorAll("p")].filter(
        (part) => part.textContent === paragraph,
      );
      const probe = document.createElement("span");
      probe.style.color = "var(--warn)";
      document.body.append(probe);
      const warn = getComputedStyle(probe).color;
      probe.remove();
      const lead = (who: string) =>
        getComputedStyle(panel.querySelector(`[data-inf-after-merge-lead="${who}"]`) as Element)
          .color;
      const { x, y, width, height } = panel.getBoundingClientRect();
      return {
        last: shown.at(-1) === panel,
        accountCount: account.length,
        accountEnd: Math.max(...account.map((part) => part.getBoundingClientRect().bottom)),
        sections: [...panel.querySelectorAll("section")].map((section) => ({
          label: section.getAttribute("aria-label"),
          words: section.textContent,
        })),
        captainWarn: lead("captain") === warn,
        crewWarn: lead("crew") === warn,
        box: { x, y, width, height },
      };
    },
    PARAGRAPH,
  );
  if (!strip) throw new Error("The body drew no after-merge strip");
  expect(strip.last, "the strip is the body's last part").toBe(true);
  // The seed writes the paragraph three times in each of the body's four sections.
  expect(strip.accountCount).toBe(12);
  expect(strip.accountEnd, "the change's own account ends above the strip").toBeLessThanOrEqual(
    strip.box.y,
  );
  expect(strip.sections.map((section) => section.label)).toEqual([
    REQUIRED_ACTIONS_LEAD,
    AFTER_MERGE_LEAD,
  ]);
  expect(strip.sections[0]?.words).toContain("Link the skill after merge\u2003your dotfiles");
  expect(strip.sections[0]?.words).toContain("The skill is not available until it is linked.");
  expect(strip.sections[1]?.words).toContain("DOT-41 Add the skill to the team's index");
  expect(strip.sections[1]?.words).toContain(AFTER_MERGE_DOER_WORDS.firstmate);
  expect(strip.captainWarn).toBe(true);
  expect(strip.crewWarn).toBe(false);

  const at = frame.getBoundingClientRect();
  const chart = document.querySelector(`${SHOWN_ENTRY} [data-risk-chart]`)?.getBoundingClientRect();
  if (!chart) throw new Error("The card drew no risk chart");
  const onScreen = { ...strip.box, x: strip.box.x + at.x, y: strip.box.y + at.y };
  expect(intersects(onScreen, chart)).toBe(false);

  // Merge is in view, and reading to the end brings the whole strip into the
  // body's view, just above the field and Merge.
  const merge = page.getByRole("button", { name: "Merge", exact: true });
  await expect.element(merge).toBeInViewport();
  const scroller = document.querySelector<HTMLElement>(`${SHOWN_ENTRY} [data-card-body]`);
  if (!scroller) throw new Error("The card drew no body scroller");
  scroller.scrollTop = scroller.scrollHeight;
  await stageAtRest();
  const view = scroller.getBoundingClientRect();
  const top = frame.getBoundingClientRect().y + strip.box.y;
  expect(top).toBeGreaterThanOrEqual(view.top);
  expect(top + strip.box.height).toBeLessThanOrEqual(view.bottom);
  await expect.element(merge).toBeInViewport();
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
