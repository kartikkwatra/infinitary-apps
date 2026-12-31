import { automationRuleSchema } from "@shared/automation";
import type { InvokeResponse } from "@shared/ipc";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { inLanguage } from "../../src/shared/i18n/current";
import * as m from "../../src/shared/i18n/messages.generated";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// Settings → Automation said an event rule's sentence ("When a message
// arrives in Google") in English whatever the app's language, since it showed
// the core's English `when`; it says it in the app's language from the rule's
// event facts, and still says `when` for a home that sends no facts.
// Fixture: two paused event rules parsed by the published schema, as the core
// lists them: one with its event facts, one as an older home lists it.
const LANGUAGE = "de";
const base = {
  state: "paused",
  revision: 1,
  nextFire: null,
  lastFired: null,
  captainRequested: true,
  prompt: "Sort these by urgency: {{events}}",
};
const RULES = [
  automationRuleSchema.parse({
    ...base,
    id: "rule_mail",
    name: "Triage new mail",
    spec: { kind: "event", integration: "google", event: "message_received" },
    when: "When a message arrives in Google",
    event: {
      kind: "google",
      event: "message_received",
      label: "A message arrives",
      name: "Google",
    },
  }),
  automationRuleSchema.parse({
    ...base,
    id: "rule_older",
    name: "Failed runs",
    spec: { kind: "event", integration: "github", event: "workflow_run_failed" },
    when: "When a workflow run fails in GitHub",
  }),
];

const say = <T,>(words: () => T) => inLanguage(LANGUAGE, words);
const header = () =>
  (document.querySelector("[data-automation-state]") as HTMLElement | null)?.innerText ?? "";

test("Settings → Automation says an event rule's sentence in the app's language", async () => {
  await openSize();
  const home = freshHome();
  const prefs = home["inf:shell:preferences"] as InvokeResponse<"inf:shell:preferences">;
  const bridge = fakeBridge({
    ...home,
    "inf:shell:preferences": {
      ...prefs,
      appearance: { ...prefs.appearance, language: LANGUAGE },
    },
    "inf:automation:list": { state: "ready", rules: RULES },
    "inf:automation:history": () => [],
    "inf:automation:preview": () => ({ dates: [] }),
    "inf:automation:notes": () => [],
  });
  await openWindow(bridge);
  await userEvent.click(
    page.getByRole("button", { name: say(m.shellTopBarSettings), exact: true }),
  );
  await userEvent.click(
    page.getByRole("tab", { name: say(m.panelSettingsAutomation), exact: true }),
  );

  await userEvent.click(page.getByText("Triage new mail", { exact: true }));
  await expect
    .poll(header)
    .toContain(say(() => m.automationWhenEventMessageArrives({ integration: "Google" })));
  expect(header()).not.toContain("When a message arrives");

  await userEvent.click(page.getByText("Failed runs", { exact: true }));
  await expect.poll(header).toContain("When a workflow run fails in GitHub");
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
