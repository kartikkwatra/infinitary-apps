/**
 * A spent or paused account stops the crew work already on it (outside
 * issues #2612 and #2372; docs/quota.md, "An account that takes no turn").
 *
 * The rule, in plain words: a crewmate has a turn running exactly while its
 * account is not paused and, with Keep going on credits off, neither the
 * account's allowance nor its own model's is used up; each time that stops
 * being so, its turn stops once at a safe point, and it carries on by itself
 * once it is so again.
 *
 * A bounded check: every order of up to three of the events below, for a
 * crewmate on the model that has a limit of its own and for one on another
 * model, on the real crew supervisor, account rule and allowance reader. The
 * readings are Claude's own usage answer (`tests/fixtures/quota-credits`)
 * with its two limits filled or not; the account's two switches and the
 * model session are stand-ins. The expected answer comes from the events.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { QuotaSnapshotView } from "@shared/quota";
import { describe, expect, it, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  reportTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { deferred } from "../../../tests/helpers/deferred";
import { wakesThroughInbox } from "../../../tests/helpers/idleLadderHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { crewAccountStop } from "../quota/accountStops";
import { parseClaudeUsage } from "../quota/providers/claude";
import type { AccountHeldNews, AccountServeability } from "./idleAccountHolds";

fakeCrewTimersEachTest();

const ACCOUNT = "acct_claude";
const FABLE = "claude-fable-5-2";
const OPUS = "claude-opus-5-5";
const READ_AT = Date.parse("2026-11-13T22:10:17Z");
const WEEK = 7 * 24 * 60 * 60_000;
/** Both limits' reset in the fixture. */
const RESET = Date.parse("2026-11-17T20:59:59Z");

type Limit = { percent: number; resets_at: string; kind: string };
const answer = JSON.parse(
  readFileSync(join(__dirname, "../../../tests/fixtures/quota-credits/claude-usage.json"), "utf8"),
) as { limits: Limit[] };

const EVENTS = [
  "pause",
  "pause ends",
  "switch on",
  "switch off",
  "allowance used up",
  "Fable's limit used up",
  "allowance read with room",
  "the reading goes stale",
  "reset passes",
] as const;
type Event = (typeof EVENTS)[number];

/** The account as Settings and Claude's answers leave it. */
class Account {
  enabled = true;
  on = false;
  whole = false;
  fable = false;
  stale = false;
  resetsAt = RESET;

  apply(event: Event): void {
    if (event === "pause") this.enabled = false;
    if (event === "pause ends") this.enabled = true;
    if (event === "switch on") this.on = true;
    if (event === "switch off") this.on = false;
    if (event === "allowance used up") this.read(true, this.fable);
    if (event === "Fable's limit used up") this.read(this.whole, true);
    if (event === "allowance read with room") this.read(false, false);
    if (event === "the reading goes stale") this.stale = true;
    if (event === "reset passes") {
      vi.setSystemTime(this.resetsAt + 1_000);
      this.whole = false;
      this.fable = false;
    }
  }

  private read(whole: boolean, fable: boolean): void {
    this.whole = whole;
    this.fable = fable;
    this.stale = false;
    if (Date.now() >= this.resetsAt) this.resetsAt += WEEK;
  }

  /** What the rule says, from the events alone. */
  stops(model: string): boolean {
    return !this.enabled || (!this.on && (this.whole || (this.fable && model === FABLE)));
  }

  /** The newest reading, which a reset alone does not refresh. */
  private last: { whole: boolean; fable: boolean } | undefined;

  snapshot(): QuotaSnapshotView {
    if (Date.now() < this.resetsAt) this.last = { whole: this.whole, fable: this.fable };
    const { whole, fable } = this.last ?? this;
    const limits = answer.limits.map((limit) => ({
      ...limit,
      percent: (limit.kind === "weekly_all" ? whole : fable) ? 100 : limit.percent,
      resets_at: new Date(this.resetsAt).toISOString(),
    }));
    return {
      fetchedAt: READ_AT,
      providers: [
        {
          provider: "claude",
          label: "Claude",
          accountId: ACCOUNT,
          status: "ok",
          stale: this.stale,
          ...parseClaudeUsage({ ...answer, limits }, READ_AT),
        },
      ],
    } as QuotaSnapshotView;
  }

  serveability(): AccountServeability {
    return {
      cutOff: () => undefined,
      stop: (id, model) =>
        crewAccountStop(
          { id, enabled: this.enabled, keepGoingOnCredits: this.on },
          this.snapshot(),
          Date.now(),
          model,
        ),
      providerName: () => "Claude",
    };
  }
}

/** A crewmate whose turn runs until it is asked to stop, and then ends as a session does once its call returned. */
function workingCrewmate(
  model: string,
  more: Parameters<typeof fakeCrewmate>[0] = {},
): FakeCrewmate & { stops: number } {
  const crewmate = Object.assign(
    fakeCrewmate({ ...more, model: { provider: "anthropic-claude", id: model } }),
    { stops: 0 },
  );
  crewmate.stopSafely = async () => {
    crewmate.stops += 1;
    queueMicrotask(() => crewmate.finishPrompt());
    return "stopped";
  };
  return crewmate;
}

async function working(
  model: string,
  {
    installing,
    ...more
  }: Parameters<typeof setup>[1] & {
    /** The first turn's dependency install, when the case holds it open. */
    installing?: Promise<{ outcome: "skipped" }>;
  } = {},
) {
  vi.setSystemTime(READ_AT);
  const account = new Account();
  const crewmate = workingCrewmate(model);
  const news: AccountHeldNews[] = [];
  // The hold's end is told from the wake that told of its start, so wakes go through the inbox.
  const h = wakesThroughInbox(
    setup(crewmate, {
      ...more,
      accounts: {
        selectForSpawn: () => ACCOUNT,
        reselectForResume: (_taskId, accountId) => ({
          ...(accountId ? { accountId } : {}),
          changed: false,
        }),
        labelOf: () => "Personal",
      },
      routedModel: { provider: "anthropic-claude", id: model },
      serveability: account.serveability(),
      accountHeld: (held) => news.push(held),
    }),
  );
  if (installing) vi.mocked(h.workspace.installDependencies).mockReturnValue(installing);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Rewrite the importer",
    intent: intentOf("rewrite the importer"),
  });
  await tick();
  const does = async (event: Event) => {
    account.apply(event);
    h.supervisor.reconcileCutOffs();
    await tick();
  };
  return { ...h, taskId, account, crewmate, news, does };
}

type Working = Awaited<ReturnType<typeof working>>;
const runs = (h: Working) => h.supervisor.facts.turnStartedAt(h.taskId) !== null;

function orders(length: number): Event[][] {
  if (length === 0) return [[]];
  return orders(length - 1).flatMap((order) => EVENTS.map((event) => [...order, event]));
}
const ORDERS = [1, 2, 3].flatMap(orders);

describe("a crewmate's turn on an account that is spent or paused", () => {
  it.each([FABLE, OPUS].flatMap((model) => EVENTS.map((first) => ({ model, first }))))(
    "runs exactly while the account takes it: $model, from $first",
    async ({ model, first }) => {
      const mine = ORDERS.filter((order) => order[0] === first);
      expect(mine).toHaveLength(1 + EVENTS.length + EVENTS.length ** 2);
      for (const order of mine) {
        const h = await working(model);
        expect(runs(h)).toBe(true);
        let stops = 0;
        let turns = 1;
        let stopped = false;
        for (const event of order) {
          await h.does(event);
          const now = h.account.stops(model);
          if (now && !stopped) stops += 1;
          if (!now && stopped) turns += 1;
          stopped = now;
          expect({
            order,
            event,
            runs: runs(h),
            held: h.supervisor.facts.laneHeld(h.taskId),
            stops: h.crewmate.stops,
            turns: h.crewmate.promptCalls.length,
          }).toEqual({ order, event, runs: !now, held: now, stops, turns });
        }
        await h.supervisor.disposeAll();
        await freeSpentMemory();
      }
    },
    30_000,
  );
});

describe("what waits on the account", () => {
  it("says once that the allowance is used up, keeps a message, and carries the turn on at the reset", async () => {
    const h = await working(FABLE);
    await h.does("allowance used up");
    expect(await h.supervisor.steer.steerCrewmate(h.taskId, "and the tests")).toBe("recorded-held");
    h.supervisor.reconcileCutOffs();
    await tick();
    expect(h.news).toEqual([
      {
        account: ACCOUNT,
        provider: "Claude",
        hold: expect.objectContaining({ class: "no_headroom", resetsAt: RESET }),
        unrefused: true,
      },
    ]);
    expect(h.crewmate.promptCalls).toHaveLength(1);

    await h.does("reset passes");
    expect(h.crewmate.promptCalls).toHaveLength(2);
    expect(h.crewmate.promptCalls[1]).toContain(
      "Your last turn stopped at a safe point because its account was paused or had used up its allowance",
    );
    expect(h.crewmate.promptCalls[1]).toContain("and the tests");
    await h.supervisor.disposeAll();
  });

  it("names a pause as a pause, to the first mate and on the kept message", async () => {
    const h = await working(OPUS);
    await h.does("pause");
    expect(h.supervisor.facts.laneHold(h.taskId)).toEqual({ kind: "account", paused: true });
    expect(
      h.ops.filter((line) => line.includes("The captain paused the Claude account")),
    ).toHaveLength(1);
    await h.supervisor.disposeAll();
  });

  it("still holds after a restart, and tells the first mate nothing a second time", async () => {
    const h = await working(OPUS);
    await h.does("allowance used up");
    await h.supervisor.disposeAll();
    vi.setSystemTime(Date.now() + 60_000);
    const ops: string[] = [];
    const open = vi.fn(async () => h.crewmate);
    const fresh = reboot({ paths: h.paths, db: h.db, workspace: h.workspace }, open, {
      serveability: h.account.serveability(),
      recordSort: (input) => input.effect?.(),
    });
    wakesThroughInbox({ supervisor: fresh, inbox: h.inbox, ops });
    fresh.reconcileCutOffs();
    await fresh.watch.sweepInbox(Date.now());
    await tick();
    expect(fresh.facts.laneHeld(h.taskId)).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(ops).toEqual([]);
    await fresh.disposeAll();
  });
});

// The careful review of #2612's fix: a turn is prepared for minutes before its
// prompt goes out, and an account that stops meanwhile has no request to stop.
describe("a turn still being prepared when its account stops", () => {
  it.each(["pause", "allowance used up"] as const)(
    "sends no first prompt after an install the account stopped during (%s), and sends the brief once it is over",
    async (event) => {
      const install = deferred<{ outcome: "skipped" }>();
      const h = await working(OPUS, { installing: install.promise });
      expect(h.workspace.installDependencies).toHaveBeenCalled();
      await h.does(event);
      install.resolve({ outcome: "skipped" });
      await tick();
      expect(h.crewmate.promptCalls).toEqual([]);
      expect(h.inbox.inFlight(h.taskId)).toEqual([]);
      expect(h.supervisor.facts.laneHeld(h.taskId)).toBe(true);

      await h.does(event === "pause" ? "pause ends" : "reset passes");
      expect(h.crewmate.promptCalls).toHaveLength(1);
      expect(h.crewmate.promptCalls[0]).toContain("rewrite the importer");
      expect(h.crewmate.promptCalls[0]).not.toContain("Your last turn stopped at a safe point");
      await h.supervisor.disposeAll();
    },
  );

  it("sends a review nothing after a refresh the account was paused during, and its words once it is over", async () => {
    const HEAD = "0123456789abcdef0123456789abcdef01234567";
    const reviewer = workingCrewmate(OPUS);
    const h = await working(OPUS, { crewmates: [reviewer] });
    await reportTurn(h.crewmate, h.taskId, "The importer is committed.");
    vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
    const { taskId: reviewId } = await h.supervisor.intake.commission({
      title: "Review the importer",
      intent: intentOf("rewrite the importer"),
      shape: { review_of: h.taskId },
    });
    await tick();
    expect(reviewer.promptCalls).toHaveLength(1);
    reviewer.finishPrompt();
    await tick();
    const before = reviewer.promptCalls.length;

    const head = deferred<string>();
    vi.mocked(h.workspace.branchHead).mockReturnValue(head.promise);
    const words = "Read the queue flush again";
    const sent = h.supervisor.steer.steerCrewmate(reviewId, words);
    await tick();
    expect(h.supervisor.facts.turnStartedAt(reviewId)).not.toBeNull();
    await h.does("pause");
    head.resolve(HEAD);
    await sent;
    await tick();
    expect(reviewer.promptCalls).toHaveLength(before);
    expect(h.inbox.inFlight(reviewId)).toEqual([]);

    await h.does("pause ends");
    expect(reviewer.promptCalls).toHaveLength(before + 1);
    expect(reviewer.promptCalls.at(-1)).toContain(words);
    expect(reviewer.promptCalls.at(-1)).not.toContain("Your last turn stopped at a safe point");
    await h.supervisor.disposeAll();
  });

  it("starts no fresh conversation's turn on a paused account, and carries the work on once it is over", async () => {
    const fresh = workingCrewmate(OPUS, {
      sessionId: "s2",
      resume: { backend: "pi", sessionFile: "/tmp/s2.jsonl" },
    });
    const h = await working(OPUS, { crewmates: [fresh] });
    // Paused as the turn overflows, before the pass that would have stopped it.
    h.account.apply("pause");
    h.crewmate.emit({
      type: "turn_failed",
      taskId: h.taskId,
      error: "This request exceeds the context window.",
      contextOverflow: true,
    });
    h.crewmate.emit({ type: "turn_end", taskId: h.taskId });
    h.crewmate.finishPrompt();
    await tick();
    h.supervisor.reconcileCutOffs();
    await tick();
    expect(fresh.promptCalls).toEqual([]);

    await h.does("pause ends");
    expect(fresh.promptCalls).toHaveLength(1);
    expect(fresh.promptCalls[0]).toContain("rewrite the importer");
    await h.supervisor.disposeAll();
  });
});
