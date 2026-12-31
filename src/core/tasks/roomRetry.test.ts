/**
 * INF-13309's audit, finding 3, which the captain chose to build: approved
 * work that cannot start says why, starts again by itself once a missing or
 * full subscription has room, and a hold the captain chose behind another
 * task ends when that task closes. Its card's care list is the rule: only a
 * typed reason retries, a task the captain stopped never starts by itself,
 * and one retry per change in what it lacked.
 */
import { describe, expect, it } from "vitest";
import { HoldsBehind } from "../orchestrator/holdsBehind";
import { noModelHere, noModelThere, SpentStart, startRoomOf } from "../orchestrator/spentStarts";
import { StartFailure } from "../orchestrator/startSettle";
import type { TypedWake } from "../orchestrator/wakes";
import { openInMemoryDatabase } from "../storage/db";
import { type RoomRetryFacts, roomKey, roomRetryDue, type SavedStartNotice } from "./roomRetry";
import { TaskProtocol } from "./taskProtocol";
import { TaskService } from "./taskService";
import { REQUESTED_GO_LINES } from "./taskStarts";

const HERE = "local";
const MINI = "device-mini";
// The words the app saved for the Play setup's failed start on Dec 8 (INF-10737's timeline).
const NO_SUBSCRIPTION =
  "Kun’s Mac mini has no subscription of its own that can take this task now. Sign it in to one in Settings → Intelligence.";
const OPUS = "anthropic-claude/claude-opus-5-5";
const SOL = "openai-codex/gpt-6.2-sol";

describe("the retry rule, every case (bounded check)", () => {
  const failedLine = { actor: "host" as const, data: { startNotice: { reason: "x" } } };
  const stopLines = {
    "the failure's own": failedLine,
    "the captain's stop": { actor: "firstmate" as const, data: { captainStop: true } },
    "the captain's queue": { actor: "captain" as const, data: { startPolicy: "when-ready" } },
    "the app's retry": { actor: "host" as const, data: { roomRetry: { device: MINI, key: "k" } } },
    none: undefined,
  };
  const notices: Record<string, SavedStartNotice | undefined> = {
    "room on this computer": { reason: "x", room: { device: MINI } },
    "room tried on Opus": { reason: "x", room: { device: MINI, tried: roomKey(OPUS, undefined) } },
    "spent until a reset": { reason: "x", room: { device: MINI, resets: 5 } },
    "spent, tried at that reset": {
      reason: "x",
      room: { device: MINI, resets: 5, tried: roomKey(OPUS, 5) },
    },
    "room on another computer": { reason: "x", room: { device: HERE } },
    "an untyped reason": { reason: "x" },
    none: undefined,
  };
  it("starts a task again only on a typed room, its own failure line, a go, no start under way, and a room it has not tried", () => {
    let cases = 0;
    let due = 0;
    for (const status of ["open", "active", "done"] as const)
      for (const kind of ["work", "operation"] as const)
        for (const startPolicy of ["on-request", "when-ready"] as const)
          for (const [noticeName, notice] of Object.entries(notices))
            for (const [lineName, stopLine] of Object.entries(stopLines))
              for (const hadGo of [true, false])
                for (const starting of [true, false])
                  for (const model of [OPUS, SOL, undefined]) {
                    const facts: RoomRetryFacts = {
                      record: {
                        status,
                        kind,
                        startPolicy,
                        startNotice: notice ? JSON.stringify(notice) : null,
                      },
                      device: MINI,
                      stopLine,
                      hadGo,
                      starting,
                      model,
                    };
                    const room = notice?.room;
                    const expected =
                      status === "open" &&
                      kind === "work" &&
                      startPolicy === "on-request" &&
                      room?.device === MINI &&
                      lineName === "the failure's own" &&
                      hadGo &&
                      !starting &&
                      model !== undefined &&
                      `${model}|${room.resets ?? ""}` !== room.tried
                        ? `${model}|${room.resets ?? ""}`
                        : undefined;
                    expect(roomRetryDue(facts), `${noticeName}, ${lineName}, ${model}`).toBe(
                      expected,
                    );
                    cases += 1;
                    if (expected) due += 1;
                  }
    expect(cases).toBe(3 * 2 * 2 * 7 * 5 * 2 * 2 * 3);
    // On its own failure line, with a go and nothing starting: four typed rooms on this
    // computer, each with two models, less the two a room already tried.
    expect(due).toBe(6);
  });
});

describe("the typed room a failed start lacked", () => {
  // A route that chose nothing with no allowance spent: the computer holds no sign-in that can take it.
  const empty = { bucket: "high" as const, unserveable: true as const, rule: "R1a" as const };
  it("reads a missing subscription here or there, and a spent allowance with its reset", () => {
    expect(startRoomOf(noModelHere(empty))).toEqual({ device: "local" });
    const there = noModelThere(empty, MINI, "Kun’s Mac mini");
    expect(there.message).toBe(NO_SUBSCRIPTION);
    expect(startRoomOf(there)).toEqual({ device: MINI });
    expect(startRoomOf(new StartFailure("x", { cause: there }))).toEqual({ device: MINI });
    const spent = new SpentStart({
      deviceId: MINI,
      who: "Kun’s Mac mini",
      where: "Kun’s Mac mini",
      bucket: "high",
      spent: {
        providers: ["anthropic-claude"],
        room: [],
        withRoom: [],
        resetsAt: 1_800_000_500_000,
      },
    } as ConstructorParameters<typeof SpentStart>[0]);
    expect(startRoomOf(spent)).toEqual({ device: MINI, resets: 1_800_000_500_000 });
  });
  it("reads no room for any other reason", () => {
    expect(startRoomOf(new Error("its working copy could not be made"))).toBeUndefined();
    expect(startRoomOf(new StartFailure("the lab lost its computer twice"))).toBeUndefined();
  });
});

function fixture() {
  const db = openInMemoryDatabase();
  let at = 1_800_000_000_000;
  const tasks = new TaskService({ db, repos: { get: () => undefined }, now: () => at });
  const protocol = new TaskProtocol({
    tasks,
    repos: { get: () => undefined },
    cards: { listOpen: () => [], snapshot: () => [] },
    broadcastEvent: () => {},
    emit: () => {},
  });
  const tick = () => {
    at += 60_000;
  };
  /** A task the first mate started, whose start failed for want of a subscription on the Mac mini. */
  const failed = (
    id: string,
    room: { device: string; resets?: number } | null = { device: MINI },
  ) => {
    if (!tasks.get(id)) {
      tasks.create({ id, title: id, prompt: "", repoId: null, startPolicy: "on-request" });
      tasks.starts.recordGo(id, "firstmate", REQUESTED_GO_LINES.firstmate, false);
    }
    tick();
    tasks.starts.beginStartAttempt(id);
    tasks.starts.returnStart(id, {
      kind: "failed",
      reason: NO_SUBSCRIPTION,
      ...(room ? { room } : {}),
    });
    tick();
  };
  return {
    db,
    tasks,
    protocol,
    tick,
    failed,
    dispose: () => {
      protocol.dispose();
      db.close();
    },
  };
}

describe("a failed start's wait line", () => {
  it("names the reason in place of the first mate's go, and says it starts again by itself", () => {
    const f = fixture();
    try {
      f.failed("play");
      expect(f.protocol.detail("play").queueWait?.line.split("\u2003")[0]).toBe(
        `Could not start. ${NO_SUBSCRIPTION} It starts again by itself once a subscription there has room.`,
      );
      // The record's notice reads the same typed room (`recordStartOf`).
      expect(f.protocol.detail("play").startNotice).toEqual({
        reason: NO_SUBSCRIPTION,
        retries: true,
      });
      f.failed("other", null);
      expect(f.protocol.detail("other").queueWait?.line.split("\u2003")[0]).toBe(
        `Could not start. ${NO_SUBSCRIPTION}`,
      );
      expect(f.protocol.detail("other").startNotice).toEqual({ reason: NO_SUBSCRIPTION });
    } finally {
      f.dispose();
    }
  });

  // The plan's care list: "A task you stopped never starts by itself", so its words promise no start either.
  it("promises no start by itself once the captain stopped it", () => {
    const f = fixture();
    try {
      f.failed("stopped");
      f.tasks.starts.declareCaptainStop("stopped", "firstmate");
      expect(f.protocol.detail("stopped").queueWait?.line.split("\u2003")[0]).toBe(
        `Could not start. ${NO_SUBSCRIPTION}`,
      );
      expect(f.protocol.detail("stopped").startNotice).toEqual({ reason: NO_SUBSCRIPTION });
    } finally {
      f.dispose();
    }
  });
});

describe("a failed start starts again once its computer has room", () => {
  it("queues it once on the room that came, and not again on the same room after it fails again", () => {
    const f = fixture();
    try {
      f.failed("play");
      expect(f.tasks.starts.retryForRoom("play", MINI, undefined)).toBe(false);
      expect(f.tasks.starts.retryForRoom("play", HERE, OPUS)).toBe(false);
      expect(f.tasks.starts.retryForRoom("play", MINI, OPUS)).toBe(true);
      const queued = f.tasks.get("play");
      expect(queued?.startPolicy).toBe("when-ready");
      expect(queued?.startNotice).toBeNull();
      expect(f.tasks.timeline("play").at(-1)?.text).toBe(
        "Starting again by itself: a subscription where it runs has room now",
      );
      // The retry's start fails for the same room: the same reading starts nothing more.
      f.failed("play");
      expect(f.tasks.starts.retryForRoom("play", MINI, OPUS)).toBe(false);
      // A first mate's start_now that fails the same way keeps what was tried.
      f.failed("play");
      expect(f.tasks.starts.retryForRoom("play", MINI, OPUS)).toBe(false);
      // Another model with room there is a change in what it lacked.
      expect(f.tasks.starts.retryForRoom("play", MINI, SOL)).toBe(true);
    } finally {
      f.dispose();
    }
  });

  it("starts a spent allowance's task again at a later reset on the same model", () => {
    const f = fixture();
    try {
      f.failed("spent", { device: MINI, resets: 1_800_000_500_000 });
      expect(f.tasks.starts.retryForRoom("spent", MINI, OPUS)).toBe(true);
      f.failed("spent", { device: MINI, resets: 1_800_000_500_000 });
      expect(f.tasks.starts.retryForRoom("spent", MINI, OPUS)).toBe(false);
      f.failed("spent", { device: MINI, resets: 1_800_090_000_000 });
      expect(f.tasks.starts.retryForRoom("spent", MINI, OPUS)).toBe(true);
    } finally {
      f.dispose();
    }
  });

  it("never starts a task the captain stopped, one with no go, or one whose failure named no room", () => {
    const f = fixture();
    try {
      f.failed("stopped");
      expect(f.tasks.starts.declareCaptainStop("stopped", "firstmate")).toEqual({
        ok: true,
        changed: true,
      });
      expect(f.tasks.starts.retryForRoom("stopped", MINI, OPUS)).toBe(false);
      expect(f.tasks.get("stopped")?.startPolicy).toBe("on-request");

      f.tasks.create({
        id: "nogo",
        title: "nogo",
        prompt: "",
        repoId: null,
        startPolicy: "on-request",
      });
      f.tasks.starts.returnStart("nogo", {
        kind: "failed",
        reason: NO_SUBSCRIPTION,
        room: { device: MINI },
      });
      expect(f.tasks.starts.retryForRoom("nogo", MINI, OPUS)).toBe(false);

      f.failed("untyped", null);
      expect(f.tasks.starts.retryForRoom("untyped", MINI, OPUS)).toBe(false);
    } finally {
      f.dispose();
    }
  });
});

describe("a hold behind another task", () => {
  const watched = (f: ReturnType<typeof fixture>) => {
    const wakes: TypedWake[] = [];
    const holds = new HoldsBehind({
      tasks: f.tasks,
      savedPlans: () => new Set(),
      notify: (wake) => wakes.push(wake),
    });
    return { wakes, holds };
  };
  const held = (f: ReturnType<typeof fixture>) => {
    for (const id of ["gate", "axi"])
      f.tasks.create({ id, title: id, prompt: "", repoId: null, startPolicy: "on-request" });
    f.tasks.graph.link("gate", "axi", "blocks", "firstmate");
    f.tick();
    f.tasks.starts.declareCaptainStop("axi", "firstmate");
    f.tick();
  };

  it("ends when the task it waits on closes, and the first mate hears it once", () => {
    const f = fixture();
    try {
      held(f);
      const { wakes, holds } = watched(f);
      holds.settle(["gate"]);
      expect(wakes).toEqual([]);
      f.tasks.close("gate", { status: "done", reason: "merged", actor: "host" });
      holds.settle(["gate"]);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]?.facts).toEqual({
        kind: "captain-hold-ended",
        task: { id: "axi", key: f.tasks.get("axi")?.key, title: "axi" },
        behind: [{ id: "gate", key: f.tasks.get("gate")?.key, title: "gate", closed: "merged" }],
      });
      const axi = f.tasks.get("axi");
      expect(axi && f.tasks.starts.stoppedByCaptain(axi)).toBe(false);
      expect(axi?.startPolicy).toBe("on-request");
      // Ended once: a later settle, such as the next launch's, tells nothing more.
      holds.settle();
      expect(wakes).toHaveLength(1);
    } finally {
      f.dispose();
    }
  });

  it("stands while another task it waits on is open, and for a stop made after the work closed", () => {
    const f = fixture();
    try {
      held(f);
      f.tasks.create({
        id: "rerun",
        title: "rerun",
        prompt: "",
        repoId: null,
        startPolicy: "on-request",
      });
      f.tasks.graph.link("rerun", "axi", "blocks", "firstmate");
      const { wakes, holds } = watched(f);
      f.tasks.close("gate", { status: "done", reason: "merged", actor: "host" });
      holds.settle(["gate"]);
      expect(wakes).toEqual([]);

      f.tasks.create({
        id: "later",
        title: "later",
        prompt: "",
        repoId: null,
        startPolicy: "on-request",
      });
      f.tasks.graph.link("rerun", "later", "blocks", "firstmate");
      f.tick();
      f.tasks.close("rerun", { status: "done", reason: "merged", actor: "host" });
      f.tick();
      f.tasks.starts.declareCaptainStop("later", "firstmate");
      holds.settle();
      expect(wakes.map((wake) => (wake.facts as { task: { id: string } }).task.id)).toEqual([
        "axi",
      ]);
      const later = f.tasks.get("later");
      expect(later && f.tasks.starts.stoppedByCaptain(later)).toBe(true);
    } finally {
      f.dispose();
    }
  });
});
