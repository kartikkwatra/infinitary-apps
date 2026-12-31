import { describe, expect, it, vi } from "vitest";
import { askFirstGate, PUBLISH_CALL } from "../../../tests/helpers/askFirstGate";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  handedCard,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { GUARD } from "../../../tests/helpers/planCards";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { EMIT_CARD_TOOL } from "../pi/cardTool";
import { actionKey } from "../policy/actionOrder";
import { bindTool } from "../session/tools";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { reviewHistory } from "./reviewHistory";
import { renderWake } from "./wakes";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/**
 * The rule, from outside request #3264: the captain's choice on a card that
 * asks a permission, a no included, goes back to the crewmate that asked and
 * to no one else. It never closes the task, never counts as its answer, and
 * no builder that did not ask is handed it or reads it in its review history,
 * while the asking task's own history keeps it for its reviewer. Only a card
 * that is the answer itself, marked `answering` or offering the plan's parts,
 * still answers the task (docs/delivery-rigor.md, "What the captain already
 * allowed": a yes given on a plan reaches the parts its approval files). An
 * empty list of steps names nothing, so it makes no card the plan's.
 *
 * A bounded check: every permission below under everything its crewmate can
 * declare beside it, with either choice, on an answer task and on a change,
 * each a case of its own on the real supervisor. A review's own permission is
 * `reviewYes.test.ts`'s.
 */

fakeCrewTimersEachTest();

const CONSENT = {
  id: "consent",
  title: "Publish the test package once?",
  body: "<p>The check needs the package on the registry.</p>",
  actions: [
    {
      id: "yes",
      label: "Publish it once",
      follows: "The package goes out once. Any later publish asks again.",
      default: true,
    },
    {
      id: "no",
      label: "Leave it unpublished",
      follows: "Nothing goes out, and the package stays built.",
    },
  ],
};
const COVERS = "Publishing the test package once";
/** The finished change the asking task is built on, whose builder asked nothing. */
const EARLIER = "earlier-change";

const PERMISSIONS = ["none", "a marked yes", "a stopped call", "a check approval"] as const;
type Permission = (typeof PERMISSIONS)[number];

/** What the crewmate declares beside it, with whether that says the card is the answer, or goes on. */
const SAYS = [
  { what: "nothing", fields: {}, answers: false, continues: false },
  { what: "asking", fields: { asking: true }, answers: false, continues: false },
  { what: "continues", fields: { continues: true }, answers: false, continues: true },
  { what: "answering", fields: { answering: true }, answers: true, continues: false },
  {
    what: "an empty list of steps",
    fields: { required_actions: [] },
    answers: false,
    continues: false,
  },
  {
    what: "the plan's parts",
    fields: { parts: [GUARD], required_actions: [] },
    answers: true,
    continues: false,
  },
] as const;

const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await tick();
};

async function asked(
  task: "answer" | "change",
  permission: Permission,
  declared: Record<string, unknown>,
) {
  const crewmate = fakeCrewmate();
  const builder = fakeCrewmate();
  const h = setup(crewmate, { crewmates: [builder] });
  h.supervisor.setFirstmateHooks({
    notifyOp: (wake, origin, ref) => {
      h.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref);
    },
    retryConverse: vi.fn(),
  });
  // A check's approval names a commit, so its task works in a project whatever it delivers.
  const inProject = task === "change" || permission === "a check approval";
  if (inProject) {
    seedProject(h.db, {
      id: "meter",
      name: "meter",
      path: scratchDir("infinitary-meter-"),
      origin: "https://github.com/octo/meter.git",
      delivery: "direct-pr",
    });
    vi.mocked(h.workspace.branchHead).mockResolvedValue("a".repeat(40));
  }
  seedTask(h.tasks, {
    id: EARLIER,
    title: "Package the installer",
    status: "completed",
    outcome: "The package builds.",
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Try the package install",
    shape: { basis: h.tasks.get(EARLIER)?.key as string },
    intent: {
      ...intentOf("try the package install"),
      ...(task === "answer" ? { constraints: [{ kind: "read-only" as const }] } : {}),
    },
    ...(inProject ? { repoId: "meter" } : {}),
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  const spec = h.specs[0];
  if (!spec) throw new Error("the crewmate did not start");
  const gate = askFirstGate(h.tasks);
  if (permission === "a stopped call")
    expect(await gate.decide(taskId, "local", PUBLISH_CALL)).toMatchObject({ run: false });
  if (permission === "a check approval") {
    const report = (validation: unknown) =>
      spec.onReport?.("The live check.", undefined, { validation } as never);
    await report({
      kind: "plan",
      previousRevision: 0,
      reason: "The install runs against the real registry.",
      scenarios: [
        {
          id: "install",
          source: "Try the package install.",
          importance: "required",
          action: "Publish the test package and install it.",
          expected: "The install finds the package.",
          adverse: "A stand-in registry would not show it.",
          environment: "The real registry",
          signal: "The transcript names the package.",
          boundary: "The public registry",
          resources: "Your own registry account",
          cost: "One published test version",
        },
      ],
    });
    await report({
      kind: "request",
      request: { kind: "check", id: "ask", head: "a".repeat(40), scenario: "install" },
    });
  }
  await bindTool(EMIT_CARD_TOOL, spec).run({
    ...CONSENT,
    ...declared,
    ...(permission === "a marked yes" ? { allows: { action: "yes", covers: COVERS } } : {}),
    ...(permission === "a stopped call"
      ? { allows: { action: "yes", covers: COVERS, gate: actionKey(PUBLISH_CALL) } }
      : {}),
    ...(permission === "a check approval"
      ? { validation_request: { request: "ask", action: "yes" } }
      : {}),
  } as never);
  await endTurn(crewmate, taskId, "The question is up.");
  await settle();
  const card = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
  if (!card) throw new Error("the card did not go up");
  const before = crewmate.promptCalls.length;
  const wakes = h.inbox.allFor(FIRSTMATE_RECIPIENT).length;
  return {
    ...h,
    taskId,
    cardId: card.id,
    crewmate,
    builder,
    gate,
    choose: async (action: string) => {
      h.supervisor.cardActions.act(card.id, action, "chrome", { answers: [] });
      await settle();
    },
    crewmateHeard: () => crewmate.promptCalls.slice(before).map(String),
    firstmateHeard: () => h.inbox.allFor(FIRSTMATE_RECIPIENT).slice(wakes).map(renderWake),
  };
}

describe("the captain's choice on a card that asks a permission (bounded check)", () => {
  for (const task of ["answer", "change"] as const)
    for (const permission of PERMISSIONS)
      for (const says of SAYS)
        for (const choice of CONSENT.actions) {
          // Only an answer task's card offers a plan's parts.
          if (task === "change" && says.what === "the plan's parts") continue;
          const answers = !says.continues && (permission === "none" || says.answers);
          it(`${answers ? "answers" : "goes back on"} an ${task} task: ${permission}, declaring ${says.what}, on ${choice.id}`, async () => {
            const h = await asked(task, permission, says.fields);
            await h.choose(choice.id);

            const closes = answers && task === "answer";
            expect(h.tasks.get(h.taskId)?.status).toBe(closes ? "done" : "active");
            expect(h.tasks.capture.resultHandoffOf(h.taskId)).toBe(answers);
            const chosen = h.crewmateHeard().filter((heard) => heard.includes(choice.label));
            expect(chosen).toHaveLength(closes ? 0 : 1);
            const told = h.firstmateHeard().filter((heard) => heard.includes(choice.label));
            expect(told).toHaveLength(closes ? 1 : 0);
            const answersRead = (id: string) =>
              reviewHistory(h.tasks, h.tasks.get(id) as TaskRecord).flatMap((entry) =>
                entry.kind === "answer" ? [entry.card] : [],
              );
            expect(answersRead(h.taskId)).toEqual([h.cardId]);
            expect(answersRead(EARLIER)).toEqual(
              permission === "none" || says.answers ? [h.cardId] : [],
            );
            if (permission === "a stopped call")
              expect(await h.gate.decide(h.taskId, "local", PUBLISH_CALL)).toMatchObject({
                run: choice.id === "yes" && !closes,
              });
          });
        }
});

describe("a builder briefed from a task whose crewmate asked a permission", () => {
  it("reads the answer and never the yes", async () => {
    const h = await asked("answer", "a marked yes", {});
    await h.choose("yes");
    vi.setSystemTime(Date.now() + 1_000);
    await h.specs[0]?.onCard?.({
      id: "result",
      title: "The install works",
      body: "<p>The package installs on a clean computer.</p>",
      actions: [],
      answering: true,
    } as never);
    await endTurn(h.crewmate, h.taskId, "The install works.");
    await settle();
    const result = h.supervisor.cards.snapshot().find((card) => card.title === "The install works");
    h.supervisor.pressNote(result?.id as string);
    await settle();
    expect(h.tasks.get(h.taskId)).toMatchObject({ status: "done", closedReason: "answered" });

    await h.supervisor.intake.commission({
      title: "Ship the package",
      intent: intentOf("ship the package"),
      shape: { basis: h.tasks.get(h.taskId)?.key as string },
    });
    await vi.waitFor(() => expect(h.builder.promptCalls).toHaveLength(1));
    const brief = String(h.builder.promptCalls[0]);
    expect(handedCard(brief).body).toContain("The package installs on a clean computer.");
    expect(brief).not.toContain("Publish it once");
  });
});
