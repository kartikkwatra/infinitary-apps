import type { ReviewVerdict } from "@shared/actionGate";
import type { ApprovalMode } from "@shared/approvalMode";
import { onlyAnswers as sortedAsAnswer } from "@shared/routingPolicy";
import type { IntegrationActionSpec } from "../integrations/binding";
import type { IntegrationCallAudit } from "../integrations/serviceTypes";
import type { StandingDirections } from "../knowledge/directions";
import { reviewWhy } from "../policy/actionOrder";
import { alreadyAllowed, keptYeses } from "../tasks/alreadyAllowed";
import type { TaskService } from "../tasks/taskService";

/**
 * The one check that decides whether an outside write goes without the
 * captain's click (primitives/cards-and-consent.md, "What a yes covers"),
 * whichever tool sends it. It reads the place facts a kind declares and the
 * yeses kept in today's stores, each through its one writer, and names no
 * kind. What a yes covers is decided here alone; the integrations service
 * and the forge gateway only gather the facts, call `cover` and act on its
 * answer.
 *
 * It answers in this order:
 * 1. an unsafe data reader's write waits for the click; only a read the
 *    captain Always allowed runs for one;
 * 2. a shipping task's write to its own project goes;
 * 3. the crew's mode on the task's computer (docs/action-gate.md, "The
 *    order", step 4) decides a crewmate's change or send before any yes:
 *    under Ask first it asks once, for Only this time alone; under
 *    Automatic review the action gate's reviewer reads it first, its block
 *    asks and its `hard-deny` refuses; Full access and every read go on;
 * 4. a typed yes goes: the action's Settings rule, its group's standing
 *    rule for a tool added since the group press, a place that asks the
 *    captain itself, Always allow here, then Allow for this task. A change
 *    or send of a task that only answers (`onlyAnswers`) goes on that last
 *    one alone, whose click was on this task's own card;
 * 5. a yes of the captain's in words, which the crewmate names, goes where
 *    the write would be kept softly: on the task's own project or through
 *    the github.com sign-in; a yes from the action gate passes none, and
 *    neither does any yes in words for a task that only answers;
 * 6. otherwise it asks, and a task's integration call may still be placed
 *    inside a job by the opt-in decision model (`screenCall`), except a
 *    task's that only answers.
 *
 * An API write it would keep becomes a request to the write action of the
 * connection its sign-in serves (`ApiWrite.connection`), which this check
 * then answers as an action call, so one write gets the same typed yeses
 * and the same approval card from either tool. A named yes in words is read
 * first, since the crewmate named it, and passes only where step 5 says.
 *
 * The reviewer is asked only when the order reaches it, and at most once:
 * `coverReviewed` asks it then, and `cover` alone, which cannot wait for
 * it, answers as if it gave no answer, so the write asks.
 */

/**
 * What let a write go, by the audit stream's approval names
 * (`IntegrationCallAudit.approval`), and the two an API write goes on:
 * its task's own project, and a yes in words the crewmate named.
 */
export type ActionSource = Extract<
  IntegrationCallAudit["approval"],
  "always" | "group" | "place-asks" | "place" | "task" | "reader"
>;
export type ApiSource = "own-project" | "words";
export type CoverSource = ActionSource | ApiSource;

/**
 * Who asks. A task carries the facts the host holds of it; those an action
 * call does not read may be left out.
 */
export type OutsideCaller =
  | { kind: "firstmate" }
  | { kind: "panel" }
  | {
      kind: "task";
      taskId: string;
      /** An unsafe data reader (docs/agents-reach.md, "An unsafe data reader"). */
      reader: boolean;
      /**
       * The crew's mode on the computer the task runs on, as the action
       * gate reads it (`crewApprovals`); the first mate and a panel work
       * under none.
       */
      mode: ApprovalMode;
      /** The task's record sorts it as one that only answers (`shapeFacts`). */
      answers?: boolean;
      /** The task does an outside action (docs/task-graph.md, "A side-effect task"). */
      sideEffect?: boolean;
      /** The task has a project of its own. */
      project?: boolean;
    };

/**
 * One action of a connection, its input already checked: what an
 * integration call asks. Each yes is read only when the order reaches it.
 */
export type ActionWrite = {
  kind: "action";
  effect: IntegrationActionSpec["effect"];
  /** The place receives what the call asks and may pass it on, so a reader's read never runs there. */
  passesOn: boolean;
  yeses: {
    /** The action's Settings rule is Always allow, under its current signature. */
    rule: () => boolean;
    /**
     * Its group's standing rule covers it (`IntegrationYeses.groupAllows`):
     * a tool the place added after the group press, never one marked destructive.
     */
    group: () => boolean;
    /** The place asks the captain itself and the captain left it so (`placeAsks`). */
    placeAsks: () => boolean;
    /** Always allow here covers this place (`IntegrationYeses.placeAllows`). */
    place: () => boolean;
    /** The task's Allow for this task covers this place (`IntegrationYeses.taskAllows`). */
    task: (taskId: string) => boolean;
  };
};

/**
 * A yes the crewmate named, as it still stands on the task: its card, the
 * captain's words, and whether the action gate recorded it (`gate`), which
 * lets only the one call it stopped run, once (docs/action-gate.md, "The
 * captain's yes").
 */
export type StandingYes = { card: string; words: string; gate?: true };

/** A write sent to a forge's API by the sign-in that carries it: what `github_write` asks. */
export type ApiWrite = {
  kind: "api";
  /**
   * Whose sign-in sends it: the task project's own, the captain's
   * github.com sign-in (`via: "account"`), or an integration connection's,
   * named as the person names that integration.
   */
  signIn: { via: "project" } | { via: "account" } | { via: "connection"; name: string };
  /** The route stays inside the task's own project. */
  own: boolean;
  /**
   * A run start or rerun on the task's own project, read only for a task
   * that only answers or does an outside action, since reading it parses
   * the route's path.
   */
  runStart: () => boolean;
  /** The card, direction or `standing` the crewmate named as its yes. */
  allowance?: string;
  /** Reads whether the named yes still stands on the task, with the captain's words. */
  standing: (taskId: string, allowance: string) => StandingYes | undefined;
  /**
   * Reads the name of the connection whose write action a kept write
   * becomes a request to: the integration serving the sign-in that would
   * send it. Read only once the write is kept, since it reads the
   * integration stores. Absent, or answering undefined, where none can take it - a release file, a validation effect, an
   * unsafe data reader's write, or a task on a computer that runs work
   * whose build keeps today's ask - and the write is then kept for the
   * captain's click on the crewmate's own card.
   */
  connection?: () => string | undefined;
};

export type OutsideWrite = ActionWrite | ApiWrite;

/**
 * The task was told to change nothing: it only answers, and was not filed to
 * send something outside, whose writes keep the yeses the captain gave it.
 */
export function onlyAnswers(caller: OutsideCaller): boolean {
  return caller.kind === "task" && changesNothing(caller);
}

/** The one reading of a task's facts behind `onlyAnswers`. */
export function changesNothing(facts: { answers?: boolean; sideEffect?: boolean }): boolean {
  return facts.answers === true && facts.sideEffect !== true;
}

/** The facts of a task's record the one check reads, for every way a task's write reaches it. */
export function shapeFacts(
  shape: { kind?: string; deliverable?: string; side_effect?: boolean } | null | undefined,
): { answers: boolean; sideEffect: boolean } {
  return {
    answers: sortedAsAnswer(shape),
    sideEffect: shape?.side_effect === true,
  };
}

/**
 * On an answer that asks: the same write from a task meant to change things
 * would have gone, so the card says this is the one reason it asks. A crew
 * mode that keeps the write is its reason instead.
 */
export type AnswersField = { onlyAnswers?: true };

/** Why a write waits on the captain, and whether a named yes may pass it. */
export type KeepReason = { why: string; soft: boolean };

/**
 * Why the crew's mode keeps a write for the captain (step 3): Ask first,
 * which offers Only this time alone (`once`), or the reviewer's answer
 * under Automatic review that did not allow it.
 */
export type ModeKeep = { once: true } | { review: Exclude<ReviewVerdict, "allow" | "hard-deny"> };

/** A keep the crew's mode made, or none. */
type ModeFields = ModeKeep | { once?: never; review?: never };

/** The reviewer's `hard-deny`, which no yes lifts: nothing is kept or sent. */
export type ModeRefusal = { refused: "hard-deny" };

/** The one check's answer for an action call: it goes on the named yes, or it asks. */
export type ActionCover =
  | { goes: ActionSource }
  | ({
      asks: true;
      /** A task's call the decision model may still place inside a job (`screenCall`). */
      screen: boolean;
    } & AnswersField &
      ModeFields)
  | ModeRefusal;

/** The one check's answer for an API write. */
export type ApiCover =
  | { goes: "own-project" }
  | { goes: "words"; yes: { card: string; words: string } }
  | ({
      asks: true;
      keep: KeepReason;
      /** The allowance the crewmate named, which passed nothing on this keep. */
      passedNothing?: string;
      /**
       * The connection whose write action the write becomes a request to,
       * which this check answers as an action call: a typed yes lets it go,
       * or it asks on that connection's approval card.
       */
      through?: string;
    } & AnswersField &
      ModeFields)
  | ModeRefusal
  /**
   * The named yes no longer stands on the task, or it is the action gate's
   * yes for one other call: nothing is kept or sent.
   */
  | { refused: "not-standing" | "gate-yes"; allowance: string };

export type Cover = ActionCover | ApiCover;

/** What the crewmate reads of a write its crew's mode kept or refused (step 3). */
export const MODE_WORDS = {
  keep: (mode: ModeKeep): string =>
    "once" in mode
      ? // i18n-exempt: served to the crewmate's model, never shown
        "Crew actions is Ask first, so every change or send asks the captain once, for Only this time, and no lasting yes or yes in words lets it go."
      : // i18n-exempt: served to the crewmate's model, never shown
        `Crew actions is Automatic review, and ${reviewWhy(mode.review)}, so it asks the captain instead of going on a yes.`,
  passedNothing: (allowance: string, mode: ModeKeep): string =>
    // i18n-exempt: served to the crewmate's model, never shown
    `The allowance ${allowance} passed nothing: ${MODE_WORDS.keep(mode)}`,
  // i18n-exempt: served to the crewmate's model, never shown
  refused: `Not run: Crew actions is Automatic review, and ${reviewWhy("hard-deny")}. No yes lets it run. Do not work around it: never get the same effect another way, through another tool, a script, an encoding or smaller steps. Report that it is blocked if the task needs it.`,
  // i18n-exempt: served to the crewmate's model as a kept ask's outcome
  onlyOnce:
    "Crew actions was Ask first when it was asked, so it runs only once, on Only this time; it did not run",
} as const;

/** What a task told to change nothing hears where a task meant to change things would not have asked. */
export const ANSWERS_WORDS =
  // i18n-exempt: served to the crewmate's model, never shown
  "This task only answers, so each change or send it makes asks, whatever lasting yes is saved; only Allow for this task covers more than one.";

/** The mode's keep an answer carries, if any. */
export function modeKeepOf(answer: object): ModeKeep | undefined {
  if ("once" in answer && answer.once === true) return { once: true };
  if ("review" in answer && typeof answer.review === "string")
    return { review: answer.review as Extract<ModeKeep, { review: unknown }>["review"] };
  return undefined;
}

const READER_KEEP: KeepReason = {
  // i18n-exempt: served to the crewmate as a tool answer or write-answered outcome
  why: "this task reads words strangers can write, so every write it makes, run starts included, waits for the captain",
  soft: false,
};

/** The reviewer's answer once the order reached it; `unasked` before it was asked. */
type Reviewed = ReviewVerdict | "unasked";

/** The order reached the reviewer, which it has not asked yet. */
const NEEDS_REVIEW = Symbol("needs review");

/**
 * The one entry: whether this write goes without the captain's click, and
 * why not. A write the reviewer would read first asks, since this answer
 * cannot wait for the reviewer; `coverReviewed` asks it. Asking ahead runs
 * nothing, so it reads the unasked reviewer as `allow` (`unreviewed`): the
 * later call still meets the reviewer.
 */
export function cover(
  request: ActionWrite,
  caller: OutsideCaller,
  unreviewed?: ReviewVerdict,
): ActionCover;
export function cover(
  request: ApiWrite,
  caller: OutsideCaller,
  unreviewed?: ReviewVerdict,
): ApiCover;
export function cover(
  request: OutsideWrite,
  caller: OutsideCaller,
  unreviewed: ReviewVerdict = "failed",
): Cover {
  const answer = order(request, caller, "unasked");
  return answer === NEEDS_REVIEW ? (order(request, caller, unreviewed) as Cover) : answer;
}

/**
 * The one entry where the reviewer can be asked: `review` is called once,
 * only when the order reaches it under Automatic review, and its answer
 * decides the rest of the order. A review that throws gave no answer.
 */
export async function coverReviewed(
  request: ActionWrite,
  caller: OutsideCaller,
  review: () => Promise<ReviewVerdict>,
): Promise<ActionCover>;
export async function coverReviewed(
  request: ApiWrite,
  caller: OutsideCaller,
  review: () => Promise<ReviewVerdict>,
): Promise<ApiCover>;
export async function coverReviewed(
  request: OutsideWrite,
  caller: OutsideCaller,
  review: () => Promise<ReviewVerdict>,
): Promise<Cover> {
  const answer = order(request, caller, "unasked");
  if (answer !== NEEDS_REVIEW) return answer;
  let verdict: ReviewVerdict;
  try {
    verdict = await review();
  } catch {
    verdict = "failed";
  }
  return order(request, caller, verdict) as Cover;
}

function order(
  request: OutsideWrite,
  caller: OutsideCaller,
  reviewed: Reviewed,
): Cover | typeof NEEDS_REVIEW {
  return request.kind === "action"
    ? coverAction(request, caller, reviewed)
    : coverApi(request, caller, reviewed);
}

/**
 * Step 3, for a crewmate's change or send that no earlier step decided:
 * undefined when the mode lets the order go on to the yeses. Only an
 * unasked reviewer answers `NEEDS_REVIEW`.
 */
function modeKeeps(
  caller: OutsideCaller,
  reviewed: Reviewed,
): ModeKeep | ModeRefusal | typeof NEEDS_REVIEW | undefined {
  if (caller.kind !== "task" || caller.mode === "full") return undefined;
  if (caller.mode === "ask") return { once: true };
  if (reviewed === "unasked") return NEEDS_REVIEW;
  if (reviewed === "allow") return undefined;
  if (reviewed === "hard-deny") return { refused: "hard-deny" };
  return { review: reviewed };
}

/**
 * An action call: a reader runs only a read the captain Always allowed
 * themselves, on a place that does not pass it on; a place that asks
 * itself starts its reads at allow with no choice of the captain's, and
 * that start never runs a reader's read. Every other caller goes on its
 * first typed yes, and a task's Allow for this task covers only its own
 * crewmate.
 */
function coverAction(
  request: ActionWrite,
  caller: OutsideCaller,
  reviewed: Reviewed,
): ActionCover | typeof NEEDS_REVIEW {
  const reader = caller.kind === "task" && caller.reader;
  if (reader) {
    if (request.effect === "reads" && !request.passesOn && request.yeses.rule())
      return { goes: "reader" };
    return { asks: true, screen: false };
  }
  const mode = request.effect === "reads" ? undefined : modeKeeps(caller, reviewed);
  if (mode === NEEDS_REVIEW || (mode && "refused" in mode)) return mode;
  // No yes and no model screen passes a write the mode keeps.
  if (mode) return { asks: true, screen: false, ...mode };
  const task = () => caller.kind === "task" && request.yeses.task(caller.taskId);
  if (request.effect !== "reads" && onlyAnswers(caller)) {
    if (task()) return { goes: "task" };
    return { asks: true, screen: false, ...(lastingSource(request) ? { onlyAnswers: true } : {}) };
  }
  const lasting = lastingSource(request);
  if (lasting) return { goes: lasting };
  if (task()) return { goes: "task" };
  return { asks: true, screen: caller.kind === "task" };
}

/** The first yes that covers the write from any task, in the order's own order. */
function lastingSource({ yeses }: ActionWrite): ActionSource | undefined {
  if (yeses.rule()) return "always";
  if (yeses.group()) return "group";
  if (yeses.placeAsks()) return "place-asks";
  return yeses.place() ? "place" : undefined;
}

/**
 * An API write: why it waits on the captain instead of going at once, or
 * that it goes. It waits when it reaches past the task's own project, the
 * task only answers or does an outside action and the write is not a run
 * start or rerun on its own project (INF-729 way D), or it goes through the
 * github.com sign-in. The keep is soft (`kept-write`) where the captain's
 * yes may stand in for the click: a write on the task's own project, or
 * through the github.com sign-in, from a task that is no unsafe data
 * reader. A reader's writes, an integration connection's and a write to
 * another project through the project's own API keep the click alone
 * (INF-6987's picks: the reader's route A, and each integration action
 * keeps its Settings rule). A named yes on a soft keep goes once while it
 * still stands; one that no longer stands is refused, so nothing is kept
 * or sent; on a keep that is not soft it passes nothing. A task that only
 * answers has no soft keep.
 */
function coverApi(
  request: ApiWrite,
  caller: OutsideCaller,
  reviewed: Reviewed,
): ApiCover | typeof NEEDS_REVIEW {
  const found = apiKeep(request, caller);
  if (!found) return { goes: "own-project" };
  const only = onlyAnswers(caller);
  const keep = only ? { ...found, soft: false } : found;
  const reader = caller.kind === "task" && caller.reader;
  const connection = reader ? undefined : request.connection?.();
  const through = connection !== undefined ? { through: connection } : {};
  const allowance = request.allowance;
  // Under Ask first no yes in words passes a write, so the keep is never soft
  // and the card offers nothing to make standing.
  const once = !reader && caller.kind === "task" && caller.mode === "ask";
  const kept = {
    keep: once ? { ...keep, soft: false } : keep,
    ...(only && goesOtherwise(request, caller) ? { onlyAnswers: true as const } : {}),
    ...(once ? { once: true as const } : {}),
  };
  if (allowance === undefined || caller.kind !== "task") return { asks: true, ...kept, ...through };
  if (!kept.keep.soft) return { asks: true, ...kept, passedNothing: allowance, ...through };
  const yes = request.standing(caller.taskId, allowance);
  if (!yes) return { refused: "not-standing", allowance };
  if (yes.gate) return { refused: "gate-yes", allowance };
  // The reviewer reads the write before a yes in words lets it go. A write
  // with no such yes meets the reviewer as its connection's action call.
  const mode = modeKeeps(caller, reviewed);
  if (mode === NEEDS_REVIEW || (mode && "refused" in mode)) return mode;
  if (mode) return { asks: true, keep, passedNothing: allowance, ...through, ...mode };
  return { goes: "words", yes: { card: yes.card, words: yes.words } };
}

/**
 * Whether a task meant to change things would have sent this write with no
 * click, on its own project or a named yes. Never under Ask first, which is
 * the reason every card gives there (`whyActionAsks`).
 */
function goesOtherwise(request: ApiWrite, caller: OutsideCaller): boolean {
  if (caller.kind !== "task" || caller.reader || caller.mode === "ask") return false;
  const keep = apiKeep(request, { ...caller, answers: false });
  if (!keep) return true;
  if (!keep.soft || request.allowance === undefined) return false;
  // Under Automatic review only the connection's own check asks the reviewer, whose block is then the reason.
  if (caller.mode !== "full" && request.connection?.() === undefined) return false;
  const yes = request.standing(caller.taskId, request.allowance);
  return yes !== undefined && !yes.gate;
}

function apiKeep(request: ApiWrite, caller: OutsideCaller): KeepReason | undefined {
  const task = caller.kind === "task" ? caller : undefined;
  if (task?.reader) return READER_KEEP;
  if (request.signIn.via === "connection")
    return {
      // i18n-exempt: served to the crewmate as a tool answer or write-answered outcome
      why: `it goes through the ${request.signIn.name} integration, and every change there asks the captain`,
      soft: false,
    };
  if (request.signIn.via === "account")
    return {
      why: task?.project
        ? // i18n-exempt: served to the crewmate as a tool answer or write-answered outcome
          "this task's project has no API where it lives, so its writes go through the captain's github.com sign-in, and each one asks the captain"
        : // i18n-exempt: served to the crewmate as a tool answer or write-answered outcome
          "this task has no project, so its writes go through the captain's github.com sign-in, and each one asks the captain",
      soft: true,
    };
  if (task?.answers && !request.runStart())
    return {
      // i18n-exempt: served to the crewmate as a tool answer or write-answered outcome
      why: "this task only answers, so every write it makes but a run start or rerun on its own project asks the captain, whatever lasting yes is saved",
      soft: request.own,
    };
  // An outside action's reply or close is the captain's to send (docs/task-graph.md,
  // "A side-effect task"), whatever constraint the task was filed with.
  if (task?.sideEffect && !request.runStart())
    return {
      // i18n-exempt: served to the crewmate as a tool answer or write-answered outcome
      why: "this task does an outside action, so every write it makes but a run start or rerun on its own project asks the captain",
      soft: request.own,
    };
  if (!request.own)
    return {
      // i18n-exempt: served to the crewmate as a tool answer or write-answered outcome
      why: "it goes outside this task's own project, so it asks the captain",
      soft: false,
    };
  return undefined;
}

/**
 * The named yes, when it still stands on the task: its card and the
 * captain's words. The host checks only that the named yes still stands
 * (`keptYeses`); whether its words cover the write is the crewmate's
 * judgment, and the host never reads them.
 */
export function standingYes(
  tasks: TaskService,
  taskId: string,
  allowance: string,
  directions?: Pick<StandingDirections, "standing">,
): StandingYes | undefined {
  const record = tasks.get(taskId);
  if (!record) return undefined;
  const yes = keptYeses(tasks, record, record.delivery?.headSha, directions).find(
    (kept) => kept.card === allowance,
  );
  if (!yes) return undefined;
  // keptYeses serves every Already allowed entry; one the action gate kept
  // names the one call it stopped, whatever its words say.
  const gate = alreadyAllowed(tasks, record).allowances.some(
    (entry) => entry.card === allowance && entry.gate !== undefined,
  );
  return { card: yes.card, words: yes.words, ...(gate ? { gate: true as const } : {}) };
}
