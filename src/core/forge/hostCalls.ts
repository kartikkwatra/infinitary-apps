import { AsyncLocalStorage } from "node:async_hooks";
import type { ChangeRequestKind } from "@shared/forgeKinds";
import { servedNumber } from "@shared/i18n/format";
import { appTool } from "../axi/appToolWords";
import {
  addTally,
  besideOwner,
  type CallTally,
  callsByTask,
  countOwn,
  emptyTally,
  tallyWords,
} from "./callOwners";
import { ForgeError } from "./forge";
import { isReplayed } from "./providers/github/conditionalGets";

/**
 * How many calls each sign-in has left where projects live, as the host's
 * own answers count them, and how the tasks calling share them (INF-18529,
 * `docs/forge.md`, "Sharing the calls that are left"). The one owner of
 * that count: every request a home forge sends is heard here (`hearing`),
 * and the gateway asks here before a call (`HostCallShare.admit`). The
 * watches' rounds are paced by it too (`WatchGate.joinsRound`, INF-18530):
 * what a round reads runs in `forRound`, so its calls are told apart from
 * everything else on the account. The workflow reader's calls ask here one by
 * one as they leave (`readingRun`), and a task that reads finished runs and
 * logs in bulk waits first (`bulkWaits`).
 *
 * A count is kept by sign-in, resource and reset time. GitHub keeps two REST
 * counts and names both `core`, so only their reset times tell them apart,
 * and only an answer says which one a path is on: each path's shape
 * remembers the count its last answer named. A path not answered yet in the
 * current window goes, and its answer places it.
 *
 * It forgets everything when the app quits; the first answer says how much
 * of the window the whole account has used, other apps included.
 */

/** The share of a host's limit that ordinary calls may reach; the rest is kept for starting checks, merges and clicks. */
export const CALLS_CEILING = 0.9;
/**
 * The share of `Window.most` past which a task that reads in bulk waits: 4,000
 * calls of GitHub's hour, where the captain set it (INF-18531's plan).
 */
export const BULK_CEILING = 0.8;
/** How many finished runs and logs a task may read in one of the host's counts before its reading is bulk (the same plan). */
export const BULK_READS_LIMIT = 100;
/** How far back the rate reaches, and how long a task counts as calling after its last call. */
const RATE_MS = 10 * 60 * 1000;
/** The shortest time a rate is read over, so a first burst is not taken for the whole window's pace. */
const RATE_LEAST_MS = 60 * 1000;
/** Counts heard closer together than this are one reading. */
const READING_MS = 5000;
const HOUR_MS = 60 * 60 * 1000;
/** GitHub's servers name one window's reset up to a second apart, and two resets this close are one window. */
const RESET_DRIFT_MS = 2000;
/** The most of a GitHub limit a watch round and bulk reading count on: `gh` on the same account stops at 5,000 where the app may go on. */
const ROUND_LIMIT = 5000;
/** Path shapes remembered per sign-in; the oldest goes first, and a forgotten one is learned again. */
const SHAPES_KEPT = 500;

/** What one answer's headers say of the limit it was counted on. */
type Said = {
  resource: string;
  limit: number;
  /** Absent where the host names only its limit: the app then counts the answers it hears. */
  used?: number;
  /** Absent where the host names no reset: the window is then the hour from its first answer. */
  resetAt?: number;
  /** The host says under a fifth is left. */
  near?: boolean;
  /** The host's windows are an hour long, so each is logged as its own hour. */
  hourly: boolean;
  /** The most of the limit a watch round and bulk reading count on; absent, all of it. */
  most?: number;
};

function numberIn(headers: Headers, name: string): number | undefined {
  const text = headers.get(name)?.trim();
  const value = text ? Number(text) : Number.NaN;
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function countIn(headers: Headers, names: { limit: string; used: string; left: string }) {
  const limit = numberIn(headers, names.limit);
  if (!limit) return undefined;
  const left = numberIn(headers, names.left);
  const used = numberIn(headers, names.used) ?? (left === undefined ? undefined : limit - left);
  return { limit, ...(used === undefined ? {} : { used }) };
}

function resetIn(headers: Headers, name: string): { resetAt?: number } {
  const seconds = numberIn(headers, name);
  return seconds ? { resetAt: seconds * 1000 } : {};
}

/**
 * GitLab's limit over the period it counts. Its `RateLimit-Limit` is scaled
 * to a minute while the calls observed and remaining are the whole period's
 * (a server's default 7,200 an hour names a limit of 120), so the limit is
 * what those two add up to. Undefined where an answer names no limit.
 */
export function gitlabLimitIn(headers: Headers): number | undefined {
  const observed = numberIn(headers, "ratelimit-observed");
  const remaining = numberIn(headers, "ratelimit-remaining");
  if (observed === undefined || remaining === undefined) return undefined;
  return observed + remaining || undefined;
}

/**
 * GitHub's counts that last a minute, as its rate limit page answers them;
 * every other one lasts an hour.
 */
const GITHUB_MINUTES = new Set([
  "code_scanning_autofix",
  "code_search",
  "dependency_sbom",
  "dependency_snapshots",
  "search",
  "source_import",
]);

/** Each kind's limit headers; undefined where an answer names no limit. */
const SAID: Record<ChangeRequestKind, (headers: Headers) => Said | undefined> = {
  github: (headers) => {
    const count = countIn(headers, {
      limit: "x-ratelimit-limit",
      used: "x-ratelimit-used",
      left: "x-ratelimit-remaining",
    });
    const resource = headers.get("x-ratelimit-resource") ?? "core";
    return (
      count && {
        ...count,
        ...resetIn(headers, "x-ratelimit-reset"),
        resource,
        hourly: !GITHUB_MINUTES.has(resource),
        most: Math.min(count.limit, ROUND_LIMIT),
      }
    );
  },
  // GitLab counts by the minute, or by the period a server's administrator set.
  gitlab: (headers) => {
    const limit = gitlabLimitIn(headers);
    if (limit === undefined) return undefined;
    const used = numberIn(headers, "ratelimit-observed");
    return {
      limit,
      ...(used === undefined ? {} : { used }),
      ...resetIn(headers, "ratelimit-reset"),
      resource: headers.get("ratelimit-name") ?? "api",
      hourly: false,
    };
  },
  // Bitbucket names the hour's limit and whether under a fifth is left, and neither a count nor a reset.
  bitbucket: (headers) => {
    const count = countIn(headers, {
      limit: "x-ratelimit-limit",
      used: "x-ratelimit-used",
      left: "x-ratelimit-remaining",
    });
    return (
      count && {
        ...count,
        resource: headers.get("x-ratelimit-resource") ?? "api",
        near: headers.get("x-ratelimit-nearlimit")?.trim().toLowerCase() === "true",
        hourly: true,
      }
    );
  },
};

/** One caller in a window: when it last asked, and what it sent since the sharing began. */
type Caller = { last: number; sent: number };

type Reading = { at: number; used: number; rounds: number };

type Window = {
  resource: string;
  limit: number;
  most: number;
  resetAt: number;
  hourly: boolean;
  /** The highest count heard: GitHub's servers answer up to about 50 apart, so a later answer may name fewer. */
  used: number;
  /** What the watches' rounds spent of it. */
  rounds: number;
  /** `rounds` when the newest round began, and what the round before it cost. */
  round: { from: number; before: number };
  /** The count over time, oldest first, from the last reading before `RATE_MS` ago. */
  readings: Reading[];
  /** Calls let go and not answered yet, which no count holds. */
  going: number;
  callers: Map<string, Caller>;
  tally: CallTally;
  /** The finished runs and logs each task read in this window, by `RunRead.items`. */
  runsRead: Map<string, Set<string>>;
  /** The projection passed the ceiling once in this window, so `sent` counts from then. */
  sharing: boolean;
};

type SignInCalls = {
  windows: Map<string, Window>;
  /** Which window each path shape's last answer was counted on, by its key in `windows`. */
  shapes: Map<string, string>;
  /** The highest count of windows shorter than an hour, and all their calls, until their hour ends. */
  hours: Map<
    string,
    { endsAt: number; used: number; limit: number; rounds: number; tally: CallTally }
  >;
};

/** One limit the watches' rounds spend, as `WatchGate` paces them by it. */
export type RoundLimit = {
  limit: number;
  /** The most of the limit a round counts on, which the pace aims under. */
  most: number;
  /** The host's count, with the calls not answered yet. */
  used: number;
  /** The dearer of the two newest rounds: the newest may still be reading. */
  cost: number;
  /** What everything else on the account spends a millisecond, over the last ten minutes. */
  othersRate: number;
  resetAt: number;
};

/** The calls of one read a watch round makes; closed once the read settles. */
type RoundCalls = { open: boolean; points?: Window };
const roundCalls = new AsyncLocalStorage<RoundCalls>();

/** Runs one of a watch round's reads: each call it makes until it settles is the round's. */
export async function forRound<T>(read: () => Promise<T>): Promise<T> {
  const calls: RoundCalls = { open: true };
  try {
    return await roundCalls.run(calls, read);
  } finally {
    calls.open = false;
  }
}

/**
 * Runs what a watch's read sets off, such as a woken crewmate's turn or a kept
 * merge: its calls are its own, and it reads the host afresh.
 */
export function besideRound<T>(run: () => T): T {
  return roundCalls.exit(() => besideOwner(run));
}

/** The points the round's GraphQL answer cost, as the query's own `rateLimit` names them. */
export function roundPoints(cost: number): void {
  const window = roundCalls.getStore()?.points;
  // The answer itself was counted as one when it was heard.
  if (window) spentByRound(window, cost - 1);
}

function spentByRound(window: Window, calls: number): void {
  window.rounds += calls;
  const latest = window.readings.at(-1);
  if (latest) latest.rounds = window.rounds;
}

/** The refusal of a call that was not sent, for what is left of the host's count. */
export class CallsHeld extends ForgeError {
  constructor(message: string) {
    super("refused", message, true);
    this.name = "CallsHeld";
  }
}

/** One task's read of a run or a job's log, for `bulkWaits`. */
export type RunRead = {
  /** Name the run or log, or the runs one request reads together, so reading one again is no second one. */
  items: readonly string[];
  /** The items this read added to a window. */
  added?: { window: Window; item: string }[];
};

/** A workflow read under way: each of its calls asks before it is sent. */
type Asking = { caller: string; place: string; run: RunRead | undefined; open: boolean };
const asking = new AsyncLocalStorage<Asking>();

/**
 * Runs one task's read of a run, its jobs or a log through a forge: each call
 * asks for its place in the task's share before it is sent and throws
 * `CallsHeld` when there is none, except one whose kept answer cannot have
 * changed (`hearing`'s `settled`). The calls count as the caller's. `item` names a run or log that counts
 * towards bulk reading once it proves finished; absent, it never does.
 */
export function readingRun<T>(
  read: { caller: string; place: string; item: string | undefined },
  run: () => Promise<{ value: T; finished: boolean }>,
): Promise<T> {
  const { caller, place, item } = read;
  const items = item === undefined ? [] : [item];
  return readingRuns({ caller, place, items }, async () => {
    const { value, finished } = await run();
    return { value, finished: finished ? items : [] };
  });
}

/** `readingRun` for runs one request reads together: `finished` names those that proved so. */
export async function readingRuns<T>(
  read: { caller: string; place: string; items: readonly string[] },
  run: () => Promise<{ value: T; finished: readonly string[] }>,
): Promise<T> {
  const { caller, place, items } = read;
  const store: Asking = {
    caller,
    place,
    run: items.length === 0 ? undefined : { items },
    open: true,
  };
  let finished: readonly string[] = [];
  try {
    const answer = await callsByTask(caller, () => asking.run(store, run));
    finished = answer.finished;
    return answer.value;
  } finally {
    store.open = false;
    for (const { window, item } of store.run?.added ?? [])
      if (!finished.includes(item)) window.runsRead.get(caller)?.delete(item);
  }
}

/** One sign-in's calls, as the gateway asks for them. */
export type HostCallShare = {
  /**
   * Let one call go, or throw the refusal that says when calls return. The
   * answer is called once the call has ended, however it ended. A `kept`
   * call - a check's start, a click - always goes and spends no share.
   */
  admit(call: {
    caller: string;
    method: string;
    path: string;
    place: string;
    kept?: boolean;
    run?: RunRead | undefined;
  }): () => void;
  /** Calls left on the window this path is counted on; undefined while no answer named one. */
  left(method: string, path: string): number | undefined;
};

export class HostCalls {
  private readonly signIns = new Map<string, SignInCalls>();
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(options: { now?: () => number; log: (line: string) => void }) {
    this.now = options.now ?? Date.now;
    this.log = options.log;
  }

  /**
   * The fetch a forge sends through, with every answer's headers heard: a
   * 304 and a GraphQL answer like any other. Wrap it outside the store of
   * conditional reads, which replays a kept answer with the 304's own headers.
   * `settled` says whether that store keeps a finished run's or job's answer to
   * a request: a workflow read's such call costs nothing and never asks.
   */
  hearing(
    kind: ChangeRequestKind,
    signIn: () => string | undefined,
    base: string,
    fetcher: typeof fetch = fetch,
    settled?: (input: RequestInfo | URL, init?: RequestInit) => boolean,
  ): typeof fetch {
    const heard = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const address = input instanceof Request ? input.url : String(input);
      const path = address.startsWith(base) ? address.slice(base.length) : pathOf(address);
      const method = init?.method ?? "GET";
      const ask = asking.getStore();
      // A download's later addresses are the host's storage, which counts nothing. A
      // GitHub server answers GraphQL beside its REST base, not under it.
      const counts = address.startsWith(base) || path === "/api/graphql";
      const answered =
        ask?.open && counts && !settled?.(input, init)
          ? this.admit(signIn(), { ...ask, method, path })
          : undefined;
      try {
        const response = await fetcher(input, init);
        const said = SAID[kind](response.headers);
        const key = said && signIn();
        const window = said && key ? this.note(key, shapeOf(method, path), said) : undefined;
        // GitHub names its count on a 304 and spends nothing for it.
        if (window) spend(window, response.status !== 304 && !isReplayed(response));
        return response;
      } finally {
        answered?.();
      }
    };
    return heard as typeof fetch;
  }

  /** One sign-in's calls for the gateway; the sign-in is asked at each call, as the request asks it. */
  share(signIn: () => string | undefined): HostCallShare {
    return {
      admit: (call) => this.admit(signIn(), call),
      left: (method, path) => {
        const window = this.windowFor(signIn(), shapeOf(method, path));
        return window && Math.max(0, window.limit - window.used - window.going);
      },
    };
  }

  /** A round of watches begins on this sign-in; what its reads spend from here is its cost. */
  roundStarted(signIn: string): void {
    for (const window of this.current(signIn, this.now()).windows.values())
      window.round = { from: window.rounds, before: window.rounds - window.round.from };
  }

  /** The limits the newest rounds spent something of; none where the host names no limit. */
  roundLimits(signIn: string): RoundLimit[] {
    const now = this.now();
    return [...this.current(signIn, now).windows.values()].flatMap((window) => {
      const cost = Math.max(window.round.before, window.rounds - window.round.from);
      if (cost === 0) return [];
      const { base, over } = rateBase(window, now);
      const others = window.used - base.used - (window.rounds - base.rounds);
      return [
        {
          limit: window.limit,
          most: window.most,
          used: window.used + window.going,
          cost,
          othersRate: Math.max(0, others) / over,
          resetAt: window.resetAt,
        },
      ];
    });
  }

  private note(signIn: string, shape: string, said: Said): Window | undefined {
    const now = this.now();
    const calls = this.current(signIn, now);
    // An answer that names a window already over says nothing of the one now.
    if (said.resetAt !== undefined && said.resetAt <= now) return undefined;
    const key = keyOf(calls, said);
    let window = calls.windows.get(key);
    if (!window) {
      window = {
        resource: said.resource,
        limit: said.limit,
        most: said.most ?? said.limit,
        resetAt: said.resetAt ?? now + HOUR_MS,
        hourly: said.hourly,
        used: 0,
        rounds: 0,
        round: { from: 0, before: 0 },
        readings: [],
        going: 0,
        callers: new Map(),
        tally: emptyTally(),
        runsRead: new Map(),
        sharing: false,
      };
      calls.windows.set(key, window);
    }
    if (said.resetAt !== undefined) window.resetAt = Math.max(window.resetAt, said.resetAt);
    window.limit = said.limit;
    window.most = said.most ?? said.limit;
    const counted = said.used ?? window.used + 1;
    const near = said.near ? Math.ceil(said.limit * 0.8) : 0;
    window.used = Math.max(window.used, counted, near);
    const latest = window.readings.at(-1);
    if (latest && window.readings.length > 1 && now - latest.at < READING_MS)
      latest.used = window.used;
    else
      window.readings.push({
        at: now,
        used: window.used,
        rounds: window.rounds,
      });
    // The last reading before the rate's reach stays: the count the rate starts from.
    while ((window.readings[1]?.at ?? now) <= now - RATE_MS) window.readings.shift();
    calls.shapes.delete(shape);
    calls.shapes.set(shape, key);
    if (calls.shapes.size > SHAPES_KEPT)
      for (const oldest of calls.shapes.keys()) {
        calls.shapes.delete(oldest);
        break;
      }
    return window;
  }

  private admit(
    signIn: string | undefined,
    call: Parameters<HostCallShare["admit"]>[0],
  ): () => void {
    const shape = shapeOf(call.method, call.path);
    const now = this.now();
    const window = this.windowFor(signIn, shape);
    if (signIn && call.run && !call.kept) {
      const held = bulkHold(this.current(signIn, now).windows, call.caller, call.run.items);
      if (held) throw new CallsHeld(bulkRefusal(held, call.caller, call.place));
    }
    if (window) {
      const headed = headedPast(window, now);
      window.sharing ||= headed;
      if (!call.kept) {
        const caller = callerIn(window, call.caller, now);
        if (headed && caller.sent >= shareOf(window, now))
          throw new CallsHeld(refusal(window, call.place));
        if (window.sharing) caller.sent += 1;
        runIn(window, call.caller, call.run);
      }
      window.going += 1;
    }
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      if (window) window.going -= 1;
      else if (!call.kept) {
        // A path's first call is placed by its own answer.
        const placed = this.windowFor(signIn, shape);
        if (!placed) return;
        const caller = callerIn(placed, call.caller, this.now());
        if (placed.sharing) caller.sent += 1;
        runIn(placed, call.caller, call.run);
      }
    };
  }

  private windowFor(signIn: string | undefined, shape: string): Window | undefined {
    if (!signIn) return undefined;
    const calls = this.current(signIn, this.now());
    return calls.windows.get(calls.shapes.get(shape) ?? "");
  }

  /** The sign-in's counts with every window that is over closed and logged. */
  private current(signIn: string, now: number): SignInCalls {
    let calls = this.signIns.get(signIn);
    if (!calls) {
      calls = { windows: new Map(), shapes: new Map(), hours: new Map() };
      this.signIns.set(signIn, calls);
    }
    for (const [key, window] of calls.windows) {
      if (now < window.resetAt) continue;
      calls.windows.delete(key);
      if (window.hourly) this.logHour(signIn, window.resource, window.resetAt, window);
      else {
        const { used, limit, rounds, tally } = window;
        const hour = calls.hours.get(window.resource);
        if (!hour || window.resetAt > hour.endsAt) {
          if (hour) this.logHour(signIn, window.resource, hour.endsAt, hour);
          const endsAt = Math.ceil(window.resetAt / HOUR_MS) * HOUR_MS;
          calls.hours.set(window.resource, { endsAt, used, limit, rounds, tally });
        } else {
          if (used / limit > hour.used / hour.limit) Object.assign(hour, { used, limit });
          hour.rounds += rounds;
          addTally(hour.tally, tally);
        }
      }
    }
    for (const [resource, hour] of calls.hours) {
      if (now < hour.endsAt) continue;
      calls.hours.delete(resource);
      this.logHour(signIn, resource, hour.endsAt, hour);
    }
    return calls;
  }

  private logHour(
    signIn: string,
    resource: string,
    endedAt: number,
    count: Pick<Window, "used" | "limit" | "rounds" | "tally"> & { hourly?: boolean },
  ): void {
    const { used, limit, rounds, tally, hourly } = count;
    this.log(
      // i18n-exempt: a line of the calls log, read by no person
      `${new Date(endedAt).toISOString()} ${signIn} ${resource}: highest ${used} of ${limit} in the hour; ${tallyWords(tally, rounds, hourly ? used : undefined)}`,
    );
  }
}

/** The key of the window an answer names: one already open whose reset is as good as the same, else its own. */
function keyOf(calls: SignInCalls, { resource, resetAt }: Said): string {
  if (resetAt === undefined) return resource;
  for (const [key, window] of calls.windows)
    if (window.resource === resource && Math.abs(window.resetAt - resetAt) <= RESET_DRIFT_MS)
      return key;
  return `${resource} ${resetAt}`;
}

/** One answer heard on the window, for whoever asked; one the host did not count is told apart. */
function spend(window: Window, counted: boolean): void {
  if (!counted) {
    window.tally.free += 1;
    return;
  }
  const round = roundCalls.getStore();
  if (round?.open) {
    spentByRound(window, 1);
    if (window.resource === "graphql") round.points = window;
    return;
  }
  countOwn(window.tally);
}

/** Notes that a caller reads this run or log in the window; `readingRun` takes one back that is not finished. */
function runIn(window: Window, caller: string, run: RunRead | undefined): void {
  if (!run) return;
  const read = window.runsRead.get(caller) ?? new Set();
  window.runsRead.set(caller, read);
  const added = run.items.filter((item) => !read.has(item));
  for (const item of added) read.add(item);
  run.added = [...(run.added ?? []), ...added.map((item) => ({ window, item }))];
}

/** The caller's place in the window, marked as calling now. */
function callerIn(window: Window, name: string, now: number): Caller {
  const caller = window.callers.get(name) ?? { last: now, sent: 0 };
  caller.last = now;
  window.callers.set(name, caller);
  return caller;
}

const ceilingOf = (window: Window) => Math.floor(window.limit * CALLS_CEILING);

/** The reading the last ten minutes' rate counts from, and the time it is read over. */
function rateBase(window: Window, now: number): { base: Reading; over: number } {
  const from = now - RATE_MS;
  const startedAt = window.resetAt - HOUR_MS;
  const first = window.readings.findLast((reading) => reading.at <= from) ??
    window.readings[0] ?? { at: now, used: window.used, rounds: window.rounds };
  // An hour that began within the reach began at no calls, whenever the app first heard of it.
  const base =
    window.hourly && first.at > from && startedAt >= from && startedAt < first.at
      ? { at: startedAt, used: 0, rounds: 0 }
      : first;
  return { base, over: Math.min(RATE_MS, Math.max(RATE_LEAST_MS, now - base.at)) };
}

/** Whether the window is headed to its ceiling: the use so far, and the last ten minutes' rate until the reset. */
function headedPast(window: Window, now: number): boolean {
  const { base, over } = rateBase(window, now);
  const rate = (window.used - base.used) / over;
  const projected = window.used + window.going + rate * (window.resetAt - now);
  return projected >= ceilingOf(window);
}

/**
 * The window a caller past `BULK_READS_LIMIT` waits for before it reads one
 * more finished run or log, the last to end of several. Every count of the
 * sign-in is asked, not the call's own alone: GitHub counts a job's record on
 * one and its log's download on another, so a log refused only at its download
 * would already have spent a call. A read under way on any count goes on.
 */
function bulkHold(
  windows: ReadonlyMap<string, Window>,
  caller: string,
  items: readonly string[],
): Window | undefined {
  const counts = [...windows.values()];
  if (items.every((item) => counts.some((window) => window.runsRead.get(caller)?.has(item))))
    return undefined;
  let held: Window | undefined;
  for (const window of counts) {
    if (bulkWaits(window, caller) && (!held || window.resetAt > held.resetAt)) held = window;
  }
  return held;
}

/**
 * Whether a caller past `BULK_READS_LIMIT` has this window to wait for: once
 * it has used `BULK_CEILING` of what other programs on the account may use,
 * and never before. The captain chose that line alone: an earlier wait, for what
 * everyone else was still to call in the hour, stopped a day's review at
 * about 100 logs an hour.
 */
function bulkWaits(window: Window, caller: string): boolean {
  if ((window.runsRead.get(caller)?.size ?? 0) <= BULK_READS_LIMIT) return false;
  return window.used + window.going >= Math.floor(window.most * BULK_CEILING);
}

/** Why one more finished run or log was not read, and when it can be. */
function bulkRefusal(window: Window, caller: string, place: string): string {
  const back = new Date(window.resetAt).toISOString();
  // i18n-exempt: served to the crewmate as a tool answer
  return `Not sent: you have read ${servedNumber(window.runsRead.get(caller)?.size ?? 0)} finished runs and logs on this count, and ${servedNumber(window.used)} calls to ${place} are used on this sign-in. Past ${servedNumber(Math.floor(window.most * BULK_CEILING))}, the rest is kept for other work. More finished runs and logs can be read at ${back}. Runs and logs you already read, runs you watch or watched, those your change's failed checks ran in and your other calls do not wait for this. Read such a run's log with ${appTool("read_workflow")} by its run and job: a job's own path does not say which run it is in.`;
}

/**
 * How many calls each caller may have sent since the sharing began: the
 * level at which what the callers may still send adds up to what is left
 * under the ceiling. A caller quiet for ten minutes is not counted, so what
 * it leaves unused goes to the others; nobody may send once nothing is left.
 */
function shareOf(window: Window, now: number): number {
  const room = ceilingOf(window) - window.used - window.going;
  if (room < 1) return 0;
  const sent = [...window.callers.values()]
    .filter((caller) => now - caller.last < RATE_MS)
    .map((caller) => caller.sent)
    .sort((a, b) => a - b);
  let level = 0;
  let total = room;
  for (const [index, count] of sent.entries()) {
    // The next caller has already sent past the level, so it takes nothing of what is left.
    if (index > 0 && count >= level) break;
    total += count;
    level = total / (index + 1);
  }
  return level;
}

/** Why a call was not sent, and when calls return. */
function refusal(window: Window, place: string): string {
  // i18n-exempt: served to the crewmate as a tool answer
  const back = `Calls return at ${new Date(window.resetAt).toISOString()}`;
  // i18n-exempt: served to the crewmate as a tool answer
  const used = `Not sent: ${servedNumber(window.used)} of the ${servedNumber(window.limit)} calls ${place} allows this sign-in are used`;
  return ceilingOf(window) - window.used - window.going < 1
    ? // i18n-exempt: served to the crewmate as a tool answer
      `${used}, and the last tenth is kept for starting the project's checks, merges and what the captain clicks. ${back}.`
    : // i18n-exempt: served to the crewmate as a tool answer
      `${used}, and at this pace they run out. The tasks calling share what is left evenly, and you have had your share. ${back}, or sooner if the others call less. Starting the project's checks still works.`;
}

function pathOf(address: string): string {
  try {
    return new URL(address).pathname;
  } catch {
    return address;
  }
}

/**
 * A path with the parts that name one thing starred, so every run, pull
 * request or project shares one shape: a run's jobs are
 * `GET /repos/{*}/{*}/actions/runs/{*}/jobs` on every run of every project.
 */
function shapeOf(method: string, path: string): string {
  const parts = (path.split(/[?#]/)[0] ?? "").split("/").filter(Boolean);
  // GitHub pagination can use a repository id instead of the owner and name.
  const numbered = parts[0] === "repositories" && /^\d+$/.test(parts[1] ?? "");
  const named = numbered ? 1 : parts[0] === "repos" || parts[0] === "repositories" ? 2 : 0;
  const shape = parts
    // Past here only a file's or a branch's own path goes on.
    .slice(0, 7)
    .map((part, index) =>
      (index > 0 && index <= named) || !/^[a-z][a-z_-]*$/.test(part) ? "{*}" : part,
    );
  return `${method.toUpperCase()} /${shape.join("/")}`;
}

/**
 * The run, or the job whose log or record it is, that a raw read's path names
 * on GitHub, GitLab or Bitbucket Cloud. A path that lists runs names none.
 */
export function runReadIn(path: string): { item: string; run?: number } | undefined {
  const [, kind, id] =
    /^\/(?:repos\/[^/]+\/[^/]+|repositories\/\d+)\/actions\/(runs|jobs)\/(\d+)(?:\/(?:jobs|attempts|logs)|\?|$)/.exec(
      path,
    ) ??
    /^\/projects\/[^/]+\/(pipelines|jobs)\/(\d+)(?:\/(?:jobs|trace)|\?|$)/.exec(path) ??
    [];
  if (kind && id)
    return kind === "jobs" ? { item: logItem(id) } : { item: runItem(id), run: Number(id) };
  const [, project, build, step] =
    /^\/repositories\/([^/]+\/[^/]+)\/pipelines\/([^/?]+)(?:\/steps(?:\/([^/?]+))?|\?|$)/.exec(
      path,
    ) ?? [];
  if (!project || !build) return undefined;
  const item = step ? logItem(step, `${project}:${build}`) : runItem(build, project);
  return { item, run: Number(build) };
}

/** Names a run for `RunRead.items`; `within` is where its number is its own, if not the whole host. */
export const runItem = (run: number | string, within = "") => `run:${within}:${run}`;
export const logItem = (job: number | string, within = "") => `log:${within}:${job}`;
