/**
 * The captain's rule for Save and defer (2026-12-29): it puts the plan's own
 * task back in the backlog, and starting it reactivates that same task, never
 * a new one. A bounded check on a real CrewSupervisor through the crew harness:
 *
 *   Whatever order a plan is saved, started, started twice and carried across
 *   an app restart in, it stays one open task with one card: saving files,
 *   closes and builds nothing, starting brings that card back with the
 *   captain's picks unsent and builds nothing, and only their own Approve and
 *   build hands the plan on.
 *
 * Every order of up to three moves of six: Save by the captain's click or by
 * its crewmate on their words, Start by the captain or by the first mate, a
 * double press of Start, and a restart.
 */
import type { Card } from "@shared/cards";
import { describe, expect, it, vi } from "vitest";
import {
  askedOn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  reboot,
  tick,
} from "../../../tests/helpers/crewHarness";
import { firstmateSeat } from "../../../tests/helpers/firstmateTools";
import { GUARD, PRIVACY, plannerWithPlanCard } from "../../../tests/helpers/planCards";
import { REPLY_TOOL } from "../pi/crewmateTaskTools";
import { type BoundTool, bindTool } from "../session/tools";
import type { TaskRecord } from "../storage/taskRecords";
import type { CrewmateSpec } from "./crewSession";
import type { CrewSupervisor } from "./crewSupervisor";
import { HoldsBehind } from "./holdsBehind";
import type { TypedWake } from "./wakes";

fakeCrewTimersEachTest();

const MOVES = ["save", "save-by-words", "start", "firstmate-start", "double", "restart"] as const;
type Move = (typeof MOVES)[number];
const BOUND = 3;

/** Every order of up to `BOUND` moves that begins with `first`. */
function ordersFrom(first: Move): Move[][] {
  let longest: Move[][] = [[first]];
  const all = [...longest];
  for (let length = 2; length <= BOUND; length += 1) {
    longest = longest.flatMap((order) => MOVES.map((move) => [...order, move]));
    all.push(...longest);
  }
  return all;
}

const SAVE = { kind: "word" as const, backlog: true as const };
const PLAN = {
  body: `<fieldset><legend>Where should the guard go?</legend>
<label><input type="radio" name="where" value="settings" data-inf-recommended> Settings</label>
<label><input type="radio" name="where" value="welcome"> Welcome</label>
<label><input type="radio" name="where" value="other" data-inf-write-in> Something else</label>
</fieldset>`,
  actions: [
    { id: "abandon", label: "Abandon", follows: "Its author takes it from here.", declines: true },
    { id: "defer", label: "Save and defer", until: SAVE },
    {
      id: "build",
      label: "Approve and build",
      follows: "Its author takes it from here.",
      default: true,
    },
  ],
  parts: [PRIVACY, GUARD],
  required_actions: [],
};
/** The captain picked Welcome, not the recommended Settings. */
const WELCOME = { name: "where", values: ["welcome"], labels: ["Welcome"], changed: true };

/** Their tick on the guard's own row, which its planner did not recommend. */
const TICKED = { name: "careful", values: ["guard"], labels: [], changed: true };
/** A question whose Run it answer, though recommended, is a yes to something sensitive. */
const CHECK_QUESTION = `<fieldset data-inf-options-only><legend>Run the check on your account?</legend>
<label><input type="radio" name="check" value="run" data-inf-recommended> Run it</label>
<label><input type="radio" name="check" value="skip"> Leave it out</label>
</fieldset>`;
const CHECK_ALLOWS = {
  action: "build",
  covers: "One check on the account you signed in.",
  when: [{ question: "check", values: ["run"] }],
};
const RUN_IT = { name: "check", values: ["run"], labels: ["Run it"], changed: true };

/** A plan card the captain picked an answer on and has not sent. */
async function pickedPlan(plan: Record<string, unknown> = PLAN, answers = [WELCOME]) {
  const h = await plannerWithPlanCard(plan);
  const cardId = h.plan.id;
  h.cardDrafts.change(cardId, {
    since: 0,
    ...(h.plan.lifecycleId ? { lifecycle: h.plan.lifecycleId } : {}),
    answers,
  });
  let app: CrewSupervisor = h.supervisor;
  const shown = (): Card | undefined =>
    app.cards.snapshot().find((card) => card.taskId === h.taskId);
  const start = () => app.hostOps.runTaskOp(h.taskId, "start-task");
  const run: Record<Move, () => Promise<unknown> | unknown> = {
    save: () => {
      if (shown()) app.cardActions.act(cardId, "defer", "chrome", { answers });
    },
    "save-by-words": async () => {
      if (!shown()) return;
      app.cardActions.replyToCard(cardId, "save it for later");
      await tick();
      await bindTool(REPLY_TOOL, h.specs.at(-1) as CrewmateSpec).run({
        card_id: cardId,
        text: "Saved.",
        answers_message: askedOn(app, cardId),
        puts_off: SAVE,
      } as never);
    },
    start,
    "firstmate-start": () => {
      const record = h.tasks.get(h.taskId);
      if (record?.backlogSince != null) app.hostOps.startFromBacklog(record, "firstmate");
    },
    double: () => {
      start();
      start();
    },
    restart: async () => {
      await app.disposeAll();
      app = reboot(
        h,
        vi.fn(async () => fakeCrewmate()),
        {
          specs: h.specs,
          tasks: h.tasks,
          cardStore: h.cardStore,
          inbox: h.inbox,
          endedCardDrafts: h.cardDrafts,
          keptCardDraft: (id) => h.cardDrafts.kept(id),
          giveBackCardDraft: (id, lifecycle, draft) =>
            void h.cardDrafts.giveBack(id, lifecycle, draft),
        },
      );
      app.setFirstmateHooks({
        notifyOp: () => {},
        notifyCaptainChoice: () => {},
        retryConverse: vi.fn(),
      } as never);
    },
  };
  return {
    ...h,
    cardId,
    shown,
    app: () => app,
    move: async (move: Move) => {
      await run[move]();
      await tick();
    },
    draft: () => h.cardDrafts.read().find((draft) => draft.cardId === cardId),
  };
}

describe("a saved plan is the same task, in every order of saving and starting it", () => {
  it.each(MOVES)("in every order that begins with %s", async (first) => {
    for (const order of ordersFrom(first)) {
      const h = await pickedPlan();
      let saved = false;
      for (const [index, move] of order.entries()) {
        await h.move(move);
        if (move.startsWith("save")) saved = true;
        else if (move !== "restart") saved = false;
        const at = `${order.slice(0, index + 1).join(", ")}`;
        // One open task and nothing filed or built.
        expect(
          h.tasks.list().map((row) => row.id),
          at,
        ).toEqual([h.taskId]);
        const task = h.tasks.get(h.taskId);
        expect(task?.status, at).toBe("active");
        expect(task?.backlogSince != null, at).toBe(saved);
        // Saved, its card is put away; otherwise that one card asks, with the pick unsent.
        const card = h.shown();
        expect(card?.id, at).toBe(saved ? undefined : h.cardId);
        if (card) {
          expect(
            card.actions.map((action) => action.id),
            at,
          ).toEqual(expect.arrayContaining(["abandon", "defer", "build"]));
          expect(h.draft(), at).toMatchObject({
            lifecycle: card.lifecycleId,
            answers: [WELCOME],
          });
        }
      }
      await h.app().disposeAll();
    }
  });

  // The approved plan's rule: earlier answers come back as picks, never as a consent.
  it.each(["save", "save-by-words"] as const)(
    "asks a yes to something sensitive again after %s, keeping the other picks",
    async (save) => {
      const h = await pickedPlan(
        {
          ...PLAN,
          body: `${PLAN.body}${CHECK_QUESTION}`,
          allows: CHECK_ALLOWS,
        },
        [RUN_IT, WELCOME],
      );
      expect(h.draft()?.answers).toEqual([RUN_IT, WELCOME]);
      await h.move(save);
      await h.move("start");
      expect(h.draft()?.answers).toEqual([WELCOME]);
    },
  );

  // The approved plan: "build words still build", with no card asking whether to.
  it.each(["save", "save-by-words"] as const)(
    "files the parts and closes the plan when the first mate starts it on the captain's words after %s",
    async (save) => {
      const h = await pickedPlan();
      await h.move(save);
      const seat = await firstmateSeat({ ...h, supervisor: h.app() } as never);
      const update = seat.tools.find((tool) => tool.name === "update_task") as BoundTool;
      await update.run({ task: h.taskId, start_plan: {} } as never);
      await tick();
      const plan = h.tasks.get(h.taskId);
      expect(plan).toMatchObject({ status: "done", closedReason: "answered" });
      expect(
        h.tasks
          .list()
          .filter((row) => row.id !== h.taskId)
          .map((row) => row.title)
          .toSorted(),
      ).toEqual([GUARD.title, PRIVACY.title]);
      expect(h.shown()).toBeUndefined();
      expect(h.app().cards.putOffs.savedTasks().size).toBe(0);
    },
  );

  // The approved plan: a saved plan keeps its earlier answers, and build words still build, as
  // Approve and build would, never with a yes to something sensitive.
  it.each([
    ["the pick and the tick they left", [WELCOME, TICKED], [GUARD.title], [GUARD.title]],
    ["the pick they left, on a question of two", [WELCOME], [GUARD.title], []],
    ["the card's own proposals, its tick included", [], [PRIVACY.title], [PRIVACY.title]],
    ["no yes they had picked", [WELCOME, RUN_IT], [GUARD.title], []],
  ])("builds a plan saved by words with %s", async (_what, answers, filed, careful) => {
    const h = await pickedPlan(
      {
        ...PLAN,
        body: `${PLAN.body}${CHECK_QUESTION}`,
        parts: [
          {
            ...PRIVACY,
            when: { question: "where", values: ["settings"] },
            review: "It is public.",
          },
          { ...GUARD, when: { question: "where", values: ["welcome"] } },
          {
            id: "live-check",
            title: "Check the sign-in on the account",
            goal: "Run the sign-in once on the captain's account.",
            kind: "implement",
            needs: [],
            when: { question: "check", values: ["run"] },
          },
        ],
        allows: CHECK_ALLOWS,
      },
      answers,
    );
    await h.move("save-by-words");
    const started = h.app().startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    expect(started.filed.map((entry) => entry.task.title)).toEqual(filed);
    expect(
      started.filed
        .filter((entry) => h.tasks.policiesOf(entry.task)?.rigor.value === "reviewed")
        .map((entry) => entry.task.title),
    ).toEqual(careful);
  });

  // The approved plan: no reminder about a saved plan, since the captain chose none.
  it.each(["save", "save-by-words"] as const)(
    "tells no one when what the plan waits on closes after %s",
    async (save) => {
      const h = await pickedPlan();
      const wait = h.supervisor.intake.plan({
        title: "Choose the sign-in's name",
        intent: { ...h.tasks.get(h.taskId)?.intent, goal: "choose it" } as never,
      });
      h.tasks.graph.link(wait.id, h.taskId, "blocks", "firstmate");
      await h.move(save);
      const wakes: TypedWake[] = [];
      const holds = new HoldsBehind({
        tasks: h.tasks,
        savedPlans: () => h.app().cards.putOffs.savedTasks(),
        notify: (wake) => wakes.push(wake),
      });
      vi.setSystemTime(Date.now() + 60_000);
      h.tasks.close(wait.id, { status: "done", reason: "merged", actor: "host" });
      holds.settle([wait.id]);
      holds.settle();
      expect(wakes).toEqual([]);
    },
  );

  // docs/crew-orbits.md, "Continuing-work posture": a put-off until the captain's word is idle.
  // Its choice waits on the crewmate's lane, which no turn takes before a Start.
  it("reads idle until the captain's word, at once and after a restart", async () => {
    const h = await pickedPlan();
    const posture = () => h.app().postures.workPosture(h.tasks.get(h.taskId) as TaskRecord);
    const idle = { state: "idle", reason: "captain", putOff: "word" };
    await h.move("save");
    expect(posture()).toEqual(idle);
    await h.move("restart");
    expect(posture()).toEqual(idle);
  });

  it("hands the plan's own parts on when the captain approves the reopened card", async () => {
    const h = await pickedPlan();
    for (const move of ["save", "restart", "start"] as const) await h.move(move);
    h.app().cardActions.act(h.cardId, "build", "chrome", { answers: [WELCOME] });
    await tick();
    expect(h.tasks.get(h.taskId)?.status).toBe("done");
    const started = h.app().startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    expect(started.filed.map((entry) => entry.task.title)).toEqual([PRIVACY.title, GUARD.title]);
  });
});
