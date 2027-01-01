import type { CutOffClass } from "@shared/authFailure";
import type { AccountBudget } from "@shared/budget";
import type { GatewayRefusal } from "@shared/claudeAccess";
import type { AccountStop } from "../quota/accountStops";
import type { TaskRecord } from "../storage/taskRecords";
import type { IdleLadderHost } from "./idleLadder";
import {
  CUT_OFF_ONCE_PREFIX,
  cutOffOnce,
  type HeldClass,
  heldModelOf,
  modelHoldKey,
  providerBackOnce,
  providerBackWake,
  providerCutOffWake,
  type SpentMove,
} from "./outageWakes";
import type { IdleRule } from "./reportSort";
import type { TypedWake, WakeTask } from "./wakes";

/** What says which account serves a task: this Mac's own on its record, or where it runs. */
export type TaskAccount = Pick<TaskRecord, "id" | "accountId" | "deviceId">;

/** A cut-off standing on an account, as crew delivery reads it. */
export type StandingCutOff = {
  class: CutOffClass;
  since: number;
  resetsAt?: number;
  gateway?: GatewayRefusal;
  /** The person's own spending budget is what is spent (`AccountStop`). */
  budget?: AccountBudget;
  /** The spent allowance is a limit set at the provider (`CutOff.spendingLimit`). */
  spendingLimit?: true;
};

/** What holds a crewmate's lane: a typed cut-off, or its account paused or spent (`AccountStop`). */
export type LaneCutOff = Omit<StandingCutOff, "class"> & {
  class: HeldClass;
  model?: string;
  limit?: string;
};

/** What `AccountHoldsHost.accountHeld` hears when an account first holds its crew work. */
export type AccountHeldNews = {
  account: string;
  /** The account's provider as the person names it, with the computer it is on when that is not this one. */
  provider: string;
  hold: LaneCutOff;
  /** Its own settings, reading or budget hold it, and no refusal failed a turn that would say so. */
  unrefused: boolean;
};

/**
 * What crew delivery reads of an account's serveability (the cut-off
 * contract, docs/quota.md "Typed cut-offs"): the typed cut-off standing on
 * it, from the vault, and what its own settings and reading stop.
 */
export type AccountServeability = {
  /** The cut-off standing on the account, if any (`AccountVault.cutOff`). */
  cutOff(accountId: string): StandingCutOff | undefined;
  /**
   * A hold on one model of the account, for usage credits the plan does not
   * cover, or for its model group's own spent limit (`limit`)
   * (`AccountVault.modelHolds`, or a computer's row of its own account); absent, none.
   */
  modelHeld?(
    accountId: string,
    model: string,
  ): { since: number; resetsAt: number; limit?: string } | undefined;
  /**
   * Why the account takes no crew turn, on `model` when named, before its
   * provider refuses one: it is paused, or spent with Keep going on credits
   * off (`crewAccountStop`); absent, never.
   */
  stop?(accountId: string, model?: string): AccountStop | undefined;
  /** The account's provider as the captain names it. */
  providerName(accountId: string): string;
  /**
   * Whether what stands on the account can be read now; absent, always. A
   * computer that runs work that has said nothing of its sign-ins since
   * this Mac started is not known yet, so a cut-off it told of is neither
   * held nor called over.
   */
  known?(accountId: string): boolean;
  /** Whether a task on the cut-off account moves by itself to another (`claudeRunOutTarget`). */
  movesByItself?(taskId: string, accountId: string): boolean;
};

/**
 * The ref an account's cut-off wakes go out under: none, since they are
 * about an account, not one task - so a task closing never purges them, and
 * their once-names are the account's alone.
 */
const ACCOUNT_WAKE_REF = "";

/** What of the ladder's host only the holds read: which account serves, and who hears of one that stops. */
export type AccountHoldFacts = {
  /** Accounts' serveability; absent = every account serves (no cut-off watch). */
  serveability?: AccountServeability;
  /**
   * The account a task on a computer that runs work is served by there, as
   * `serveability` keys it (`CrewMachines.accountOf`); absent = none is.
   */
  placedAccount?: (deviceId: string, taskId: string) => string | undefined;
  /**
   * What the first mate's `unstick` move would do now with a started task a
   * spent allowance holds, for the cut-off's wake; absent = the wake names
   * no move.
   */
  spentMove?: (taskId: string) => Promise<SpentMove>;
  /**
   * The account a cut-off held a task on serves again: the sign-in card its
   * turn raised comes down, since nothing is left to sign in to. Absent =
   * no card is raised for one.
   */
  accountBack?: (taskId: string) => void;
  /** An account began to hold crew work that waits on it; once per hold. Absent = nobody is told but the first mate. */
  accountHeld?: (news: AccountHeldNews) => void;
  /** Stop each running turn whose account takes none (`AccountTurnStops`). Absent = a running turn goes on. */
  stopHeldTurns?: () => void;
};

/** What the holds need of the ladder's host. */
export type AccountHoldsHost = AccountHoldFacts &
  Pick<
    IdleLadderHost,
    "now" | "tasks" | "inbox" | "disposed" | "recordSort" | "notifyOp" | "deliverLane"
  >;

/**
 * The account holds on crew lanes (docs/inbox.md, "A lane on a withheld
 * account"): the one hold predicate every reader asks through the ladder,
 * and the wakes that tell the first mate once when a cut-off starts and once
 * when it ends. The ladder (`idleLadder.ts`) composes it and runs
 * `checkCutOffs` on each pass.
 */
export class AccountHolds {
  /**
   * What `unstick` move would do with each task a spent allowance pauses,
   * read for a cut-off's one wake before it goes out, by the wake's
   * once-name.
   */
  private readonly spentMoves = new Map<string, Map<string, SpentMove>>();
  /** Once-names whose tasks' moves are being read now. */
  private readonly reading = new Set<string>();

  /**
   * When each hold its account's own settings or reading keep began, by
   * hold key: nothing saves that instant, and the wakes' once-names need it.
   */
  private readonly began = new Map<string, { class: HeldClass; since: number }>();
  /** Once-names of the holds `accountHeld` heard about since the app started. */
  private readonly announced = new Set<string>();

  constructor(private readonly host: AccountHoldsHost) {}

  /**
   * The one hold predicate (the cut-off contract): the task's account is
   * paused, a typed cut-off stands on it - a refusal, a lost sign-in, or a
   * spent allowance until the vault clears it at its reset - or its reading
   * says its allowance is spent while Keep going on credits is off
   * (docs/quota.md, "An account that takes no turn"). Its lane is not
   * attempted, and the account's wakes speak for it rather than the honest
   * retry's own. Every other reason an account serves nothing (no client, a
   * read that says not connected) holds nothing: the turn is attempted and
   * fails the way it always has, so someone hears it. A task on another
   * computer is served there by that computer's own sign-in
   * (docs/helper.md, "Its own sign-ins"), so what that computer says stands
   * on it holds the task, and nothing on this Mac's accounts does.
   */
  cutOffHolds(record: TaskAccount): boolean {
    return this.heldBy(record) !== undefined;
  }

  heldBy(record: TaskAccount): { account: string; cutOff: LaneCutOff } | undefined {
    const account = this.servingAccount(record);
    if (!account) return undefined;
    const model = this.modelOf(record.id);
    const cutOff = this.accountHold(account) ?? (model && this.modelHold(account, model));
    return cutOff ? { account, cutOff } : undefined;
  }

  /**
   * The task's account itself takes no turn on the task's model
   * (`AccountServeability.stop`). A refusal is left out: it ends its own turn.
   */
  stoppedByAccount(record: TaskAccount): boolean {
    const account = this.servingAccount(record);
    return (
      account !== undefined &&
      this.host.serveability?.stop?.(account, this.modelOf(record.id)) !== undefined
    );
  }

  /** What holds every model of the account, a pause before a refusal before a spent reading. */
  private accountHold(accountId: string): LaneCutOff | undefined {
    const serveability = this.host.serveability;
    const stop = serveability?.stop?.(accountId);
    const cutOff = serveability?.cutOff(accountId);
    if (cutOff && stop?.class !== "paused") {
      // The refusal a spent reading foretold is the same hold, already heard.
      const read = this.began.get(accountId);
      if (cutOff.class === "no_headroom" && read?.class === "no_headroom")
        return { ...cutOff, since: read.since };
      this.began.delete(accountId);
      return cutOff;
    }
    return this.stopHold(accountId, stop);
  }

  /** What holds one model of an account that serves its others: its own refusal, or its limit's reading. */
  private modelHold(accountId: string, model: string): LaneCutOff | undefined {
    const serveability = this.host.serveability;
    const key = modelHoldKey(accountId, model);
    const held = serveability?.modelHeld?.(accountId, model);
    if (held) {
      return {
        class: "no_headroom",
        since: this.began.get(key)?.since ?? held.since,
        resetsAt: held.resetsAt,
        model,
        ...(held.limit !== undefined ? { limit: held.limit } : {}),
      };
    }
    const stop = serveability?.stop?.(accountId, model);
    return this.stopHold(key, stop?.class === "no_headroom" && stop.model ? stop : undefined);
  }

  /**
   * An account's stop as a hold, with when it began: a restart takes that
   * from the wake that told of it, so the first mate is not told again.
   */
  private stopHold(key: string, stop: AccountStop | undefined): LaneCutOff | undefined {
    if (!stop) {
      this.began.delete(key);
      return undefined;
    }
    let began = this.began.get(key);
    if (began?.class !== stop.class) {
      const told = began ? undefined : this.cutOffsHeard().get(key);
      const stands =
        told !== undefined && !this.host.inbox.woken(ACCOUNT_WAKE_REF, providerBackOnce(key, told));
      began = { class: stop.class, since: stands ? told : this.host.now() };
      this.began.set(key, began);
    }
    return { ...stop, since: began.since };
  }

  /** The model id a task's turns are routed to, without its provider. */
  private modelOf(taskId: string): string | undefined {
    const routed = this.host.tasks.get(taskId)?.model;
    return routed ? routed.slice(routed.indexOf("/") + 1) : undefined;
  }

  /**
   * The account a task's turns are served by, as the cut-off contract keys
   * it: its record's, one of this Mac's - or, for a task on a computer that
   * runs work, that computer's own account its conversation there is bound
   * to, never one of this Mac's.
   */
  private servingAccount(record: TaskAccount): string | undefined {
    if (record.deviceId) return this.host.placedAccount?.(record.deviceId, record.id);
    return record.accountId ?? undefined;
  }

  /**
   * The cut-off on crew lanes (docs/inbox.md, "A lane on a withheld
   * account"): the Firstmate hears one typed fact when a cut-off on an
   * account pauses the crewmates on it, and one when it ends. Each goes out
   * once, under a name the inbox keeps durably (`cutOffOnce`,
   * `providerBackOnce`), so a restart neither repeats the first nor loses
   * the second: a cut-off heard about and not yet over is read back from
   * those names. The end makes the lanes' kept rows due at once and
   * delivers them. Nothing here changes a crewmate's model - the Firstmate
   * decides that with its own tools, and a spent allowance's fact names for
   * each task the move it can make, so that one waits for the routing that
   * reads it (`movesRead`).
   *
   * Runs on the tick, at boot, when a turn meets a cut-off, when the vault
   * records or clears one, and when an account's switches or reading change;
   * every run is idempotent.
   */
  checkCutOffs(): void {
    const serveability = this.host.serveability;
    if (!serveability) return;
    this.host.stopHeldTurns?.();
    const open = this.openTasksByAccount();
    for (const [accountId, tasks] of open) {
      const cutOff = this.accountHold(accountId);
      if (!cutOff) {
        this.checkModelHolds(accountId, tasks);
        continue;
      }
      const once = cutOffOnce(accountId, cutOff.since);
      if (this.host.inbox.woken(ACCOUNT_WAKE_REF, once)) continue;
      const movesByItself = (task: WakeTask) =>
        serveability.movesByItself?.(task.id, accountId) === true;
      const waiting = tasks.filter((task) => !movesByItself(task));
      if (waiting.length > 0) this.announce(accountId, once, cutOff);
      const spentMoves = this.movesRead(once, cutOff.class, waiting);
      if (!spentMoves) continue;
      const wake = providerCutOffWake(
        { id: accountId, provider: serveability.providerName(accountId) },
        cutOff,
        tasks,
        { movesByItself, spentMoves, now: this.host.now() },
      );
      this.recordAccountWake(
        tasks,
        wake,
        // i18n-exempt: the decision ledger's reason, read by no person
        `its account stopped serving (${cutOff.class}), so its lane holds with its guidance kept, or moves by itself between turns to an account with room whose Use on allows its project; the first mate heard it once for the account.`,
        "provider-cut-off",
      );
    }
    for (const [key, since] of this.cutOffsHeard()) {
      if (this.host.inbox.woken(ACCOUNT_WAKE_REF, providerBackOnce(key, since))) continue;
      const heldModel = heldModelOf(key);
      const accountId = heldModel?.accountId ?? key;
      // Not known yet - a computer that has not said - is not over.
      if (serveability.known?.(accountId) === false) continue;
      // Back means the cut-off ended: the one predicate. A failure after it
      // speaks for itself.
      if (this.accountHold(accountId)) continue;
      if (heldModel && this.modelHold(accountId, heldModel.model)) continue;
      const tasks = (open.get(accountId) ?? []).filter(
        (task) => !heldModel || this.modelOf(task.id) === heldModel.model,
      );
      const goingOn = tasks.filter((task) => this.host.inbox.holds.endOutage(task.id));
      const wake = providerBackWake(
        {
          id: accountId,
          provider: serveability.providerName(accountId),
          ...(heldModel ? { model: heldModel.model } : {}),
        },
        since,
        goingOn,
      );
      this.recordAccountWake(
        goingOn,
        wake,
        "its account serves again, so its kept guidance is due now; the first mate heard it.",
        "provider-back",
      );
      for (const task of tasks) {
        this.host.accountBack?.(task.id);
        this.host.deliverLane(task.id);
      }
    }
  }

  /**
   * The crewmates on one held model of an account that serves its others:
   * the Firstmate hears the hold once per model, as for an account's cut-off,
   * and its end through the same back wake (`checkCutOffs`).
   */
  private checkModelHolds(accountId: string, tasks: readonly WakeTask[]): void {
    const serveability = this.host.serveability;
    if (!serveability) return;
    const byModel = new Map<string, WakeTask[]>();
    for (const task of tasks) {
      const model = this.modelOf(task.id);
      if (!model) continue;
      byModel.set(model, [...(byModel.get(model) ?? []), task]);
    }
    for (const [model, onModel] of byModel) {
      const held = this.modelHold(accountId, model);
      if (!held) continue;
      const once = cutOffOnce(modelHoldKey(accountId, model), held.since);
      if (this.host.inbox.woken(ACCOUNT_WAKE_REF, once)) continue;
      this.announce(accountId, once, held);
      const spentMoves = this.movesRead(once, "no_headroom", onModel);
      if (!spentMoves) continue;
      const wake = providerCutOffWake(
        {
          id: accountId,
          provider: serveability.providerName(accountId),
          model,
          ...(held.limit !== undefined ? { limit: held.limit } : {}),
        },
        held,
        onModel,
        { spentMoves, now: this.host.now() },
      );
      this.recordAccountWake(
        onModel,
        wake,
        // i18n-exempt: the decision ledger's reason, read by no person
        held.limit !== undefined
          ? `its model ${model} is in the ${held.limit} group, whose own limit is used up, so its lane holds with its guidance kept; the first mate heard it once for the model.`
          : `its model ${model} needs usage credits that are used up, so its lane holds with its guidance kept; the first mate heard it once for the model.`,
        "provider-cut-off",
      );
    }
  }

  /** The hold is new: said once, as it begins, whatever its wake still waits to read. */
  private announce(account: string, once: string, hold: LaneCutOff): void {
    if (this.announced.has(once)) return;
    this.announced.add(once);
    const key = hold.model ? modelHoldKey(account, hold.model) : account;
    const provider = this.host.serveability?.providerName(account) ?? "";
    this.host.accountHeld?.({
      account,
      provider,
      hold,
      unrefused: this.began.has(key) || hold.budget !== undefined,
    });
  }

  /**
   * The moves a spent allowance's wake names, once every task it pauses has
   * been read; until then undefined, the read runs, and `checkCutOffs` runs
   * again when it ends, so the wake goes out on the cut-off and the tasks as
   * they stand then. A move that could not be read is named as none. Every
   * other cut-off, and a host that plans no move, waits for nothing.
   */
  private movesRead(
    once: string,
    cutOff: HeldClass,
    waiting: readonly WakeTask[],
  ): ReadonlyMap<string, SpentMove> | undefined {
    const plan = this.host.spentMove;
    if (cutOff !== "no_headroom" || !plan) return new Map();
    const read = this.spentMoves.get(once) ?? new Map<string, SpentMove>();
    const unread = waiting.filter((task) => !read.has(task.id));
    if (unread.length === 0) {
      this.spentMoves.delete(once);
      return read;
    }
    if (this.reading.has(once)) return undefined;
    this.reading.add(once);
    const moves = Promise.all(
      unread.map(async (task) => {
        try {
          return [task.id, await plan(task.id)] as const;
        } catch (caught) {
          console.warn("[crew] a paused task's move could not be read:", caught);
          return [task.id, { key: this.host.tasks.get(task.id)?.key || task.id }] as const;
        }
      }),
    );
    void moves
      .then((found) => {
        this.reading.delete(once);
        if (this.host.disposed?.()) return;
        this.spentMoves.set(once, new Map([...read, ...found]));
        this.checkCutOffs();
        // The wake took them; a cut-off that ended meanwhile sends none.
        if (!this.reading.has(once)) this.spentMoves.delete(once);
      })
      .catch((caught) => console.warn("[crew] a cut-off's wake could not be sent:", caught));
    return undefined;
  }

  accountOf(taskId: string): string | undefined {
    const record = this.host.tasks.get(taskId);
    return record ? this.servingAccount(record) : undefined;
  }

  /** The open work tasks one account serves, oldest first. */
  tasksOnAccount(accountId: string): WakeTask[] {
    return this.openTasksByAccount().get(accountId) ?? [];
  }

  /**
   * The open work tasks served by each account, oldest first: this Mac's
   * own, and a computer's own for a task on that computer.
   */
  private openTasksByAccount(): Map<string, WakeTask[]> {
    const open = new Map<string, WakeTask[]>();
    for (const record of this.host.tasks.listActive()) {
      if (record.kind !== "work") continue;
      const account = this.servingAccount(record);
      if (!account) continue;
      const tasks = open.get(account) ?? [];
      tasks.push({ id: record.id, title: record.title });
      open.set(account, tasks);
    }
    return open;
  }

  /**
   * The newest hold the Firstmate heard about under each hold key (an
   * account id, or a `modelHoldKey`), read back from the names its wakes
   * went out once under.
   */
  private cutOffsHeard(): Map<string, number> {
    const heard = new Map<string, number>();
    for (const name of this.host.inbox.wokenNames(ACCOUNT_WAKE_REF, CUT_OFF_ONCE_PREFIX)) {
      const split = name.lastIndexOf(":");
      const holdKey = name.slice(CUT_OFF_ONCE_PREFIX.length, split);
      const since = Number(name.slice(split + 1));
      if (!holdKey || !Number.isFinite(since)) continue;
      heard.set(holdKey, Math.max(heard.get(holdKey) ?? since, since));
    }
    return heard;
  }

  /**
   * An account's wake, and one ledger row per task it names, each with the
   * wake's facts; the wake itself rides the first row's transaction. A wake
   * that names no task has no row to ride.
   */
  private recordAccountWake(
    tasks: readonly WakeTask[],
    wake: TypedWake,
    reason: string,
    rule: IdleRule,
  ): void {
    const [first, ...rest] = tasks;
    if (!first) {
      this.host.notifyOp(wake, "agent");
      return;
    }
    this.host.recordSort(first.id, first.title, wake, "captain", reason, rule, () =>
      this.host.notifyOp(wake, "agent"),
    );
    for (const task of rest) {
      this.host.recordSort(task.id, task.title, wake, "captain", reason, rule, () => {});
    }
  }
}
