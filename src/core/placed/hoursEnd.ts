import type { DecisionAnswer, DecisionQuestion, DecisionState } from "@shared/decisions";
import { PLACE_SAID } from "@shared/deviceNames";
import { englishOf, type Said, said } from "@shared/i18n/said";
import { directionQuote, type HoursWatch } from "@shared/placement";
import type { Deliverable } from "@shared/routingPolicy";
import type { WorkHours } from "@shared/workHours";
import { formatServedLocalTime, timeZoneFact } from "../prompts/timeZone";
import type { TaskRecord } from "../storage/taskRecords";
import {
  type ComputerChoiceModels,
  clockFact,
  DELIVERS,
  directionOption,
  directionsThatFit,
  letters,
  quarterHourOf,
  shortNames,
} from "./computerChoice";
import { hoursOpen } from "./workHours";

/**
 * Work already on a computer when the standing directions stop allowing it
 * there (INF-14670's piece 3; docs/helper.md, "When the hours in a direction
 * end"). A started Automatic task whose computer question depended on the
 * time or on someone using a computer is asked about again once per local
 * quarter hour, every such task on one computer in one call. When its
 * answer keeps it off the computer it runs on, at a safe pause it moves to
 * a computer the directions allow, or pauses there until one may; a
 * direction may say it finishes there, moves or pauses instead.
 *
 * A computer's own work hours (docs/devices.md, "Work hours") are read
 * before any model and whichever model answers: an Automatic task on a
 * computer outside its hours is kept off it with no question, and may move
 * only to a computer inside its own.
 */

/** One task running on the computer asked about. */
export type HoursEndTask = {
  taskId: string;
  title: string;
  goal: string;
  delivers: Deliverable;
  project: string;
  /** The standing directions that apply to its project's work, each whole. */
  directions: readonly string[];
};

/** One of the person's computers, as the question names it. */
export type HoursEndComputer = {
  /** Null is the first mate's own computer. */
  computerId: string | null;
  name: string;
  here: boolean;
  /** Whether someone is using it now, where it can tell. */
  using?: boolean;
};

export type HoursEndInput = {
  /** The computer the tasks run on. */
  on: string | null;
  tasks: readonly HoursEndTask[];
  /** Every computer of the person's that runs work, the one they run on included. */
  computers: readonly HoursEndComputer[];
  directions: readonly string[];
  now: { at: number; zone: string };
};

/** What a direction says work already running there does once it is kept off. */
export type HoursEndThen = "move" | "pause" | "finish";

/** One task's answer. */
export type HoursEndVerdict = {
  /** The directions keep it off the computer it runs on now. */
  leave: boolean;
  after: HoursEndThen;
  /** The other computers the directions allow it on now, the ones they send it to first. */
  allowed: (string | null)[];
  direction?: string;
  /** Kept off by its computer's work hours, not a direction's. */
  workHours?: true;
};

export const HOURS_END_VERSION = "he2";
const GOAL_CHARS = 600;
const UNSURE = "unsure";
const STAY = {
  own: "own",
  use: "use",
  none: "none",
  notNow: "notnow",
  avoid: "avoid",
} as const;
const THEN = { move: "move", pause: "pause", finish: "finish", none: "none" } as const;

/** The letter each task is asked under: `a`, `b` and on. */
function taskLetter(index: number): string {
  return letters(index);
}

// i18n-exempt: served only to the decision model, never shown to a person
const NO_DIRECTIONS = "None.";
// i18n-exempt: served only to the decision model, never shown to a person
const OPENING =
  "An app runs a person's AI tasks on their computers. These tasks are already running on one computer, listed under runs_on, each as task_<letter>.";
// i18n-exempt: served only to the decision model, never shown to a person
const READ_HOURS =
  "Read only the directions the task's directions line names: the others apply to other projects' work. Among them, find the ones that say which computer runs work, or when, and the sentences in them that cover this task: read its title, what it delivers and its project. Read local_time and local_clock, the weekday and the 24-hour time, and each computer's line, which says whether someone is using it now. Work out whether local_clock falls inside the hours and days each direction gives: a range such as 9 PM to 7 AM runs past midnight, so 23:30 and 03:00 fall inside it and 14:00 does not.";

/** The facts and questions of one computer's call. */
export function hoursEndAsk(input: HoursEndInput): {
  state: DecisionState;
  questions: Record<string, DecisionQuestion>;
  directions: string[];
} {
  const { kept, leftOut } = directionsThatFit(input.directions);
  const here = input.computers.find((computer) => computer.computerId === input.on);
  // i18n-exempt: served only to the decision model, never shown to a person
  const onName = here?.name ?? "this computer";
  const others = input.computers.filter((computer) => computer.computerId !== input.on);
  const names = shortNames(others);
  const facts: DecisionState["facts"] = {
    standing_directions: kept.length
      ? kept.map((text, index) => `- ${directionOption(index)}: ${text}`).join("\n")
      : NO_DIRECTIONS,
    ...(leftOut ? { directions_left_out: leftOut } : {}),
    local_time: formatServedLocalTime(input.now.at, input.now.zone),
    local_clock: clockFact(input.now.at, input.now.zone),
    time_zone: timeZoneFact(input.now.at, input.now.zone),
    runs_on: computerLine(here ?? { computerId: input.on, name: onName, here: false }),
    ...Object.fromEntries(
      others.map((computer, index) => [`computer_${index + 1}`, computerLine(computer)]),
    ),
    ...Object.fromEntries(
      input.tasks.map((task, index) => [
        `task_${taskLetter(index)}`,
        [
          `title: ${task.title}`,
          `goal: ${[...task.goal].slice(0, GOAL_CHARS).join("")}`,
          `delivers: ${DELIVERS[task.delivers]}`,
          `project: ${task.project}`,
          `directions: ${appliesTo(task, kept)}`,
        ].join("\n"),
      ]),
    ),
  };
  const questions: Record<string, DecisionQuestion> = {};
  input.tasks.forEach((_, index) => {
    const t = taskLetter(index);
    // i18n-exempt: served only to the decision model, never shown to a person
    questions[`stay_${t}`] = {
      type: "choice",
      version: HOURS_END_VERSION,
      instructions: [
        OPENING,
        `Answer what the standing directions say about task_${t} running on ${onName} now.`,
        READ_HOURS,
        `When a direction keeps such work off ${onName} at some hours or days, or while someone uses it, answer notnow when local_time or the line falls there; outside those times answer as the rest of the direction says.`,
        `Answer own only when task_${t}'s own title or goal needs ${onName} itself: it says to run on ${onName}, or works with files, settings, logs or programs on it.`,
        `Answer avoid only when the directions keep this task off ${onName} at every time.`,
        "Directions about anything other than which computer runs work, or when, do not decide this.",
      ].join("\n"),
      criteria: {
        [STAY.own]: `task_${t}'s own words need ${onName} itself, so it stays there whatever the directions say.`,
        [STAY.use]: `Standing directions send this kind of work to ${onName} now.`,
        [STAY.none]: `Standing directions allow it on ${onName} now, or say nothing of it.`,
        [STAY.notNow]: `Standing directions keep this task off ${onName} now, but allow it at other hours or days, or while nobody is using it.`,
        [STAY.avoid]: `Standing directions keep this task off ${onName} at every time.`,
        [UNSURE]: "The facts given do not make the answer clear.",
      },
      abstain: UNSURE,
    };
    others.forEach((computer, at) => {
      // i18n-exempt: served only to the decision model, never shown to a person
      questions[`dir_${t}_${names[at] as string}`] = {
        type: "choice",
        version: HOURS_END_VERSION,
        instructions: [
          OPENING,
          `Answer what the standing directions say about task_${t} running on ${computer.name} now, if it moved there.`,
          READ_HOURS,
          `When a direction keeps such work off ${computer.name} at some hours or days, or while someone uses it, answer notnow when local_time or the line falls there.`,
          `Answer avoid only when the directions keep this task off ${computer.name} at every time.`,
          "Directions about anything other than which computer runs work, or when, do not decide this.",
        ].join("\n"),
        criteria: {
          use: `Standing directions send this kind of work to ${computer.name} now.`,
          avoid: `Standing directions keep this task off ${computer.name} at every time.`,
          notnow: `Standing directions keep this task off ${computer.name} now, but allow it at other hours or days, or while nobody is using it.`,
          none: `Standing directions allow it on ${computer.name} now, or say nothing of it.`,
          [UNSURE]: "The facts given do not make the answer clear.",
        },
        abstain: UNSURE,
      };
    });
    // i18n-exempt: served only to the decision model, never shown to a person
    questions[`then_${t}`] = {
      type: "choice",
      version: HOURS_END_VERSION,
      instructions: [
        OPENING,
        `When the standing directions stop allowing the computer a task already runs on, the app moves it to a computer they allow at its turn's end, or pauses it there until one may.`,
        `Answer what the standing directions say work like task_${t}, already running on ${onName}, should do then.`,
      ].join("\n"),
      criteria: {
        [THEN.move]:
          "A direction says such work moves to another computer once this one is no longer allowed.",
        [THEN.pause]:
          "A direction says such work pauses or stops until it is allowed again, and never moves.",
        [THEN.finish]:
          "A direction says work already running there may finish there, or only new work is kept off.",
        [THEN.none]: "No direction says what work already running there should do.",
        [UNSURE]: "The facts given do not make the answer clear.",
      },
      abstain: UNSURE,
    };
    // i18n-exempt: served only to the decision model, never shown to a person
    questions[`because_${t}`] = {
      type: "choice",
      version: HOURS_END_VERSION,
      instructions: [
        OPENING,
        `Name the one standing direction that most decides which computer task_${t} may run on now, or when, among those task_${t}'s directions line names. Each direction in standing_directions starts with its name.`,
        "Answer none when no direction says which computer runs this kind of work, or when.",
      ].join("\n"),
      criteria: {
        ...Object.fromEntries(
          kept.map((_, at) => [
            directionOption(at),
            `The direction named ${directionOption(at)} decides it.`,
          ]),
        ),
        none: "No direction says which computer runs this kind of work, or when.",
        [UNSURE]: "The facts given do not make the answer clear.",
      },
      abstain: UNSURE,
    };
  });
  return { state: { facts }, questions, directions: kept };
}

/** The names of the directions sent that apply to a task's project, or none. */
function appliesTo(task: HoursEndTask, sent: readonly string[]): string {
  const names = sent.flatMap((text, at) =>
    task.directions.includes(text) ? [directionOption(at)] : [],
  );
  // i18n-exempt: served only to the decision model, never shown to a person
  return names.length ? names.join(", ") : "none";
}

function computerLine(computer: HoursEndComputer): string {
  // i18n-exempt: served only to the decision model, never shown to a person
  const here = "the computer Infinitary's window runs on";
  // i18n-exempt: served only to the decision model, never shown to a person
  const away = "another computer of the person's";
  // i18n-exempt: served only to the decision model, never shown to a person
  const unknown = "whether someone is using it now is unknown";
  // i18n-exempt: served only to the decision model, never shown to a person
  const used = "someone is using it now";
  // i18n-exempt: served only to the decision model, never shown to a person
  const idle = "nobody is using it now";
  const presence = computer.using === undefined ? unknown : computer.using ? used : idle;
  return `${computer.name} (${computer.here ? here : away}); ${presence}`;
}

/**
 * Each task's verdict from one call's answers, by task id. A task whose
 * answer for the computer it runs on is unsure, missing or failed gets
 * none, so nothing moves or pauses on a guess. `then` none or unsure is
 * the default: move, else pause.
 */
export function readHoursEnd(
  input: HoursEndInput,
  answers: Record<string, DecisionAnswer | undefined>,
  sent: readonly string[],
): Map<string, HoursEndVerdict> {
  const value = (key: string) => {
    const answer = answers[key];
    return answer?.outcome === "answered" ? answer.value : undefined;
  };
  const others = input.computers.filter((computer) => computer.computerId !== input.on);
  const names = shortNames(others);
  const out = new Map<string, HoursEndVerdict>();
  input.tasks.forEach((task, index) => {
    const t = taskLetter(index);
    const stay = value(`stay_${t}`);
    if (
      stay !== STAY.own &&
      stay !== STAY.use &&
      stay !== STAY.none &&
      stay !== STAY.notNow &&
      stay !== STAY.avoid
    )
      return;
    const says = others.map((computer, at) => ({
      computerId: computer.computerId,
      says: value(`dir_${t}_${names[at] as string}`),
    }));
    const then = value(`then_${t}`);
    const because = value(`because_${t}`);
    const direction = sent.find((_, at) => directionOption(at) === because);
    out.set(task.taskId, {
      leave: stay === STAY.notNow || stay === STAY.avoid,
      after: then === THEN.pause ? "pause" : then === THEN.finish ? "finish" : "move",
      allowed: [
        ...says.filter((row) => row.says === STAY.use),
        ...says.filter((row) => row.says === STAY.none),
      ].map((row) => row.computerId),
      ...(direction ? { direction } : {}),
    });
  });
  return out;
}

/** What one look does for one task. */
export type HoursEndStep = "none" | "move" | "pause" | "resume";

/** The facts one look at one task reads. */
export type HoursEndFacts = {
  /** Its place follows Automatic: no computer named by the captain for it, its parent or its project, and no move the captain asked. */
  automatic: boolean;
  /** The captain kept it in its computer's line there (`WorkShape.line_kept`). */
  kept: boolean;
  /** Infinitary may move it to another computer now (no `moveBlocker`); this rules out only the move, never the pause. */
  movable: boolean;
  /** This quarter hour's answer about the computer it runs on now, if any. */
  verdict: Pick<HoursEndVerdict, "leave" | "after"> | undefined;
  paused: boolean;
  /** Its crewmate's turn is over and nothing it started still runs (`pauseBlockers`). */
  safePause: boolean;
  /** A computer the answer allows can take it now. */
  destination: boolean;
  /** It was moved for the hours in this quarter hour already. */
  movedThisQuarter: boolean;
};

/**
 * One look at one task. A task named or kept never moves or pauses, and
 * one paused comes back; one whose answer lets it stay, or says it
 * finishes there, comes back from a pause. Otherwise only at a safe pause:
 * it moves when the answer allows another computer that can take it and it
 * has not moved this quarter hour, unless a direction says to pause; else
 * it pauses. A move then waits for the move path's own safe pause too.
 */
export function hoursEndStep(facts: HoursEndFacts): HoursEndStep {
  const back: HoursEndStep = facts.paused ? "resume" : "none";
  if (!facts.automatic || facts.kept) return back;
  if (!facts.verdict) return "none";
  if (!facts.verdict.leave || facts.verdict.after === "finish") return back;
  if (!facts.safePause) return "none";
  if (
    facts.verdict.after === "move" &&
    facts.movable &&
    facts.destination &&
    !facts.movedThisQuarter
  )
    return "move";
  return facts.paused ? "none" : "pause";
}

/** What the sweep reaches outside this module. */
export type HoursEndHost = {
  now(): number;
  zone(): string;
  models: ComputerChoiceModels;
  /** Whether Automatic reads the hours in a direction now (`readsHours`). */
  readsHours(): boolean;
  /** The hours a computer takes work the app places, null for this one; undefined is any time. */
  hoursOf(computerId: string | null): WorkHours | undefined;
  /** Every active task. */
  active(): readonly TaskRecord[];
  /** The standing directions that apply to a project's work, each whole. */
  directions(repoId: string | null): readonly string[];
  /** A task's project name, what it delivers and its goal, as the question reads them. */
  describe(record: TaskRecord): Omit<HoursEndTask, "taskId" | "title" | "directions">;
  /** Every computer that runs work and the first mate's own. */
  computers(): readonly HoursEndComputer[];
  /** Whether that computer is in reach and caught up for the task. */
  inReach(computerId: string | null, taskId: string): boolean;
  /** Its place follows Automatic: no computer named by the captain for it, its parent or its project, and no move the captain asked. */
  automatic(record: TaskRecord): boolean;
  /** Infinitary may move it now (no `moveBlocker`). */
  movable(record: TaskRecord): boolean;
  /** The captain kept it in the line of the computer it runs on. */
  kept(record: TaskRecord): boolean;
  safePause(taskId: string): boolean;
  /** Whether `computerId` can take the task now: its rehearsal there (`ComputerMoveEligibility.landingRefusal`). */
  takes(record: TaskRecord, computerId: string | null): Promise<boolean>;
  /** Asks the move through the move path, which moves it at its own safe pause. */
  move(
    record: TaskRecord,
    to: string | null,
    why: { direction?: string; workHours?: true },
  ): Promise<unknown>;
  setWatch(taskId: string, watch: HoursWatch | null, line?: { text: string; said: Said }): void;
  /** Lets what waited behind a pause go. */
  deliver(taskId: string): void;
  nameOf(computerId: string): string;
};

/** An answer holds for its quarter hour, and only about the computer it was asked about. */
type Kept = { quarter: number; on: string | null; verdict: HoursEndVerdict };

/**
 * The sweep (docs/helper.md, "When the hours in a direction end"), on the
 * shared tick. Each computer is asked about at most once per local quarter
 * hour, the first time it has watched tasks after Infinitary starts, so a
 * night it was closed across is caught up at once. Single-flight: a slow
 * answer holds no other sweep's work and starts no second call.
 */
export class HoursEnd {
  private readonly asked = new Map<string, number>();
  private readonly verdicts = new Map<string, Kept>();
  private running: Promise<void> | undefined;

  constructor(private readonly host: HoursEndHost) {}

  sweep(): Promise<void> {
    if (this.running) return this.running;
    const run = this.pass().finally(() => {
      if (this.running === run) this.running = undefined;
    });
    this.running = run;
    return run;
  }

  /** What one look reads of one task now. */
  private async look(
    record: TaskRecord,
    quarter: number,
  ): Promise<{ step: HoursEndStep; to?: string | null; verdict?: HoursEndVerdict }> {
    const watch = record.shape?.hours_watch;
    const kept = this.verdicts.get(record.id);
    const verdict =
      this.byHours(record) ??
      (kept?.quarter === quarter && kept.on === (record.deviceId ?? null)
        ? kept.verdict
        : undefined);
    const automatic = this.host.automatic(record);
    const held = this.host.kept(record);
    const movable = this.host.movable(record);
    const base = {
      automatic,
      kept: held,
      movable,
      verdict,
      paused: watch?.paused !== undefined,
      movedThisQuarter: watch?.moved === quarter,
    };
    const safePause = this.host.safePause(record.id);
    // A destination is read only when it could decide a move.
    let to: string | null | undefined;
    if (
      automatic &&
      !held &&
      movable &&
      verdict?.leave &&
      verdict.after === "move" &&
      safePause &&
      !base.movedThisQuarter
    )
      for (const computerId of verdict.allowed) {
        // A direction may allow a computer whose own hours are closed; the next look would move it on again.
        if (!hoursOpen(this.host.hoursOf(computerId), this.host.now())) continue;
        if (!this.host.inReach(computerId, record.id)) continue;
        if (await this.host.takes(record, computerId)) {
          to = computerId;
          break;
        }
      }
    const step = hoursEndStep({ ...base, safePause, destination: to !== undefined });
    return { step, ...(to !== undefined ? { to } : {}), ...(verdict ? { verdict } : {}) };
  }

  /**
   * The verdict of a computer's own work hours for a task on it: kept off,
   * allowed only onto computers inside their hours, this one first; none
   * while its computer's hours are open or it has none, or the captain's
   * Start now placed it.
   */
  private byHours(record: TaskRecord): HoursEndVerdict | undefined {
    if (record.shape?.hours_watch?.startNow) return undefined;
    const on = record.deviceId ?? null;
    const now = this.host.now();
    if (hoursOpen(this.host.hoursOf(on), now)) return undefined;
    return {
      leave: true,
      after: "move",
      allowed: this.host
        .computers()
        .filter(
          (computer) =>
            computer.computerId !== on && hoursOpen(this.host.hoursOf(computer.computerId), now),
        )
        .map((computer) => computer.computerId),
      workHours: true,
    };
  }

  private async pass(): Promise<void> {
    const working = this.host
      .active()
      .filter((record) => record.kind === "work" && record.sessionFile);
    // A task on a computer outside its own hours is looked at whatever
    // model answers, and whether or not its start read the clock.
    const watched = working.filter(
      (record) =>
        record.shape?.hours_watch?.watched ||
        record.shape?.hours_watch?.paused ||
        (!record.shape?.computer_move &&
          this.host.automatic(record) &&
          !this.host.kept(record) &&
          this.byHours(record) !== undefined),
    );
    const quarter = quarterHourOf(this.host.now());
    if (!this.host.readsHours()) {
      // With the use off nothing is asked, so no direction's pause can end
      // on an answer: only the hours decide.
      for (const record of watched) {
        const current = this.host.active().find((each) => each.id === record.id);
        if (!current || current.shape?.computer_move) continue;
        if (this.byHours(current) !== undefined) {
          await this.act(current, quarter);
          continue;
        }
        // A pause for a computer's hours says it ends; one a direction's
        // answer made ends without a word, as no answer can confirm it.
        const paused = current.shape?.hours_watch?.paused;
        if (paused) this.resume(current, paused.workHours === true);
      }
      return;
    }
    const byComputer = new Map<string | null, TaskRecord[]>();
    for (const record of watched) {
      // Its own hours decide without a question.
      if (this.byHours(record)) continue;
      // A pause its computer's hours made ends when they open, with no model's answer.
      if (record.shape?.hours_watch?.paused?.workHours) {
        this.resume(record, true);
        continue;
      }
      if (record.shape?.computer_move || !this.host.automatic(record) || this.host.kept(record))
        continue;
      const on = record.deviceId ?? null;
      byComputer.set(on, [...(byComputer.get(on) ?? []), record]);
    }
    for (const [on, records] of byComputer) {
      const key = on ?? "";
      if (
        this.asked.get(key) === quarter ||
        !records.some((each) => this.host.inReach(on, each.id))
      )
        continue;
      this.asked.set(key, quarter);
      await this.ask(on, records, quarter);
    }
    for (const record of watched) {
      const current = this.host.active().find((each) => each.id === record.id);
      // A task leaving is the move path's until it lands or ends; its watch waits.
      if (!current || current.shape?.computer_move) continue;
      await this.act(current, quarter);
    }
  }

  /** One look at one task, and the step it takes. */
  private async act(current: TaskRecord, quarter: number): Promise<void> {
    const { step, to, verdict } = await this.look(current, quarter);
    if (step === "resume") this.resume(current, true);
    else if (step === "pause") this.pause(current, verdict);
    else if (step === "move" && to !== undefined) await this.moveFor(current, to, quarter);
  }

  private async ask(on: string | null, records: TaskRecord[], quarter: number): Promise<void> {
    const applying = new Map(
      records.map((record) => [record.id, this.host.directions(record.repoId)]),
    );
    const directions = [...new Set([...applying.values()].flat())];
    // With no direction left nothing can keep work off a computer, so a
    // paused task comes back without a call.
    if (directions.length === 0) {
      for (const record of records)
        this.verdicts.set(record.id, {
          quarter,
          on,
          verdict: { leave: false, after: "move", allowed: [] },
        });
      return;
    }
    const input: HoursEndInput = {
      on,
      tasks: records.map((record) => ({
        taskId: record.id,
        title: record.title,
        ...this.host.describe(record),
        directions: applying.get(record.id) ?? [],
      })),
      computers: this.host.computers(),
      directions,
      now: { at: this.host.now(), zone: this.host.zone() },
    };
    const ask = hoursEndAsk(input);
    const answers = await this.host.models.decide(
      {
        purpose: "computer-hours-end",
        use: "computer",
        ...(records.length === 1 && records[0] ? { taskId: records[0].id } : {}),
        together: true,
        working:
          // i18n-exempt: served only to the decision model, never shown to a person
          "name each standing direction that says which computer runs work or when, say whether local_clock falls inside the hours and days it gives and whether each computer it names is in use, and what that means for each task now.",
      },
      ask.state,
      ask.questions,
      new AbortController().signal,
    );
    for (const [taskId, verdict] of readHoursEnd(input, answers, ask.directions))
      this.verdicts.set(taskId, { quarter, on, verdict });
  }

  /**
   * Its quarter hour is written before the move is asked, so a refused or
   * lost ask still counts and it moves at most once a quarter hour; a
   * refused one pauses on the next look instead.
   */
  private async moveFor(record: TaskRecord, to: string | null, quarter: number): Promise<void> {
    this.host.setWatch(record.id, { ...record.shape?.hours_watch, moved: quarter });
    if (this.byHours(record)) {
      await this.host.move(record, to, { workHours: true });
      return;
    }
    const direction = this.verdicts.get(record.id)?.verdict.direction;
    await this.host.move(record, to, direction ? { direction: directionQuote(direction) } : {});
  }

  private pause(record: TaskRecord, verdict: HoursEndVerdict | undefined): void {
    const on = record.deviceId ?? null;
    const computer = this.computerSaid(on);
    const quoted = verdict?.direction ? directionQuote(verdict.direction) : undefined;
    const fact = verdict?.workHours
      ? said("placeWorkHoursPaused", { computer })
      : quoted
        ? said("placeHoursPaused", { computer, direction: quoted })
        : said("placeHoursPausedPlain", { computer });
    this.host.setWatch(
      record.id,
      {
        ...record.shape?.hours_watch,
        paused: {
          on,
          ...(quoted ? { direction: quoted } : {}),
          ...(verdict?.workHours ? { workHours: true as const } : {}),
          at: this.host.now(),
        },
      },
      { text: englishOf(fact), said: fact },
    );
  }

  /** This computer fills a saved fact's blank as its catalog part, so every language words it. */
  private computerSaid(on: string | null): ComputerSaid {
    return on === null ? PLACE_SAID.this : this.host.nameOf(on);
  }

  private resume(record: TaskRecord, say: boolean): void {
    const { paused: was, ...watch } = record.shape?.hours_watch ?? {};
    const computer = this.computerSaid(record.deviceId ?? null);
    const fact = was?.workHours
      ? said("placeWorkHoursResumed", { computer })
      : said("placeHoursResumed", { computer });
    this.host.setWatch(record.id, watch, say ? { text: englishOf(fact), said: fact } : undefined);
    this.host.deliver(record.id);
  }
}

/** A computer as a saved fact's blank takes it: its name, or this computer's catalog part. */
export type ComputerSaid = string | typeof PLACE_SAID.this;

/**
 * A move the app asked for the hours in a direction, as Activity and the
 * feed say it, quoting the direction that decided where the answer named
 * one (docs/helper.md, "When the hours in a direction end").
 */
export function hoursMoveLine(
  hours: { direction?: string; workHours?: true },
  from: ComputerSaid,
  to: ComputerSaid,
  when: "asked" | "moved",
): { text: string; said: Said } {
  const direction = hours.direction ? directionQuote(hours.direction) : undefined;
  const fact = hours.workHours
    ? when === "asked"
      ? said("placeWorkHoursMoveAsked", { from, to })
      : said("placeWorkHoursMoved", { from, to })
    : when === "asked"
      ? direction
        ? said("placeHoursMoveAsked", { from, to, direction })
        : said("placeHoursMoveAskedPlain", { from, to })
      : direction
        ? said("placeHoursMoved", { from, to, direction })
        : said("placeHoursMovedPlain", { from, to });
  return { text: englishOf(fact), said: fact };
}
