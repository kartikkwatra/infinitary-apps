/**
 * A reworked merge card stays away until it is ready (INF-6241, the
 * captain's words on INF-6224: "ideally, i want it to come back only after
 * the update has been made, new checks passed, and the card content is
 * already updated. even if i go into the card myself half way, i should see
 * checks running accurately reflected on the card"). Each case drives a
 * real CrewSupervisor through the crew harness (tests/helpers/crewHarness.ts)
 * over a project that merges in batches of its own, so the change is a
 * pushed branch with no pull request, as INF-6224's was.
 */

import type { Card } from "@shared/cards";
import { threadWait, threadWaitWords } from "@shared/threadWait";
import { describe, expect, it, vi } from "vitest";
import {
  askedOn,
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  reboot,
  tick,
} from "../../../tests/helpers/crewHarness";
import { HEAD, merges, PUSHED, shown, TITLE } from "../../../tests/helpers/reworkedMergeCard";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import { TIMELINE_CAP } from "../tasks/timelineCompaction";
import { SUPERVISOR_STEER } from "./crewRuntime";

fakeCrewTimersEachTest();

/** Reports, which compaction never folds, past the cap: every other line folds in the write that adds it. */
function longTimeline(tasks: TaskService, taskId: string) {
  for (let index = 0; index <= TIMELINE_CAP; index += 1)
    tasks.turns.recordReport(taskId, { text: `Night reading ${index + 1} of the meter is in.` });
}

/** Every order of one to `longest` of these, repeats included. */
function ordersOf<T>(values: readonly T[], longest: number): T[][] {
  let ending: T[][] = [[]];
  const orders: T[][] = [];
  for (let length = 1; length <= longest; length += 1) {
    ending = ending.flatMap((order) => values.map((value) => [...order, value]));
    orders.push(...ending);
  }
  return orders;
}

/** Counts the rechecks, and ends a run of them that would never end. */
function boundedRechecks(cards: { recheckHeld(reason?: "idle"): void }): () => number {
  const original = cards.recheckHeld.bind(cards);
  let rechecks = 0;
  vi.spyOn(cards, "recheckHeld").mockImplementation((reason) => {
    rechecks += 1;
    if (rechecks > 50) throw new Error("recheckHeld runs in a loop");
    original(reason);
  });
  return () => rechecks;
}

describe("a reworked merge card's return (INF-6241)", () => {
  // INF-6224's record: the captain asked for a change under the merge card;
  // the crewmate answered in the thread, pushed from its shell and ended its
  // turn; the card came back at once on its first version, its strip and
  // Merge reading as ready while the new version's checks ran.
  it("replays INF-6224: stays away through the push and its checks, then returns once at the new version", async () => {
    const at = await shown();
    await at.replyAndAnswer(
      "make it read true at night too",
      "On it: reading the night meter too, then the checks run again.",
    );
    // The crewmate pushes from its shell, which tells the app nothing, and
    // starts the journeys run on the pushed version, which the app watches.
    at.remote.head = PUSHED;
    at.remote.checks = "pending";
    const startedAt = Date.now();
    seedDelivery(at.tasks, at.taskId, {
      runWatches: [
        {
          runId: 42_551_000_001,
          name: "journeys",
          attempt: 1,
          since: startedAt,
          nextAt: startedAt + 24 * 60 * 60_000,
          reading: {
            head: PUSHED,
            url: "https://github.com/octo/meter/actions/runs/42551000001",
            state: "running",
            since: startedAt,
            at: startedAt,
          },
        },
      ],
    });
    await endTurn(at.crewmate, at.taskId);
    await tick();
    // The turn's end read the branch at once and found the push running.
    expect(at.reads).toContain(PUSHED);
    expect(at.tasks.get(at.taskId)?.delivery).toMatchObject({ headSha: PUSHED });
    expect(at.tasks.get(at.taskId)?.delivery?.ciWatch?.head).toBe(PUSHED);
    expect(at.held()).toBe(true);
    // Opened half way, the card offers no Merge on the earlier version and
    // its strip reads the new version's checks as running.
    const halfWay = at.onStage();
    expect(halfWay?.body).toMatch(
      /data-fact="checks" data-level="waiting"[^>]*>.*?<span class="inf-foot-v"><span data-inf-said="[^"]+">running<\/span>/,
    );
    expect(halfWay?.body).toContain(
      `Requested run 42551000001 at ${PUSHED.slice(0, 7)}, which the app watches`,
    );
    expect(merges(halfWay)).toEqual([]);
    expect(halfWay?.body).toContain("A newer version was pushed after this card went up.");
    expect(
      at.tasks
        .timeline(at.taskId)
        .filter((event) => event.kind === "note")
        .map((event) => event.text),
    ).toContain(`Kept the merge card “${TITLE}” from you until its new version's checks end.`);
    // The checks pass and the run finishes: the watches end and wake the
    // crewmate, whose turn still holds the card.
    at.remote.checks = "green";
    seedDelivery(at.tasks, at.taskId, { runWatches: [] });
    await at.minute();
    expect(at.tasks.get(at.taskId)?.delivery?.ciWatch).toBeUndefined();
    expect(at.held()).toBe(true);
    // The crewmate redraws the card at the new version and ends its turn.
    at.publish(2, PUSHED);
    await at.call({
      did: ["Published the story on the branch and read it back."],
      ready: { revision: 2, title: TITLE, head: PUSHED },
    });
    await tick();
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(false);
    const back = at.onStage();
    expect(merges(back)).toHaveLength(1);
    expect(back?.body).toContain("The meter reads true at night too.");
    expect(at.raised().map((event) => event.data)).toEqual([
      expect.anything(),
      expect.objectContaining({ returned: true, heldFor: expect.any(String) }),
    ]);
  });

  // The host answers a read seconds later, never in the same pass, so a
  // recheck can land while the read is out.
  it("waits for a slow read without rechecking in a loop, through a record change", async () => {
    const at = await shown();
    await at.replyAndAnswer("make it read true at night too", "On it.");
    at.remote.head = PUSHED;
    at.remote.checks = "pending";
    at.answerReadsAfter(5_000);
    const original = at.supervisor.cards.recheckHeld.bind(at.supervisor.cards);
    let rechecks = 0;
    vi.spyOn(at.supervisor.cards, "recheckHeld").mockImplementation((reason) => {
      rechecks += 1;
      if (rechecks > 50) throw new Error("recheckHeld runs in a loop");
      original(reason);
    });
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(true);
    expect(at.reads).toEqual([PUSHED]);
    // A record change lands while the read is out.
    at.tasks.note(at.taskId, "An unrelated line on the timeline.", { news: false });
    await tick();
    expect(rechecks).toBeLessThan(10);
    await vi.advanceTimersByTimeAsync(5_000);
    await tick();
    expect(at.tasks.get(at.taskId)?.delivery).toMatchObject({ headSha: PUSHED });
    expect(at.tasks.get(at.taskId)?.delivery?.ciWatch?.head).toBe(PUSHED);
    expect(at.reads).toEqual([PUSHED]);
    expect(rechecks).toBeLessThan(10);
    expect(at.held()).toBe(true);
  });

  // The captain's report of Dec 25, 2026 and #1784: once the lines
  // compaction never folds fill a timeline past its cap, it folded the hold's
  // note in the write that added it, so each recheck wrote it again, 118,000
  // times, and nothing else in the app ran.
  it("notes the hold once on a timeline past the compaction cap", async () => {
    const at = await shown();
    longTimeline(at.tasks, at.taskId);
    const rechecks = boundedRechecks(at.supervisor.cards);
    await at.replyAndAnswer("make it read true at night too", "On it.");
    at.remote.head = PUSHED;
    at.remote.checks = "pending";
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(true);
    expect(at.holdNotes()).toHaveLength(1);
    at.tasks.note(at.taskId, "An unrelated line on the timeline.", { news: false });
    await at.minute();
    expect(at.held()).toBe(true);
    expect(at.holdNotes()).toHaveLength(1);
    expect(rechecks()).toBeLessThan(20);
  });

  // The captain's ask of Dec 25, 2026: "stop a recheck from re-triggering
  // itself without yielding". The rule, whatever writes the record: each turn
  // of the event loop runs at most one recheck of the held cards, so a timer
  // or a socket always gets its turn between two. A bounded check: every
  // order of up to four record changes, each landing in the current turn, in
  // a microtask or in the event loop's next turn, while each recheck itself
  // writes the record, as one whose note never read back would.
  it("runs at most one recheck in each turn of the event loop, whatever writes the record", async () => {
    const at = await shown();
    await at.replyAndAnswer("make it read true at night too", "On it.");
    at.remote.head = PUSHED;
    at.remote.checks = "pending";
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(true);
    const change = () => at.tasks.noteProgress(at.taskId, "Read the night meter.");
    let ran = 0;
    let rewrites = false;
    const original = at.supervisor.cards.recheckHeld.bind(at.supervisor.cards);
    vi.spyOn(at.supervisor.cards, "recheckHeld").mockImplementation((reason) => {
      ran += 1;
      if (ran > 200) throw new Error("recheckHeld runs in a loop");
      original(reason);
      if (rewrites) change();
    });
    const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
    for (const order of ordersOf(["now", "microtask", "next turn"] as const, 4)) {
      rewrites = true;
      for (const when of order) {
        if (when === "now") change();
        else if (when === "microtask") queueMicrotask(change);
        else setImmediate(change);
      }
      const perTurn: number[] = [];
      for (let count = 0; count < 4; count += 1) {
        ran = 0;
        await turn();
        perTurn.push(ran);
      }
      expect(Math.max(...perTurn), `${order.join(", ")}: ${perTurn}`).toBe(1);
      // The last rewrite's recheck still runs, and writes nothing more.
      rewrites = false;
      await turn();
      await turn();
      ran = 0;
      await turn();
      expect(ran, `${order.join(", ")}: settled`).toBe(0);
    }
    expect(at.held()).toBe(true);
    expect(at.holdNotes()).toHaveLength(1);
  });

  // A crewmate may push from a background job that outlives its turn: a
  // read at that turn's end finds the earlier version, and the push lands
  // only when the job ends and wakes it.
  it("stays away while the crewmate's background job runs, then reads the push the job made", async () => {
    const at = await shown();
    await at.replyAndAnswer("make it read true at night too", "On it.");
    at.runJob(true);
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(true);
    expect(at.holdNotes()).toEqual([]);
    const card = at.supervisor.cards.get(at.cardId) as Card;
    const posture = at.supervisor.postures.workPosture(at.tasks.get(at.taskId) as TaskRecord);
    expect(threadWait(card, posture)).toEqual({ on: "rework", checks: false });
    // The shared tick reads the branch while the job still runs: the push
    // has not landed, and that read settles nothing.
    await at.minute();
    expect(at.reads).toContain(HEAD);
    expect(at.held()).toBe(true);
    // The job pushes and ends, and a record change rechecks the card before
    // any later read: the read after the work is owed, and it finds the push.
    at.remote.head = PUSHED;
    at.remote.checks = "pending";
    at.runJob(false);
    at.supervisor.cards.recheckHeld();
    await tick();
    expect(at.tasks.get(at.taskId)?.delivery?.headSha).toBe(PUSHED);
    expect(at.held()).toBe(true);
    expect(at.holdNotes()).toHaveLength(1);
  });

  it("returns at turn end after a reply that pushed nothing, with or without a watch standing", async () => {
    const at = await shown();
    await at.replyAndAnswer("does it read true at night?", "Yes; the night test covers it.");
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.reads).toEqual([HEAD]);
    expect(at.held()).toBe(false);
    expect(merges(at.onStage())).toHaveLength(1);
    expect(at.holdNotes()).toEqual([]);

    // Again with a watch standing on the version the card shows.
    const again = await shown();
    seedDelivery(again.tasks, again.taskId, {
      ciWatch: { head: HEAD, since: Date.now(), nextAt: Date.now() + 60_000, tries: 0 },
    });
    again.remote.checks = "pending";
    await again.replyAndAnswer("does it read true at night?", "Yes; the night test covers it.");
    await endTurn(again.crewmate, again.taskId);
    await tick();
    expect(again.held()).toBe(false);
    expect(again.holdNotes()).toEqual([]);
  });

  it("returns at turn end on a project with no checks or only checks a person starts", async () => {
    for (const checks of ["none", "manual"] as const) {
      const at = await shown();
      await at.replyAndAnswer("rename the flag", "Renamed and pushed.");
      at.remote.head = PUSHED;
      at.remote.checks = checks;
      await endTurn(at.crewmate, at.taskId);
      await tick();
      expect(at.tasks.get(at.taskId)?.delivery?.headSha).toBe(PUSHED);
      expect(at.tasks.get(at.taskId)?.delivery?.ciWatch).toBeUndefined();
      // The push woke the crewmate to bring its card up to date (INF-4031):
      // the card waits for that turn, not for checks no one runs.
      expect(at.held()).toBe(true);
      await endTurn(at.crewmate, at.taskId);
      await tick();
      expect(at.held()).toBe(false);
      // Back behind its change, never offering Merge on the earlier version.
      expect(merges(at.onStage())).toEqual([]);
    }
  });

  it("returns at turn end when the app reads no checks for the project", async () => {
    const at = await shown({ checks: false });
    await at.replyAndAnswer("rename the flag", "Renamed and pushed.");
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(false);
  });

  it("holds nothing on a failed read", async () => {
    const at = await shown();
    at.failReads(true);
    await at.replyAndAnswer("rename the flag", "Renamed and pushed.");
    at.remote.head = PUSHED;
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(false);
  });

  it("returns with failed checks, once, without a crewmate turn when its lane cannot deliver", async () => {
    const at = await shown();
    await at.replyAndAnswer("rename the flag", "Renamed and pushed.");
    at.remote.head = PUSHED;
    at.remote.checks = "pending";
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(true);
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(true);
    // biome-ignore lint/complexity/useLiteralKeys: the ladder is private, and only an element access reaches it
    const ladder = at.supervisor["ladder"];
    const witnesses = ladder.witnesses.bind(ladder);
    // The account is now held. The stand-ins are the lane's two facts: its
    // witness says so, and the checks' wake starts no turn, as a held lane's
    // does not.
    vi.spyOn(ladder, "witnesses").mockImplementation((taskId, now) => ({
      ...witnesses(taskId, now),
      accountHeld: true,
    }));
    vi.spyOn(at.supervisor.steer, "steerInternal").mockResolvedValue(undefined as never);
    at.remote.checks = "red";
    await at.minute();
    expect(at.held()).toBe(false);
    const back = at.onStage();
    expect(merges(back)).toEqual([]);
    expect(at.raised()).toHaveLength(2);
    await at.minute();
    expect(at.raised()).toHaveLength(2);
  });

  it("holds only the merge card: a question the rework raises arrives at once", async () => {
    const at = await shown();
    await at.replyAndAnswer("rename the flag", "Renamed and pushed.");
    at.remote.head = PUSHED;
    at.remote.checks = "pending";
    await at.specs[0]?.onCard?.({
      title: "Which name should the flag take?",
      body: "<p>Two names fit.</p>",
      actions: [
        { id: "short", label: "Short name", default: true },
        { id: "long", label: "Long name" },
      ],
      requiredActions: [],
    });
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(true);
    const question = at.cards().find((entry) => entry.title === "Which name should the flag take?");
    expect(question?.awaiting).toBeUndefined();
  });

  it("keeps a held card held across a restart, then returns it when its checks end", async () => {
    const at = await shown();
    await at.replyAndAnswer("rename the flag", "Renamed and pushed.");
    at.remote.head = PUSHED;
    at.remote.checks = "pending";
    await endTurn(at.crewmate, at.taskId);
    await endTurn(at.crewmate, at.taskId);
    expect(at.held()).toBe(true);
    expect(at.tasks.get(at.taskId)?.activity).toBe("idle");
    expect(at.holdNotes()).toHaveLength(1);
    at.supervisor.disposeAll();
    // The launch opens the task record again, as the app does.
    const tasks = new TaskService({ db: at.db, strict: true });
    at.reopen(tasks);
    const resumed = fakeCrewmate();
    const restarted = reboot(at, async () => resumed, {
      tasks,
      readCheckWatch: at.readCheckWatch,
      checkCi: async () => "green",
    });
    restarted.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
    await tick();
    expect(restarted.cards.get(at.cardId)?.awaiting).toBe("close-out");
    expect(at.holdNotes(tasks)).toHaveLength(1);
    vi.spyOn(restarted.steer, "steerInternal").mockResolvedValue(undefined as never);
    at.remote.checks = "green";
    await vi.advanceTimersByTimeAsync(60_000);
    await restarted.watch.pollCheckWatches(Date.now());
    await tick();
    // The restored card behind its change wakes the crewmate again (INF-4031):
    // the card waits for that turn's end too.
    expect(restarted.cards.get(at.cardId)?.awaiting).toBe("close-out");
    await endTurn(resumed, at.taskId);
    await tick();
    expect(restarted.cards.get(at.cardId)?.awaiting).toBeUndefined();
    expect(at.holdNotes(tasks)).toHaveLength(1);
    restarted.disposeAll();
  });

  it("ends the thread with a waiting line while held", async () => {
    const at = await shown();
    await at.replyAndAnswer("rename the flag", "Renamed and pushed.");
    at.remote.head = PUSHED;
    at.remote.checks = "pending";
    await endTurn(at.crewmate, at.taskId);
    await tick();
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(true);
    const card = at.supervisor.cards.get(at.cardId) as Card;
    const posture = at.supervisor.postures.workPosture(at.tasks.get(at.taskId) as TaskRecord);
    const wait = threadWait(card, posture);
    expect(wait).toEqual({ on: "rework", checks: true });
    expect(threadWaitWords({ on: "rework", checks: true }, "crewmate 1", Date.now())).toBe(
      "Answered. Checks are running on the new version, and this card comes back to you when they finish.",
    );
  });

  // INF-8206: on INF-8100 the idle nudge told the crewmate to answer in the
  // thread while its local tests ran, and the answer returned the card at
  // its old version. With an interim line posted and the rework still going,
  // nobody nudges; once nothing is in flight, the nudge carries the
  // merge-card rule.
  it("never nudges for a thread answer while the merge card's rework is in flight", async () => {
    const at = await shown();
    at.supervisor.cardActions.replyToCard(at.cardId, "why not put it in the three-dot menu?");
    await tick();
    at.specs[0]?.onReply?.({ cardId: at.cardId, text: "Moving it into the menu.", interim: true });
    await tick();
    at.runJob(true);
    await endTurn(at.crewmate, at.taskId);
    await tick();
    const nudged = () =>
      at.crewmate.promptCalls.filter((line) => line.startsWith("The captain wrote under your"));
    /** Fifteen minutes of the idle ladder's passes. */
    const idleFor = async () => {
      for (let minute = 0; minute < 15; minute++) {
        await at.minute();
        at.supervisor.watch.reconcileIdle(Date.now());
        await tick();
      }
    };
    await idleFor();
    expect(nudged()).toEqual([]);
    expect(at.held()).toBe(false);

    at.runJob(false);
    await idleFor();
    expect(nudged()).toHaveLength(1);
    expect(nudged()[0]).toContain(`(${at.cardId})`);
    expect(nudged()[0]).toContain(
      "On your merge card, when their words change the work, do not answer before the revised version is ready",
    );
  });

  // INF-6342's record: the captain replied under the merge card and put it
  // aside; the crewmate posted an interim line, pushed and started a run,
  // then answered naming the reply. While those checks ran, the card came
  // back each time the crewmate's turn ended.
  /** The captain replies, optionally puts the card aside; the crewmate pushes, then answers while checks run. */
  async function answeredWhileChecksRun(aside: boolean) {
    const at = await shown();
    at.supervisor.cardActions.replyToCard(at.cardId, "the chip should read plain Google");
    await tick();
    if (aside) at.supervisor.cards.setMinimized(at.cardId, true);
    at.specs[0]?.onReply?.({ cardId: at.cardId, text: "Changing the chip.", interim: true });
    at.remote.head = PUSHED;
    at.remote.checks = "pending";
    seedDelivery(at.tasks, at.taskId, { runWatches: runningWatch(PUSHED) });
    await endTurn(at.crewmate, at.taskId);
    await tick();
    await at.minute();
    await at.supervisor.steer.steerInternal(
      at.taskId,
      "The captain wrote under your card and you have not answered.",
      SUPERVISOR_STEER,
    );
    await tick();
    at.specs[0]?.onReply?.({
      cardId: at.cardId,
      text: "The chip reads Google; checks are running on that version.",
      answersMessage: askedOn(at.supervisor, at.cardId),
    });
    await tick();
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.tasks.get(at.taskId)?.delivery?.headSha).toBe(PUSHED);
    expect(at.held()).toBe(true);
    return at;
  }

  it("stays aside through the crewmate's answer while the new version's checks run, then returns once", async () => {
    const at = await answeredWhileChecksRun(true);
    expect(at.onStage()?.minimized).toBe(true);
    expect(merges(at.onStage())).toEqual([]);
    at.remote.checks = "green";
    seedDelivery(at.tasks, at.taskId, { runWatches: [] });
    await at.minute();
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.held()).toBe(false);
    expect(at.onStage()?.minimized).toBeUndefined();
    expect(at.raised()).toHaveLength(2);
  });

  // Outside request #1748's plan: past the two-hour bound no watch stands, and the new version's
  // checks still run, so the card still waits for them.
  it("stays aside while the new version's checks run on past their watch's bound", async () => {
    const at = await answeredWhileChecksRun(true);
    const readAt = at.tasks.get(at.taskId)?.delivery?.ciAt ?? 0;
    seedDelivery(at.tasks, at.taskId, {
      runWatches: [],
      checks: {
        headSha: PUSHED,
        items: [{ name: "linux", state: "pending" }],
        absenceDeclared: false,
      },
      ciWatch: undefined,
      ciToldRunning: {
        head: PUSHED,
        since: readAt - 2 * 60 * 60_000,
        at: readAt,
        checks: [{ name: "linux", state: "pending" }],
      },
    });
    await at.minute();
    await endTurn(at.crewmate, at.taskId);
    await tick();
    expect(at.tasks.get(at.taskId)?.delivery?.ciWatch).toBeUndefined();
    expect(at.held()).toBe(true);
    expect(at.onStage()?.minimized).toBe(true);
  });

  it("stays aside across a restart while held, then returns once when its checks end", async () => {
    const at = await answeredWhileChecksRun(true);
    at.supervisor.disposeAll();
    const tasks = new TaskService({ db: at.db, strict: true });
    at.reopen(tasks);
    const resumed = fakeCrewmate();
    const restarted = reboot(at, async () => resumed, {
      tasks,
      readCheckWatch: at.readCheckWatch,
      checkCi: async () => "green",
    });
    restarted.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
    await tick();
    const stage = () => restarted.cards.snapshot().find((entry) => entry.id === at.cardId);
    expect(restarted.cards.get(at.cardId)?.awaiting).toBe("close-out");
    expect(stage()?.minimized).toBe(true);
    vi.spyOn(restarted.steer, "steerInternal").mockResolvedValue(undefined as never);
    at.remote.checks = "green";
    seedDelivery(tasks, at.taskId, { runWatches: [] });
    await vi.advanceTimersByTimeAsync(60_000);
    await restarted.watch.pollCheckWatches(Date.now());
    await tick();
    await endTurn(resumed, at.taskId);
    await tick();
    expect(restarted.cards.get(at.cardId)?.awaiting).toBeUndefined();
    expect(stage()?.minimized).toBeUndefined();
    restarted.disposeAll();
  });

  it("stays aside across each later crewmate turn while the checks still run", async () => {
    const at = await answeredWhileChecksRun(false);
    const returns: number[] = [];
    for (const turn of [1, 2, 3]) {
      at.supervisor.cards.setMinimized(at.cardId, true);
      await at.supervisor.steer.steerInternal(
        at.taskId,
        `New check observations for the pushed branch at ${PUSHED.slice(0, 7)}: phone (pending).`,
        SUPERVISOR_STEER,
      );
      await tick();
      await endTurn(at.crewmate, at.taskId, "The phone jobs are still running.");
      await tick();
      expect(at.held()).toBe(true);
      if (at.onStage()?.minimized !== true) returns.push(turn);
    }
    expect(returns).toEqual([]);
  });
});

/** A watched run on the pushed version, its checks still running. */
function runningWatch(head: string) {
  const startedAt = Date.now();
  return [
    {
      runId: 45_505_472_371,
      name: "phone",
      attempt: 1,
      since: startedAt,
      nextAt: startedAt + 24 * 60 * 60_000,
      reading: {
        head,
        url: "https://github.com/octo/meter/actions/runs/45505472371",
        state: "running" as const,
        since: startedAt,
        at: startedAt,
      },
    },
  ];
}
