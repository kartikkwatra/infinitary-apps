import { describe, expect, it } from "vitest";
import { type AutomationSpec, SCHEDULE_DETAILS } from "./automation";
import {
  type AutomationEventFact,
  automationEventWhen,
  automationEventWords,
  automationWhenWords,
} from "./automationWords";
import { inLanguage } from "./i18n/current";
import { isPseudoLanguage, SOURCE_LANGUAGE } from "./i18n/languages";
import { CATALOG_LANGUAGES } from "./i18n/messages.generated";

/**
 * An automation's schedule and the prompt's insert chips read in the app's
 * language wherever Settings → Automation shows them, on the computer and in
 * the phones' Settings, instead of English beside the language's own words.
 */

const ZONE = "America/Los_Angeles";
const SPECS: Record<string, AutomationSpec> = {
  hour: { kind: "every", minutes: 60 },
  hours: { kind: "every", minutes: 120 },
  minute: { kind: "every", minutes: 1 },
  minutes: { kind: "every", minutes: 15 },
  daily: { kind: "daily", hour: 8, minute: 0, timeZone: ZONE },
  twice: { kind: "daily", hour: 8, minute: 0, alsoAt: [{ hour: 14, minute: 0 }], timeZone: ZONE },
  monday: { kind: "weekly", days: [1], hour: 9, minute: 30, timeZone: ZONE },
  days: { kind: "weekly", days: [5, 1, 3], hour: 16, minute: 0, timeZone: ZONE },
  weekdays: { kind: "weekly", days: [1, 2, 3, 4, 5], hour: 9, minute: 0, timeZone: ZONE },
  weekends: { kind: "weekly", days: [0, 6], hour: 10, minute: 0, timeZone: ZONE },
  everyDay: { kind: "weekly", days: [0, 1, 2, 3, 4, 5, 6], hour: 7, minute: 0, timeZone: ZONE },
  once: { kind: "once", at: Date.UTC(2026, 9, 11, 14, 0) },
  unconnected: { kind: "event", integration: "github-old", event: "issue_opened" },
};
const words = (tag: string) =>
  inLanguage(tag, () =>
    Object.fromEntries(
      Object.entries(SPECS).map(([name, spec]) => [name, automationWhenWords(spec)]),
    ),
  );
const TRANSLATED = CATALOG_LANGUAGES.filter(
  (tag) => tag !== SOURCE_LANGUAGE && !isPseudoLanguage(tag),
);

describe("an automation's schedule in words", () => {
  it("reads in English as before, a list of days joined as a list", () => {
    expect(words("en")).toEqual({
      hour: "Every hour",
      hours: "Every 2 hours",
      minute: "Every minute",
      minutes: "Every 15 minutes",
      daily: "Every day at 8:00 AM",
      twice: "Every day at 8:00 AM and 2:00 PM",
      monday: "Mondays at 9:30 AM",
      days: "Mon, Wed and Fri at 4:00 PM",
      weekdays: "Weekdays at 9:00 AM",
      weekends: "Weekends at 10:00 AM",
      everyDay: "Every day at 7:00 AM",
      once: expect.stringMatching(/^Once, \w+, Oct 11, /),
      unconnected: "When something happens in an integration not connected now",
    });
  });

  it("reads in German from the catalog", () => {
    expect(words("de")).toMatchObject({
      hour: "Jede Stunde",
      hours: "Alle 2 Stunden",
      minute: "Jede Minute",
      minutes: "Alle 15 Minuten",
      monday: expect.stringMatching(/^Montags um /),
      days: expect.stringMatching(/^Mo, Mi und Fr um /),
      weekdays: expect.stringMatching(/^Werktags um /),
      once: expect.stringMatching(/^Einmal, /),
      unconnected: "Wenn etwas in einer gerade nicht verbundenen Integration passiert",
    });
  });

  it("holds no Latin letters in Arabic", () => {
    for (const [name, said] of Object.entries(words("ar")))
      expect(said, name).not.toMatch(/[A-Za-z]/);
  });

  it("reads differently from the English in every other catalog language", () => {
    const english = words("en");
    for (const tag of TRANSLATED) {
      for (const [name, said] of Object.entries(words(tag)))
        expect(said, `${tag} ${name}`).not.toBe(english[name]);
    }
  });
});

describe("the prompt's insert chips", () => {
  const labels = (tag: string) => inLanguage(tag, () => SCHEDULE_DETAILS.map((one) => one.label));

  it("keep their English labels and tokens in English", () => {
    expect(labels("en")).toEqual(["Scheduled time", "Time zone", "Missed runs", "Events"]);
  });

  it("are labelled in every other catalog language while the tokens stay as the first mate reads them", () => {
    const english = labels("en");
    for (const tag of TRANSLATED) {
      for (const [at, label] of labels(tag).entries()) expect(label, tag).not.toBe(english[at]);
      expect(inLanguage(tag, () => SCHEDULE_DETAILS.map((one) => one.token))).toEqual([
        "{{scheduled time}}",
        "{{time zone}}",
        "{{missed runs}}",
        "{{events}}",
      ]);
    }
  });
});

describe("an event rule's sentence", () => {
  const MAIL: AutomationEventFact = {
    kind: "google",
    event: "message_received",
    label: "A message arrives",
    name: "Google",
  };
  const RUN: AutomationEventFact = {
    kind: "github-enterprise",
    event: "workflow_run_failed",
    label: "A workflow run fails",
    name: "GitHub at work",
  };
  // An event the catalog holds no sentence for, such as a panel's own.
  const PANEL: AutomationEventFact = {
    kind: "panel",
    event: "order_shipped",
    label: "An order ships",
    name: "Shop",
  };
  const event = { kind: "event", integration: "google", event: "message_received" } as const;

  it("reads in English exactly as the core's English words the first mate reads", () => {
    for (const fact of [MAIL, RUN, PANEL])
      expect(inLanguage("en", () => automationEventWhen(fact))).toBe(
        automationEventWords(fact.label, fact.name),
      );
    expect(inLanguage("en", () => automationEventWhen(MAIL))).toBe(
      "When a message arrives in Google",
    );
  });

  it("reads as the event's own sentence in German, with the integration's name kept", () => {
    expect(inLanguage("de", () => automationEventWhen(MAIL))).toBe(
      "Wenn in Google eine Nachricht ankommt",
    );
    expect(inLanguage("de", () => automationEventWhen(RUN))).toBe(
      "Wenn in GitHub at work ein Workflow-Lauf fehlschlägt",
    );
  });

  it("keeps the integration's own English label inside the language's frame when the catalog has no sentence", () => {
    expect(inLanguage("de", () => automationEventWhen(PANEL))).toBe(
      "Wenn in Shop „an order ships“ eintritt",
    );
  });

  it("reads differently from the English in every other catalog language", () => {
    const english = inLanguage("en", () => automationEventWhen(MAIL));
    for (const tag of TRANSLATED) {
      const said = inLanguage(tag, () => automationEventWhen(MAIL));
      expect(said, tag).not.toBe(english);
      expect(said, tag).toContain("Google");
    }
  });

  it("is what a rule's When says from its facts, and the core's English from a home without them", () => {
    expect(inLanguage("de", () => automationWhenWords(event, { when: "x", event: MAIL }))).toBe(
      "Wenn in Google eine Nachricht ankommt",
    );
    expect(
      inLanguage("de", () =>
        automationWhenWords(event, { when: "When a message arrives in Google" }),
      ),
    ).toBe("When a message arrives in Google");
  });
});
