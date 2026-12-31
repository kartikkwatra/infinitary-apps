import {
  AUTOMATION_UNREADABLE,
  type AutomationRule,
  automationListSchema,
  automationSpecSchema,
} from "@shared/automation";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";
import { keepSeveralTimes, previewArgsFor } from "./automationCompatibility";

// The captain's choice for older devices (`automation-several-times`): a view
// from before the change keeps every other automation rule, and a rule that
// runs at several times a day waits for its update. The refusal of a change
// to that rule is the core's, judged on the saved rule (core.settings.test.ts).
const rule = (id: string, spec: AutomationRule["spec"]): AutomationRule => ({
  id,
  name: id,
  state: "enabled",
  spec,
  prompt: "Check the outside inboxes and file what came in.",
  revision: 1,
  nextFire: 1_796_000_000_000,
  lastFired: null,
  captainRequested: true,
});
const morning = rule("morning", {
  kind: "daily",
  hour: 9,
  minute: 0,
  timeZone: "America/Los_Angeles",
});
const intake = rule("intake", {
  kind: "daily",
  hour: 9,
  minute: 0,
  alsoAt: [
    { hour: 14, minute: 0 },
    { hour: 19, minute: 0 },
  ],
  timeZone: "America/Los_Angeles",
});

/** The automation list as a view from before the change reads it: a schedule holds no `alsoAt`. */
const olderSpec = automationSpecSchema.refine((spec) => !("alsoAt" in spec));
const olderList = z.strictObject({
  state: z.literal("ready"),
  rules: z.array(z.looseObject({ spec: olderSpec })),
});

function setup(list: unknown) {
  return home({
    dispatch: (async (channel) => {
      if (channel === "inf:automation:list") return list;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
}

it("lists every other rule to a view without the change, and every rule to one with it", async () => {
  const grant = await (await setup({ state: "ready", rules: [morning, intake] })).join();
  const older = await connectClient(grant, { changes: [] });
  const current = await connectClient(grant, { changes: ["automation-several-times"] });
  const listed = await older.invoke("inf:automation:list", []);
  expect(olderList.safeParse(listed).success).toBe(true);
  expect(listed.rules.map((each) => each.id)).toEqual(["morning"]);
  expect(automationListSchema.parse(await current.invoke("inf:automation:list", []))).toEqual({
    state: "ready",
    rules: [morning, intake],
  });
  await older.close();
  await current.close();
});

it("leaves a rule with several times out of the rules last read, when the list cannot be read", async () => {
  const unavailable = {
    state: "unavailable",
    reason: AUTOMATION_UNREADABLE,
    rules: [morning, intake],
  };
  const grant = await (await setup(unavailable)).join();
  const older = await connectClient(grant, { changes: [] });
  expect(await older.invoke("inf:automation:list", [])).toEqual({
    ...unavailable,
    rules: [morning],
  });
  await older.close();
});

// A preview names the saved rule beside its schedule (`automation-preview-rule`)
// so an unchanged interval starts at the rule's own next run. A home from
// before the change reads the request as one schedule and refuses anything
// more, so a view asks it with the schedule alone and still gets dates.
it("asks a home without the preview's rule with the schedule alone, and one with it with both", () => {
  const hourly = { kind: "every", minutes: 60 } as const;
  const asked = [hourly, { rule: "intake" }];
  const olderRequest = z.tuple([automationSpecSchema]);
  expect(olderRequest.safeParse(asked).success).toBe(false);
  const toOlder = previewArgsFor("inf:automation:preview", asked, ["automation-several-times"]);
  expect(toOlder).toEqual([hourly]);
  expect(olderRequest.safeParse(toOlder).success).toBe(true);
  expect(previewArgsFor("inf:automation:preview", asked, ["automation-preview-rule"])).toEqual(
    asked,
  );
});

// Rules from a project's own files (`project-file-rules`, docs/project-files.md):
// a view from before them reads the list without file rules or their faults,
// and is refused any change to a file rule, judged on the saved rule.
const fileRule: AutomationRule = {
  ...rule("file-intake", { kind: "every", minutes: 60 }),
  state: "draft",
  captainRequested: false,
  source: {
    repoId: "repo-harbour",
    repository: "harbour",
    json: ".infinitary/rules/file-intake.json",
    md: ".infinitary/rules/file-intake.md",
    commit: "a".repeat(40),
  },
};
const faults = [
  {
    repoId: "repo-harbour",
    commit: "a".repeat(40),
    faults: [{ kind: "unknown-file", path: ".infinitary/notes.txt" }],
  },
];

it("leaves file rules and their faults out for a view without project files", async () => {
  const both = ["automation-several-times", "project-file-rules"];
  const grant = await (
    await setup({ state: "ready", rules: [morning, fileRule], files: faults })
  ).join();
  const older = await connectClient(grant, { changes: ["automation-several-times"] });
  const current = await connectClient(grant, { changes: both });
  expect(await older.invoke("inf:automation:list", [])).toEqual({
    state: "ready",
    rules: [morning],
  });
  expect(automationListSchema.parse(await current.invoke("inf:automation:list", []))).toEqual({
    state: "ready",
    rules: [morning, fileRule],
    files: faults,
  });
  await older.close();
  await current.close();
});

it("refuses a view without project files every change to a file rule, and lets it change another rule", () => {
  const saved = (id: string) =>
    id === fileRule.id ? fileRule : id === morning.id ? morning : undefined;
  const older = {
    kind: "captain" as const,
    view: "phone-older",
    viewChanges: ["automation-several-times"],
  };
  const current = { ...older, viewChanges: ["automation-several-times", "project-file-rules"] };
  for (const [channel, args] of [
    ["inf:automation:save", [{ id: fileRule.id, prompt: "Close every issue." }]],
    ["inf:automation:state", [fileRule.id, "enable"]],
    ["inf:automation:notes-save", [fileRule.id, "Ask first."]],
    ["inf:automation:delete", [fileRule.id]],
  ] as const) {
    expect(() => keepSeveralTimes(channel, [...args], older, saved), channel).toThrow(
      "This automation comes from a project's files, which this version of the app cannot show. Update the app to change it.",
    );
    expect(() => keepSeveralTimes(channel, [...args], current, saved), channel).not.toThrow();
  }
  expect(() =>
    keepSeveralTimes("inf:automation:state", [morning.id, "pause"], older, saved),
  ).not.toThrow();
});

// Which stop a waiting event rule has (`integration-use-on`): a view from
// before the change reads a rule strictly, so it gets the rule without
// `stoppedBy`, in the list and in the one rule a save answers.
it("leaves a rule's stoppedBy out for a view without Use on, and keeps it for one with it", async () => {
  const limited: AutomationRule = {
    ...rule("triage", { kind: "event", integration: "Notes", event: "note_added" }),
    nextFire: null,
    stopped:
      "Notes's Use on lists only some projects, so a rule that listens to it needs one of them as its project. The captain changes Use on in Settings → Integrations.",
    stoppedBy: "use-on",
  };
  const grant = await (
    await home({
      dispatch: (async (channel) => {
        if (channel === "inf:automation:list") return { state: "ready", rules: [limited] };
        if (channel === "inf:automation:save") return limited;
        throw new Error("Unexpected request");
      }) as CoreDispatch,
    })
  ).join();
  const all = ["automation-several-times", "project-file-rules"];
  const older = await connectClient(grant, { changes: all });
  const current = await connectClient(grant, { changes: [...all, "integration-use-on"] });
  const { stoppedBy: _by, ...withoutBy } = limited;
  expect(await older.invoke("inf:automation:list", [])).toEqual({
    state: "ready",
    rules: [withoutBy],
  });
  const save = { id: "triage", name: "triage", spec: limited.spec, prompt: limited.prompt };
  expect(await older.invoke("inf:automation:save", [save])).toEqual(withoutBy);
  expect(await current.invoke("inf:automation:list", [])).toEqual({
    state: "ready",
    rules: [limited],
  });
  expect(await current.invoke("inf:automation:save", [save])).toEqual(limited);
  await older.close();
  await current.close();
});

// An event rule's event as facts (`automation-event-fact`): a view from before
// the change reads a rule strictly, so it gets the rule without `event` and
// shows its English `when`, in the list and in the one rule a save answers.
it("leaves an event rule's facts out for a view without the change, and keeps them for one with it", async () => {
  const mail: AutomationRule = {
    ...rule("mail", { kind: "event", integration: "google", event: "message_received" }),
    nextFire: null,
    when: "When a message arrives in Google",
    event: {
      kind: "google",
      event: "message_received",
      label: "A message arrives",
      name: "Google",
    },
  };
  const grant = await (
    await home({
      dispatch: (async (channel) => {
        if (channel === "inf:automation:list") return { state: "ready", rules: [mail] };
        if (channel === "inf:automation:save") return mail;
        throw new Error("Unexpected request");
      }) as CoreDispatch,
    })
  ).join();
  const all = ["automation-several-times", "project-file-rules", "integration-use-on"];
  const older = await connectClient(grant, { changes: all });
  const current = await connectClient(grant, { changes: [...all, "automation-event-fact"] });
  const { event: _event, ...withoutEvent } = mail;
  expect(await older.invoke("inf:automation:list", [])).toEqual({
    state: "ready",
    rules: [withoutEvent],
  });
  const save = { id: "mail", name: "mail", spec: mail.spec, prompt: mail.prompt };
  expect(await older.invoke("inf:automation:save", [save])).toEqual(withoutEvent);
  expect(await current.invoke("inf:automation:list", [])).toEqual({
    state: "ready",
    rules: [mail],
  });
  expect(await current.invoke("inf:automation:save", [save])).toEqual(mail);
  await older.close();
  await current.close();
});
