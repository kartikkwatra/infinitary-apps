import {
  type AutomationEventFact,
  automationEventWhen,
  automationEventWords,
} from "@shared/automationWords";
import { inLanguage } from "@shared/i18n/current";
import { describe, expect, it } from "vitest";
import { answerChangedEvent } from "./answerWatch";
import { APP_EVENTS } from "./appEvents";
import type { IntegrationEventSpec } from "./binding";
import { DISCORD_EVENTS } from "./providers/discord/discordEvents";
import { GITHUB_RELEASE_EVENTS } from "./providers/githubReleases";
import { GITHUB_RUN_EVENTS } from "./providers/githubRuns";
import { CALENDAR_CHANGED_EVENT } from "./providers/google/calendar";
import { GMAIL_MESSAGE_EVENT } from "./providers/google/gmail";
import { INBOX_EVENT } from "./providers/inbox";
import { SLACK_EVENTS } from "./providers/mcp/slackEvents";
import { X_EVENTS } from "./providers/mcp/xEvents";

/**
 * Every event the app's own kinds tell has a whole sentence of its own in
 * the catalog, so Settings words a rule listening to it in the app's
 * language, and that sentence's English is the core's English `when` the
 * first mate reads (src/shared/automationWords.ts).
 */

const WATCH = answerChangedEvent({
  every: 1,
  reads: "",
  filters: [],
  read: () => "unreadable",
});
const TOLD: (readonly [string, readonly IntegrationEventSpec[]])[] = [
  ...APP_EVENTS.map((source) => [source.id, source.events] as const),
  ["github", [...GITHUB_RUN_EVENTS, ...GITHUB_RELEASE_EVENTS, WATCH]],
  ["github-enterprise", [...GITHUB_RUN_EVENTS, ...GITHUB_RELEASE_EVENTS]],
  ["google", [GMAIL_MESSAGE_EVENT, CALENDAR_CHANGED_EVENT, WATCH]],
  ["mcp", [...SLACK_EVENTS, ...X_EVENTS, WATCH]],
  ["discord", DISCORD_EVENTS],
  ["inbox", [INBOX_EVENT]],
];
const facts: AutomationEventFact[] = TOLD.flatMap(([kind, events]) =>
  events.map((spec) => ({ kind, event: spec.name, label: spec.label, name: "Studio" })),
);

describe("an event rule's sentence for each event the app's kinds tell", () => {
  it("reads in English as the core's English words", () => {
    for (const fact of facts)
      expect(
        inLanguage("en", () => automationEventWhen(fact)),
        fact.event,
      ).toBe(automationEventWords(fact.label, fact.name));
  });

  it("is a sentence of its own in German, never the English label inside a frame", () => {
    for (const fact of facts) {
      const said = inLanguage("de", () => automationEventWhen(fact));
      expect(said, `${fact.kind}/${fact.event}`).toContain("Studio");
      expect(said, `${fact.kind}/${fact.event}`).not.toContain(
        `${fact.label.charAt(0).toLowerCase()}${fact.label.slice(1)}`,
      );
    }
  });
});
