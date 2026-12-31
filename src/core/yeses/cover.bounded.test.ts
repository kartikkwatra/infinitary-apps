import type { IntegrationAllowance, IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { githubIntegration, IntegrationsService } from "../integrations";
import type { IntegrationAskStore } from "../integrations/askStore";
import type { IntegrationActionSpec, IntegrationBinding } from "../integrations/binding";
import { placeAsks } from "../integrations/placeAsks";
import { forgeScope } from "../integrations/scopes";
import { IntegrationSettingsStore } from "../integrations/store";
import { actionSignature, IntegrationYeses, scopeOf } from "./integrationYeses";
import { type ActionWrite, type ApiWrite, cover, type OutsideCaller } from "./outsideYeses";

/**
 * Bounded check of the one consent check (part 2 of the approved plan for
 * one consent model, INF-8232): `cover` alone decides whether an outside
 * write goes without the captain's click. Each `it` names the plan's rule
 * it owns; R6 is owned by lastingYes.bounded.test.ts, and R3's merge and
 * default-branch parts and R7 by sentOnce.bounded.test.ts, beside this file.
 *
 * R1: every write that goes names exactly one source that let it go.
 * R3: no yes lets an unsafe data reader's change or send, or an Off
 *     action, go.
 * R4: a typed yes covers a write only when its sign-in, action, place, the
 *     action's description and its rule mark all match the yes; the
 *     Settings rule covers the whole action, so its place does not matter.
 * R5: a yes in words passes only the writes the captain's answer A allows:
 *     on the task's own project or through the github.com sign-in.
 * R10 (the captain, of a task that only answers: "Always ask, whatever
 *     lasting yes is saved", and "make it clear the ask is only triggered
 *     because the task is not originally allowed to change anything"): a
 *     task that only answers sends no change on any yes but Allow for this
 *     task, and its answer says the task is the reason exactly when the
 *     same write from a task meant to change things would have gone and the
 *     crew's mode does not keep it, which gives its own reason first
 *     (`mode.bounded.test.ts`).
 * R8 (part 3): a yes from the action gate passes no write named with it.
 * And the split part 3 closes: one write to another repository that goes
 * on a place yes as an action call now asks through that same connection
 * as an API write. R2 is owned by oneCard.bounded.test.ts, which drives
 * both tools. Every crewmate here works under Full access;
 * mode.bounded.test.ts owns what the crew's mode changes (R9, step 3).
 */

const EFFECTS = ["reads", "changes", "sends"] as const;
const BOOLS = [false, true] as const;

/** Every caller of an action call: the first mate, a panel, a crewmate, a reader's, and one of a task that answers, with and without an outside action. */
const ACTION_CALLERS: OutsideCaller[] = [
  { kind: "firstmate" },
  { kind: "panel" },
  { kind: "task", taskId: "t-1", reader: false, mode: "full" },
  { kind: "task", taskId: "t-1", reader: true, mode: "full" },
  { kind: "task", taskId: "t-1", reader: false, mode: "full", answers: true },
  { kind: "task", taskId: "t-1", reader: false, mode: "full", answers: true, sideEffect: true },
];

/** The yeses an action call may hold, in the order the plan gives (typed yeses, step 3). */
const TYPED_ORDER = ["always", "group", "place-asks", "place", "task"] as const;

describe("one check for an action call", () => {
  it("R1, R3 and R10: goes on exactly the first typed yes that holds, a reader's change or send never goes, and an answer task's goes on its own task's yes alone", () => {
    let cases = 0;
    for (const caller of ACTION_CALLERS)
      for (const effect of EFFECTS)
        for (const passesOn of BOOLS)
          for (const rule of BOOLS)
            for (const group of BOOLS)
              for (const placeAsks of BOOLS)
                for (const place of BOOLS)
                  for (const task of BOOLS) {
                    const held = {
                      always: rule,
                      group,
                      "place-asks": placeAsks,
                      place,
                      task,
                    };
                    const read: string[] = [];
                    const seen = (name: string, held: boolean) => {
                      read.push(name);
                      return held;
                    };
                    const request: ActionWrite = {
                      kind: "action",
                      effect,
                      passesOn,
                      yeses: {
                        rule: () => seen("always", rule),
                        group: () => seen("group", group),
                        placeAsks: () => seen("place-asks", placeAsks),
                        place: () => seen("place", place),
                        task: (taskId) => seen(`task ${taskId}`, task),
                      },
                    };
                    const answer = cover(request, caller);
                    cases++;
                    const label = JSON.stringify({
                      caller,
                      effect,
                      passesOn,
                      held,
                    });
                    const reader = caller.kind === "task" && caller.reader;
                    if (reader) {
                      // Only a read the captain Always allowed themselves runs, on a place that does not pass it on.
                      const runs = effect === "reads" && !passesOn && rule;
                      expect(answer, label).toEqual(
                        runs ? { goes: "reader" } : { asks: true, screen: false },
                      );
                      // No yes smaller than the rule is ever read for a reader.
                      expect(
                        read.filter((one) => one !== "always"),
                        label,
                      ).toEqual([]);
                      continue;
                    }
                    if (
                      caller.kind === "task" &&
                      caller.answers &&
                      !caller.sideEffect &&
                      effect !== "reads"
                    ) {
                      const lasting = rule || group || placeAsks || place;
                      expect(answer, label).toEqual(
                        task
                          ? { goes: "task" }
                          : {
                              asks: true,
                              screen: false,
                              ...(lasting ? { onlyAnswers: true } : {}),
                            },
                      );
                      continue;
                    }
                    // Allow for this task covers only its own task's crewmate.
                    const first = TYPED_ORDER.find(
                      (source) => held[source] && (source !== "task" || caller.kind === "task"),
                    );
                    expect(answer, label).toEqual(
                      first ? { goes: first } : { asks: true, screen: caller.kind === "task" },
                    );
                    if (first) {
                      // The one source named is a yes that held, and none after it was read.
                      const named = first === "task" ? "task t-1" : first;
                      expect(read.at(-1), label).toBe(named);
                    }
                  }
    expect(cases).toBe(6 * 3 * 2 * 2 * 2 * 2 * 2 * 2);
  });
});

/** Every sign-in an API write goes through. */
const SIGN_INS: ApiWrite["signIn"][] = [
  { via: "project" },
  { via: "account" },
  { via: "connection", name: "GitHub" },
];
/** No named yes, one that still stands, one that no longer does. */
const ALLOWANCES = [undefined, "card-standing", "card-gone"] as const;
const STANDING = {
  card: "card-standing",
  words: "reply to the issue thanking them",
};

describe("one check for an API write", () => {
  it("R1, R3, R5 and R10: goes on its own project or a standing yes in words only where answer A lets words pass, and on no words for a task that only answers", () => {
    let cases = 0;
    // A run start is always on the task's own project (`startsRun`), so only an own write varies it.
    for (const signIn of SIGN_INS)
      for (const own of BOOLS)
        for (const runStart of own ? BOOLS : [false])
          for (const reader of BOOLS)
            for (const answers of BOOLS)
              for (const sideEffect of BOOLS)
                for (const allowance of ALLOWANCES) {
                  const asked: string[] = [];
                  const request: ApiWrite = {
                    kind: "api",
                    signIn,
                    own,
                    runStart: () => runStart,
                    ...(allowance ? { allowance } : {}),
                    standing: (_task, named) => {
                      asked.push(named);
                      return named === STANDING.card ? STANDING : undefined;
                    },
                  };
                  const caller: OutsideCaller = {
                    kind: "task",
                    taskId: "t-1",
                    reader,
                    mode: "full",
                    answers,
                    sideEffect,
                    project: true,
                  };
                  const answer = cover(request, caller);
                  cases++;
                  const label = JSON.stringify({
                    signIn,
                    own,
                    runStart,
                    reader,
                    mode: "full",
                    answers,
                    sideEffect,
                    allowance,
                  });

                  // Worked out from the plan's order, not from the code.
                  const project = signIn.via === "project";
                  const heldOnOwn = (answers || sideEffect) && !runStart;
                  const goesAtOnce = !reader && project && own && !heldOnOwn;
                  const onlyAnswers = answers && !sideEffect && !reader;
                  // Answer A: words pass on the task's own project or through the github.com sign-in,
                  // never for a reader or a task that only answers.
                  const wordsMayPass =
                    !reader &&
                    !onlyAnswers &&
                    (signIn.via === "account" || (project && own && heldOnOwn));

                  if (reader) {
                    expect("goes" in answer, label).toBe(false);
                    expect(asked, label).toEqual([]);
                  }
                  if (goesAtOnce) {
                    expect(answer, label).toEqual({ goes: "own-project" });
                    expect(asked, label).toEqual([]);
                    continue;
                  }
                  // A task meant to change things sends its own project's write at once, and one
                  // through the github.com sign-in on a yes in words that still stands.
                  const goesOtherwise =
                    (project && own) || (signIn.via === "account" && allowance === STANDING.card);
                  expect("onlyAnswers" in answer, label).toBe(onlyAnswers && goesOtherwise);
                  if (allowance === undefined) {
                    expect(answer, label).toMatchObject({
                      asks: true,
                      keep: { soft: wordsMayPass },
                    });
                    expect("passedNothing" in answer, label).toBe(false);
                  } else if (!wordsMayPass) {
                    expect(answer, label).toMatchObject({
                      asks: true,
                      keep: { soft: false },
                      passedNothing: allowance,
                    });
                    // Read only to say why it asks.
                    if (!onlyAnswers) expect(asked, label).toEqual([]);
                  } else if (allowance === STANDING.card) {
                    expect(answer, label).toEqual({
                      goes: "words",
                      yes: STANDING,
                    });
                  } else {
                    expect(answer, label).toEqual({
                      refused: "not-standing",
                      allowance,
                    });
                  }
                }
    expect(cases).toBe(3 * 3 * 2 * 2 * 2 * 3);
  });

  it("R8: a yes the action gate kept, named as an allowance, passes no write for any caller or sign-in", () => {
    let cases = 0;
    for (const signIn of SIGN_INS)
      for (const own of BOOLS)
        for (const runStart of own ? BOOLS : [false])
          for (const reader of BOOLS)
            for (const answers of BOOLS)
              for (const sideEffect of BOOLS)
                for (const connection of [undefined, "c-github"]) {
                  const request: ApiWrite = {
                    kind: "api",
                    signIn,
                    own,
                    runStart: () => runStart,
                    allowance: GATE_YES.card,
                    standing: (_task, named) => (named === GATE_YES.card ? GATE_YES : undefined),
                    ...(connection ? { connection: () => connection } : {}),
                  };
                  const caller: OutsideCaller = {
                    kind: "task",
                    taskId: "t-1",
                    reader,
                    mode: "full",
                    answers,
                    sideEffect,
                    project: true,
                  };
                  const answer = cover(request, caller);
                  cases++;
                  const label = JSON.stringify({
                    signIn,
                    own,
                    runStart,
                    reader,
                    mode: "full",
                    answers,
                    sideEffect,
                    connection,
                  });
                  // The only write that goes is one its own project sends with no yes at all.
                  const project = signIn.via === "project";
                  const heldOnOwn = (answers || sideEffect) && !runStart;
                  if (!reader && project && own && !heldOnOwn) {
                    expect(answer, label).toEqual({ goes: "own-project" });
                    continue;
                  }
                  expect("goes" in answer, label).toBe(false);
                  const wordsMayPass =
                    !reader &&
                    !(answers && !sideEffect) &&
                    (signIn.via === "account" || (project && own && heldOnOwn));
                  if (wordsMayPass)
                    expect(answer, label).toEqual({
                      refused: "gate-yes",
                      allowance: GATE_YES.card,
                    });
                  else
                    expect(answer, label).toMatchObject({
                      asks: true,
                      passedNothing: GATE_YES.card,
                    });
                }
    expect(cases).toBe(3 * 3 * 2 * 2 * 2 * 2);
  });
});

/** An Already allowed entry the action gate kept for the one call it stopped. */
const GATE_YES = {
  card: "card-gate",
  words: "Yes, run that once",
  gate: true as const,
};

describe("one check over the kept typed yeses", () => {
  const REF = "c-github";
  const REPO = "/repos/octo/meterlab";
  const description = "Send a write to the GitHub API";

  function spec(words: string): IntegrationActionSpec {
    return {
      name: "write",
      description: words,
      effect: "changes",
      scope: forgeScope("github"),
    } as unknown as IntegrationActionSpec;
  }

  /** Every typed yes of one call, each read from its own store. */
  function typed(
    store: IntegrationSettingsStore,
    yeses: IntegrationYeses,
    ref: string,
    at: IntegrationActionSpec,
    input: unknown,
  ): ActionWrite["yeses"] {
    // GitHub's binding declares no place that asks the captain itself.
    const row = { ref, binding: {}, connection: { actions: [at] } };
    return {
      rule: () => yeses.ruleAllows(ref, at),
      group: () => yeses.groupAllows(ref, at),
      placeAsks: () => placeAsks(store, row, at),
      place: () => yeses.placeAllows(ref, at, input),
      task: (taskId) => yeses.taskAllows(taskId, ref, at, input),
    };
  }

  function call(path: string) {
    return { method: "POST", path, body: '{"body":"Thanks for the report."}' };
  }

  /**
   * The yeses kept for one place through their one writer: Always allow
   * here, and Allow for this task as the captain's click keeps it.
   */
  function kept() {
    const store = new IntegrationSettingsStore(scratchDir("infinitary-cover-yeses-"));
    // Each task keeps its own yeses, as the task's delivery facts do.
    const allowances = new Map<string, IntegrationAllowance[]>();
    const asks: IntegrationAskStore = {
      keep: () => {},
      take: () => ({ refused: "no ask is taken here" }),
      record: () => {},
      allowances: (taskId) => allowances.get(taskId) ?? [],
      allow: (taskId, allowance) => {
        allowances.set(taskId, [...(allowances.get(taskId) ?? []), allowance]);
      },
    };
    const yeses = new IntegrationYeses(store, asks, () => 1_765_000_000_000);
    const at = spec(description);
    const input = call(`${REPO}/issues/7/comments`);
    const scope = scopeOf(at, input);
    expect(yeses.keepPlace(REF, at, scope, "card-place")).toBe(true);
    const ask: IntegrationAsk = {
      id: "ia-1",
      kind: "integration",
      integration: "github",
      connection: REF,
      place: "GitHub",
      action: "write",
      input: JSON.stringify(input),
      scope: { key: scope.key, words: scope.words },
      at: 1_765_000_000_000,
    };
    expect(yeses.allowForTask("t-1", REF, at, ask)).toBeDefined();
    return { store, yeses };
  }

  it("R4: a place or task yes covers a write only when sign-in, action, place, description and rule mark all match", () => {
    let cases = 0;
    const paths: [string, boolean][] = [
      [`${REPO}/issues/7/comments`, true],
      // Another change inside the same repository is the same place.
      [`${REPO}/issues/9/comments`, true],
      ["/repos/octo/other/issues/7/comments", false],
    ];
    for (const sameRef of BOOLS)
      for (const sameAction of BOOLS)
        for (const [path, samePlace] of paths)
          for (const sameDescription of BOOLS)
            for (const sameMark of BOOLS) {
              const { store, yeses } = kept();
              if (!sameMark) store.writeRuleMarks({ [REF]: { write: "changed-once" } });
              const base = spec(
                sameDescription ? description : "Send a write to the GitHub REST API",
              );
              const at = sameAction
                ? base
                : ({ ...base, name: "write-file" } as IntegrationActionSpec);
              const ref = sameRef ? REF : "c-github-2";
              const input = call(path);
              const request: ActionWrite = {
                kind: "action",
                effect: at.effect,
                passesOn: false,
                yeses: typed(store, yeses, ref, at, input),
              };
              const all = sameRef && sameAction && samePlace && sameDescription && sameMark;
              const label = JSON.stringify({
                sameRef,
                sameAction,
                path,
                sameDescription,
                sameMark,
              });
              cases++;
              expect(cover(request, { kind: "firstmate" }), label).toEqual(
                all ? { goes: "place" } : { asks: true, screen: false },
              );
              // With the place forgotten, only the task's own yes is left to cover it.
              yeses.forget(
                REF,
                "write",
                scopeOf(spec(description), call(`${REPO}/issues/7/comments`)).key,
              );
              expect(
                cover(request, {
                  kind: "task",
                  taskId: "t-1",
                  reader: false,
                  mode: "full",
                }),
                label,
              ).toEqual(all ? { goes: "task" } : { asks: true, screen: true });
              expect(
                cover(request, {
                  kind: "task",
                  taskId: "t-2",
                  reader: false,
                  mode: "full",
                }),
                label,
              ).toEqual({
                asks: true,
                screen: true,
              });
            }
    expect(cases).toBe(2 * 2 * 3 * 2 * 2);
  });

  it("R4: the Settings rule covers a write only when its sign-in, action and description match, in any place", () => {
    let cases = 0;
    const paths = [
      `${REPO}/issues/7/comments`,
      "/repos/octo/other/issues/7/comments",
      "/user/repos",
    ];
    for (const sameRef of BOOLS)
      for (const sameAction of BOOLS)
        for (const sameDescription of BOOLS)
          for (const path of paths) {
            const store = new IntegrationSettingsStore(scratchDir("infinitary-cover-rule-"));
            const yeses = new IntegrationYeses(store, undefined, () => 1_765_000_000_000);
            // Always allow on the whole action keeps its signature, as `IntegrationsService.setRule` does.
            store.writeApprovals({
              [REF]: { write: actionSignature(spec(description)) },
            });
            const base = spec(
              sameDescription ? description : "Send a write to the GitHub REST API",
            );
            const at = sameAction
              ? base
              : ({ ...base, name: "write-file" } as IntegrationActionSpec);
            const ref = sameRef ? REF : "c-github-2";
            const input = call(path);
            const request: ActionWrite = {
              kind: "action",
              effect: at.effect,
              passesOn: false,
              yeses: typed(store, yeses, ref, at, input),
            };
            const all = sameRef && sameAction && sameDescription;
            const label = JSON.stringify({
              sameRef,
              sameAction,
              sameDescription,
              path,
            });
            cases++;
            expect(cover(request, { kind: "panel" }), label).toEqual(
              all ? { goes: "always" } : { asks: true, screen: false },
            );
          }
    expect(cases).toBe(2 * 2 * 2 * 3);
  });

  it("closes the split: one write to another repository that goes on a place yes as an action call asks through that connection as an API write", () => {
    const { store, yeses } = kept();
    const at = spec(description);
    const input = call(`${REPO}/issues/7/comments`);
    const asAction = cover(
      {
        kind: "action",
        effect: "changes",
        passesOn: false,
        yeses: typed(store, yeses, REF, at, input),
      },
      { kind: "task", taskId: "t-other", reader: false, mode: "full" },
    );
    expect(asAction).toEqual({ goes: "place" });
    const asApi = cover(
      {
        kind: "api",
        signIn: { via: "project" },
        own: false,
        runStart: () => false,
        allowance: STANDING.card,
        standing: () => STANDING,
        connection: () => REF,
      },
      {
        kind: "task",
        taskId: "t-other",
        reader: false,
        mode: "full",
        project: true,
      },
    );
    expect(asApi).toEqual({
      asks: true,
      keep: {
        why: "it goes outside this task's own project, so it asks the captain",
        soft: false,
      },
      passedNothing: STANDING.card,
      through: REF,
    });
  });
});

describe("an Off action and every typed yes", () => {
  /** The integrations service over the GitHub binding, its writes recorded instead of sent. */
  function service() {
    const store = new IntegrationSettingsStore(scratchDir("infinitary-cover-off-"));
    const writes: string[] = [];
    const ran = async (who: string, input: { method?: string; path: string }) => {
      writes.push(`${who} ${input.method ?? "GET"} ${input.path}`);
      return '{"id":7}';
    };
    const binding = githubIntegration({
      signIns: {
        stateOf: () => "ok",
        loginOf: () => "octo",
        checkNow: async () => {},
        signOut: () => {},
      },
      gateway: {
        read: (taskId, input) => ran(taskId, input),
        readAsSeat: (input) => ran("seat", input),
        write: (taskId, input) => ran(taskId, input),
        writeAsSeat: (input) => ran("seat", input),
        readAsPanel: (panel, input) => ran(panel, input),
        writeAsPanel: (panel, input) => ran(panel, input),
      },
    });
    const kept = new Map<string, IntegrationAsk>();
    const allowances = new Map<string, IntegrationAllowance[]>();
    const integrations = new IntegrationsService({
      bindings: [binding],
      store,
      asks: {
        keep: (_taskId, ask) => {
          kept.set(ask.id, ask);
        },
        keepForFirstmate: (ask) => {
          kept.set(ask.id, ask);
          return `integration-ask-${ask.id}`;
        },
        keepForPanel: (ask) => {
          kept.set(ask.id, ask);
          return { card: `integration-ask-${ask.id}` };
        },
        present: () => {},
        take: (_taskId, id) => {
          const ask = kept.get(id);
          if (!ask || ask.sentAt !== undefined) return { refused: "already taken or absent" };
          ask.sentAt = 1;
          return { ask };
        },
        record: () => {},
        allow: (taskId, allowance) => {
          allowances.set(taskId, [...(allowances.get(taskId) ?? []), allowance]);
        },
        allowances: (taskId) => allowances.get(taskId) ?? [],
      },
    });
    const reason = "Reply on the issue the task fixed.";
    const input = {
      method: "POST",
      path: `${REPO_PATH}/issues/7/comments`,
      body: "{}",
    };
    const calls = {
      task: () => integrations.forTask("t-1").call("GitHub", "write", input, undefined, reason),
      firstmate: () => integrations.call({ kind: "firstmate" }, "GitHub", "write", input, reason),
      panel: () =>
        integrations
          .forPanel({
            key: "workspace:meter-board",
            title: "Meter board",
            uses: [
              {
                integration: "GitHub",
                actions: ["write"],
                why: "Replies on issues.",
              },
            ],
          })
          .call("GitHub", "write", input),
    };
    const latest = () => [...kept.values()].at(-1)?.id ?? "";
    return { store, integrations, writes, calls, latest };
  }

  const REPO_PATH = "/repos/octo/meterlab";
  const FORMS = ["rule", "place", "task"] as const;

  it("R3: an Off action runs for no caller, whichever typed yeses were kept for it", async () => {
    let cases = 0;
    for (let held = 0; held < 2 ** FORMS.length; held++)
      for (const caller of ["task", "firstmate", "panel"] as const) {
        const f = service();
        const has = (form: (typeof FORMS)[number]) => (held & (1 << FORMS.indexOf(form))) !== 0;
        // Each yes is kept through the captain's own click, as the app keeps it.
        if (has("task")) {
          await f.calls.task();
          await f.integrations.sendAsk("t-1", f.latest(), "task");
        }
        if (has("place")) {
          await f.integrations.forTask("t-2").call(
            "GitHub",
            "write",
            {
              method: "POST",
              path: `${REPO_PATH}/issues/9/comments`,
              body: "{}",
            },
            undefined,
            "Reply on another issue.",
          );
          await f.integrations.sendAsk("t-2", f.latest(), "always");
        }
        if (has("rule")) f.integrations.setRule("github", "write", true);
        const label = JSON.stringify({ caller, held: FORMS.filter(has) });
        // Before the switch, the yeses kept let the call run: the rule and a place for anyone, the task yes for its crewmate.
        const covers = has("rule") || has("place") || (has("task") && caller === "task");
        const ranBefore = f.writes.length;
        await f.calls[caller]();
        expect(f.writes.length - ranBefore, label).toBe(covers ? 1 : 0);
        const settings = f.store.read();
        f.store.write({
          ...settings,
          github: { ...settings.github, off: ["write"] },
        });
        const before = f.writes.length;
        const answer = await f.calls[caller]();
        cases++;
        expect(answer.refused, label).toBe("refused");
        expect(answer.text, label).toContain("is off");
        expect(f.writes.length, label).toBe(before);
      }
    expect(cases).toBe(8 * 3);
  });
});

/**
 * Bounded check of group rules (docs/integrations.md, "Group rules"; the
 * captain's answers on the group-rules plan: Changes sets reads and changes
 * and leaves destructive tools and sends on their own rule, and a tool the
 * server adds later takes its group's rule at once).
 *
 * G1: one press on a group sets exactly that group's actions the server
 *     does not mark destructive, and every other action keeps its rule; a
 *     press that would allow sends, or that sets nothing, changes nothing.
 * G2: after any two presses, a tool the server adds later goes on the group
 *     rule exactly when its group was last set to Always allowed, it is not
 *     destructive and not a send; a tool that was there at a press and is
 *     reworded asks again, while one following its group keeps following.
 */
describe("a group press and its standing rule", () => {
  type Kind = "read" | "change" | "destroy" | "send";
  const KINDS: Kind[] = ["read", "change", "destroy", "send"];
  const EFFECT_OF = {
    read: "reads",
    change: "changes",
    destroy: "changes",
    send: "sends",
  } as const;
  const PRESSES = EFFECTS.flatMap((effect) => BOOLS.map((allowed) => ({ effect, allowed })));

  function tool(kind: Kind, name: string, words = `Does ${name} on the tracker.`) {
    return {
      name,
      label: name,
      effect: EFFECT_OF[kind],
      ...(kind === "destroy" ? { destructive: true as const } : {}),
      description: words,
      input: z.strictObject({}),
    } as IntegrationActionSpec;
  }

  /** The real service over one MCP server whose tool list the case changes. */
  function tracker(kinds: readonly Kind[]) {
    const store = new IntegrationSettingsStore(scratchDir("infinitary-cover-group-"));
    const actions = kinds.map((kind, i) => tool(kind, `${kind}_${i}`));
    const binding: IntegrationBinding = {
      kind: "mcp",
      connections: () => [
        {
          id: "mcp-tracker",
          name: "Tracker",
          account: "sam",
          health: "ok",
          actions,
        },
      ],
      check: async () => {},
      remove: () => {},
      call: async () => ({ text: "done" }),
    };
    const service = new IntegrationsService({
      bindings: [binding],
      store,
      asks: {
        keep: () => {},
        present: () => {},
        take: () => ({ refused: "none" }),
        record: () => {},
      },
    });
    const rules = () =>
      Object.fromEntries(
        (service.view().integrations[0]?.actions ?? []).map((one) => [one.name, one.rule]),
      );
    return { service, actions, rules };
  }

  /**
   * Every list of up to three tools, as kinds in one fixed order: the rule
   * sets each tool from its own kind alone, so the order of a list adds no case.
   */
  function lists(): Kind[][] {
    const out: Kind[][] = [];
    const grow = (now: Kind[], from: number) => {
      if (now.length) out.push(now);
      if (now.length < 3)
        for (let k = from; k < KINDS.length; k++) grow([...now, KINDS[k] as Kind], k);
    };
    grow([], 0);
    return out;
  }

  it("G1: a press sets exactly its group's non-destructive actions, for every list of up to three tools, starting rules and press", () => {
    let cases = 0;
    for (const kinds of lists())
      for (let start = 0; start < 2 ** kinds.length; start++)
        for (const press of PRESSES) {
          const f = tracker(kinds);
          f.actions.forEach((spec, i) => {
            if (start & (1 << i)) f.service.setRule("mcp-tracker", spec.name, true);
          });
          const before = f.rules();
          // Worked out from the captain's answers, not from the code.
          const sets = kinds.map((kind) => EFFECT_OF[kind] === press.effect && kind !== "destroy");
          const refused = (press.allowed && press.effect === "sends") || !sets.some(Boolean);
          const label = JSON.stringify({ kinds, start, press });
          cases++;
          if (refused) {
            expect(
              () => f.service.setGroupRule("mcp-tracker", press.effect, press.allowed),
              label,
            ).toThrow();
            expect(f.rules(), label).toEqual(before);
            continue;
          }
          f.service.setGroupRule("mcp-tracker", press.effect, press.allowed);
          const want = Object.fromEntries(
            f.actions.map((spec, i) => [
              spec.name,
              sets[i] ? (press.allowed ? "allow" : "ask") : before[spec.name],
            ]),
          );
          expect(f.rules(), label).toEqual(want);
        }
    expect(cases).toBe(6 * (4 * 2 + 10 * 4 + 20 * 8));
  });

  /*
   * G2's rule, from the captain's answer "Yes: it takes its group's rule at
   * once" and the plan's "a reworded tool asks again": a tool the server
   * adds takes its group's standing rule, Always allowed or asking, at once
   * and keeps it until a press on its own group or its own line sets it, so
   * a press on another group changes nothing for it; never when destructive
   * or a send; and a tool that was there at a press asks once reworded,
   * while one following its group keeps following (the captain's answer on
   * the review of group rules: "Leave it as built").
   */
  it("G2: after any two presses, a tool added before or after the second follows its group only when allowed and not destructive or a send, and a reworded tool asks", () => {
    let cases = 0;
    for (const first of PRESSES)
      for (const second of PRESSES) {
        const f = tracker(KINDS);
        const press = (one: { effect: (typeof EFFECTS)[number]; allowed: boolean }) => {
          try {
            f.service.setGroupRule("mcp-tracker", one.effect, one.allowed);
          } catch {
            // A refused press changes nothing, which G1 owns.
          }
        };
        press(first);
        for (const kind of KINDS) f.actions.push(tool(kind, `between_${kind}`));
        press(second);
        // A group's standing rule is its last press that went: sends never go allowed.
        const allowedNow = (effect: string) => {
          const last = [first, second]
            .filter((one) => one.effect === effect && !(one.allowed && effect === "sends"))
            .at(-1);
          return last?.allowed === true;
        };
        for (const [i, spec] of [...f.actions].entries())
          if (i < KINDS.length)
            f.actions[i] = {
              ...spec,
              description: `${spec.description} Now also archives.`,
            };
        for (const kind of KINDS) f.actions.push(tool(kind, `added_${kind}`));
        const rules = f.rules();
        const label = JSON.stringify({ first, second });
        cases++;
        for (const kind of KINDS) {
          const follows = kind !== "destroy" && kind !== "send" && allowedNow(EFFECT_OF[kind]);
          const want = follows ? "allow" : "ask";
          expect(rules[`between_${kind}`], `${label} added between ${kind}`).toBe(want);
          expect(rules[`added_${kind}`], `${label} added ${kind}`).toBe(want);
        }
        for (const [i, kind] of KINDS.entries())
          expect(rules[`${kind}_${i}`], `${label} reworded ${kind}`).toBe("ask");
      }
    expect(cases).toBe(36);
  });
});
