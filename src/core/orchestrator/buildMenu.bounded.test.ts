/**
 * Formal verification, bounded check (INF-21588's approved plan, the machine
 * rules of its settings menu; docs/task-graph.md, "Settings picked at
 * approval"):
 *
 *   1. Each build an approval files carries exactly the settings its press
 *      sent, and a build the words sent with it set apart carries its own.
 *   2. No build starts before its settings are on it, nor before its start time.
 *   3. None merges on its own unless the press said so or its project
 *      already did.
 *
 * Every combination of the menu's rows up to the bound (no computer, the
 * home, a paired one; no start time or one; no model or one; four priorities;
 * three mergings) runs through the real press, `start_plan` and gate sweep in
 * a project that asks first and in one that merges on its own, over a plan of
 * a build, an answer and a build that waits for an outside event. What each
 * build should carry is typed below. Two start times, more than one paired
 * computer and more parts are outside the bound.
 */
import type { BuildSettings } from "@shared/buildSettings";
import type { PlanChange } from "@shared/planParts";
import { describe, expect, it, vi } from "vitest";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { freshDatabase } from "../../../tests/helpers/database";
import { plannerWithPlanCard } from "../../../tests/helpers/planCards";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import type { CrewMachines } from "../placed/crewMachines";
import { formatServedLocalTime } from "../prompts/timeZone";
import { ScheduleStore } from "../storage/scheduleStore";
import type { TaskRecord } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { Scheduler } from "./scheduler";
import { lookOnClose, TASK_CLOSED_EVENT, TASK_EVENTS_ID, withTaskEvents } from "./taskEvents";

fakeCrewTimersEachTest();

const MINI = "device-mini";
const HEAVY = "xai/grok-5-heavy";
const PRESSED_AT = Date.parse("2026-12-29T20:00:00Z");
/** The next 3:00 AM after the press where it was made, eight hours behind UTC in December. */
const NEXT_3AM = Date.parse("2026-12-30T11:00:00Z");

const COMPUTERS = [undefined, "this-mac", MINI] as const;
const STARTS = [undefined, { time: "03:00", zone: "America/Los_Angeles" }] as const;
const MODELS = [undefined, HEAVY] as const;
const PRIORITIES = [undefined, "urgent", "high", "low"] as const;
const MERGINGS = [undefined, "own", "asks"] as const;

/** A task's priority number for each pick; Normal is what an approval files today. */
const NUMBER = { normal: 2, urgent: 0, high: 1, low: 3 } as const;

/** The paired computer joins once the plan's card is up, so its planner runs here. */
let paired = false;
const machines = {
  computers: () => (paired ? [MINI] : []),
  ready: () => true,
  nameOf: () => "Mac mini",
  signInWait: () => undefined,
  signInsOf: async () => undefined,
  served: async () => undefined,
  accountOf: () => undefined,
  cutOffOf: () => undefined,
} as unknown as CrewMachines;

const PARTS = (release: string) => [
  {
    id: "meter-page",
    title: "Show the reset date on the meter page",
    goal: "The meter page names the day its reading resets.",
    kind: "implement" as const,
    repo: "meter",
    needs: [],
  },
  {
    id: "first-read",
    title: "Find where the reading goes negative",
    goal: "Name the reading that first goes below zero and why.",
    kind: "research" as const,
    repo: "meter",
    needs: [],
  },
  {
    id: "library-bump",
    title: "Move to the fixed meter library",
    goal: "Read the meter through the library's fixed release.",
    kind: "implement" as const,
    repo: "meter",
    needs: [],
    waits_for: {
      integration: TASK_EVENTS_ID,
      event: TASK_CLOSED_EVENT,
      filter: { task: release },
      why: "the library's release",
    },
  },
];
type PartId = "meter-page" | "first-read" | "library-bump";

/** The plan's card up in its project, with Automation reading the library's release. */
async function planUp(merges: boolean, over: Partial<Record<PartId, object>> = {}) {
  paired = false;
  const h = await plannerWithPlanCard(
    undefined,
    (h) => {
      seedProject(h.db, {
        id: "meter",
        name: "meter",
        path: "/work/meter",
        origin: "https://github.com/acme/meter.git",
        delivery: "direct-pr",
        runsOn: null,
        autonomy: merges,
      });
      const release = seedTask(h.tasks, {
        id: "library-release",
        title: "Release the meter library",
        status: "running",
      });
      const scheduler = new Scheduler({
        store: new ScheduleStore(freshDatabase()),
        notify: vi.fn(),
        broadcastEvent: () => {},
        now: () => Date.now(),
        events: withTaskEvents(h.tasks),
        endHold: (taskId, ruleId, events) => h.supervisor.holdRules.ran(taskId, ruleId, events),
        removed: (rule) => h.supervisor.holdRules.ruleGone(rule),
      });
      h.supervisor.holdRules.bindRules(scheduler);
      lookOnClose(h.tasks, scheduler);
      return {
        parts: PARTS(release.key || release.id).map((part) => ({
          ...part,
          ...over[part.id as PartId],
        })),
        required_actions: [],
      };
    },
    { machines },
  );
  paired = true;
  return h;
}

/** What a record says of the five settings, and whether its merges need no click. */
const settingsOf = (h: Awaited<ReturnType<typeof planUp>>, record: TaskRecord | undefined) => ({
  computer: record?.shape?.runs_on_ask,
  model: record?.shape?.override_model_id,
  priority: record?.priority,
  merges: h.tasks.policiesOf(record)?.autonomy.value,
});

/** Presses the card's approval with the picks, files the plan and keeps what each start found on its build. */
async function approve(
  h: Awaited<ReturnType<typeof planUp>>,
  picks: BuildSettings | undefined,
  changes: PlanChange[] = [],
) {
  const started: { id: string; at: number; found: ReturnType<typeof settingsOf> }[] = [];
  vi.spyOn(h.supervisor.starts, "dispatchQueuedTask").mockImplementation((async (id: string) => {
    started.push({ id, at: Date.now(), found: settingsOf(h, h.tasks.get(id)) });
  }) as never);
  vi.setSystemTime(PRESSED_AT);
  h.supervisor.cardActions.act(h.plan.id, "build", "chrome", {
    answers: [],
    ...(picks ? { buildSettings: picks } : {}),
  });
  await tick();
  const filed = h.supervisor.startPlan(h.taskId, { changes });
  if ("refused" in filed) throw new Error(filed.refused);
  await tick();
  const ids = Object.fromEntries(filed.filed.map((entry) => [entry.id, entry.task.id])) as Record<
    PartId,
    string
  >;
  const startsOf = (part: PartId) => started.filter((start) => start.id === ids[part]);
  return { ids, startsOf };
}

describe("an approval's settings on every build it files", () => {
  for (const merges of [false, true])
    for (const merging of MERGINGS)
      it(`holds for every pick with merging ${merging ?? "as the project does"} in a project that ${merges ? "merges on its own" : "asks first"}`, async () => {
        for (const computer of COMPUTERS)
          for (const start of STARTS)
            for (const model of MODELS)
              for (const priority of PRIORITIES) {
                const picks = Object.fromEntries(
                  Object.entries({ computer, start, model, priority, merging }).filter(
                    ([, value]) => value !== undefined,
                  ),
                ) as BuildSettings;
                const where = JSON.stringify(picks);
                const h = await planUp(merges);
                const { ids, startsOf } = await approve(
                  h,
                  Object.keys(picks).length ? picks : undefined,
                );
                for (const part of ["meter-page", "first-read", "library-bump"] as const) {
                  const carries = {
                    computer,
                    model,
                    priority: NUMBER[priority ?? "normal"],
                    // An answer ships nothing, so it has no merging to set.
                    merges:
                      part === "first-read"
                        ? undefined
                        : merging === undefined
                          ? merges
                          : merging === "own",
                  };
                  expect(settingsOf(h, h.tasks.get(ids[part])), `${part} ${where}`).toEqual(
                    carries,
                  );
                  const event = part === "library-bump";
                  expect(startsOf(part), `${part} at the press ${where}`).toHaveLength(
                    event || start ? 0 : 1,
                  );
                }
                if (start) {
                  vi.setSystemTime(NEXT_3AM - 1);
                  await h.supervisor.watch.sweepGates(Date.now());
                  expect(
                    [startsOf("meter-page"), startsOf("first-read")],
                    `before the start time ${where}`,
                  ).toEqual([[], []]);
                  vi.setSystemTime(NEXT_3AM);
                  await h.supervisor.watch.sweepGates(Date.now());
                }
                for (const part of ["meter-page", "first-read"] as const) {
                  expect(startsOf(part).length, `${part} once due ${where}`).toBeGreaterThan(0);
                  for (const { found } of startsOf(part))
                    expect(found, `${part} as it started ${where}`).toEqual(
                      settingsOf(h, h.tasks.get(ids[part])),
                    );
                }
                expect(startsOf("library-bump"), `before its event ${where}`).toEqual([]);
                // The spy and the timers left on the fake clock each keep this case's whole app.
                vi.restoreAllMocks();
                vi.clearAllTimers();
                await freeSpentMemory();
              }
      }, 60_000);

  it("leaves a build the words set apart its own settings, and every other build the press's", async () => {
    const h = await planUp(false);
    const { ids, startsOf } = await approve(
      h,
      {
        computer: MINI,
        start: { time: "03:00", zone: "America/Los_Angeles" },
        model: HEAVY,
        priority: "urgent",
        merging: "own",
      },
      [
        {
          id: "meter-page",
          runs_on: "this-mac",
          start_at: null,
          override_model_id: null,
          priority: 3,
          autonomy: false,
        },
      ],
    );
    expect(settingsOf(h, h.tasks.get(ids["meter-page"]))).toEqual({
      computer: "this-mac",
      model: undefined,
      priority: NUMBER.low,
      merges: false,
    });
    expect(startsOf("meter-page")).toHaveLength(1);
    expect(settingsOf(h, h.tasks.get(ids["library-bump"]))).toEqual({
      computer: MINI,
      model: HEAVY,
      priority: NUMBER.urgent,
      merges: true,
    });
    expect(startsOf("first-read")).toEqual([]);
  });

  // The plan's rule 2 as Activity tells it: a build with a start time does not "start now".
  it("says in Activity when each build starts, whatever else it waits for", async () => {
    const h = await planUp(false, { "first-read": { needs: [{ on: "meter-page" }] } });
    await approve(h, { start: { time: "03:00", zone: "America/Los_Angeles" } });
    const time = formatServedLocalTime(NEXT_3AM);
    const key = (title: string) => h.tasks.list().find((task) => task.title === title)?.key;
    const [page, read, bump] = PARTS("").map(({ title }) => title);
    const said = h.events.flatMap((event) =>
      event.type === "firstmate_note" && event.text.startsWith("Planned ") ? [event.text] : [],
    );
    expect(said.sort()).toEqual(
      [
        `Planned "${page}" (${key(page as string)}) - waits for ${time}.`,
        `Planned "${read}" (${key(read as string)}) - starts when ${key(page as string)} finishes and waits for ${time}.`,
        `Planned "${bump}" (${key(bump as string)}) - waits for the library's release and ${time}.`,
      ].sort(),
    );
  });

  it.each(["its event comes", "the first mate lifts its wait"] as const)(
    "starts a build that also waits for its event at the later of the two, when %s",
    async (ends) => {
      const start = { time: "03:00", zone: "America/Los_Angeles" };
      const starts = async (endsAt: number) => {
        const h = await planUp(false);
        const { ids, startsOf } = await approve(h, { start });
        vi.setSystemTime(endsAt);
        if (ends === "its event comes")
          h.tasks.close("library-release", { status: "done", reason: "merged", actor: "host" });
        else expect(h.tasks.turns.hold(ids["library-bump"], null)).toMatchObject({ ok: true });
        await tick();
        await h.supervisor.watch.sweepGates(Date.now());
        const early = startsOf("library-bump").length > 0;
        vi.setSystemTime(Math.max(endsAt, NEXT_3AM));
        await h.supervisor.watch.sweepGates(Date.now());
        return { early, later: startsOf("library-bump").length > 0 };
      };
      expect(await starts(NEXT_3AM - 3_600_000)).toEqual({ early: false, later: true });
      expect(await starts(NEXT_3AM + 3_600_000)).toEqual({ early: true, later: true });
    },
  );
});
