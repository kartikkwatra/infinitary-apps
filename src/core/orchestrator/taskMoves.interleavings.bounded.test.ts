import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { offeringKey } from "@shared/modelSlots";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { devicePlace } from "@shared/signIns";
import { placedTaskFolders } from "@shared/work";
import { expect, it } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  reboot,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { deferred } from "../../../tests/helpers/deferred";
import type { CrewMachines } from "../placed/crewMachines";
import { accountKeyOn } from "../placed/placedAccounts";
import type { ServedPool } from "../routing/computerPool";
import type { SessionFactory } from "../session/session";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";

// Intent: the approved whole-move check (INF-15289; docs/helper.md, “Moving a started task”).
// A started task has exactly one computer that may run its turns and at most one open conversation.
// No pack, working copy, branch or task folder is removed before its replacement is verified and committed.
// A move lands, stays with a reason, or is called off exactly once; the crewmate hears the ending once and the first mate at most once.
// Restarting the app or either computer at any step reaches one of those endings.
// Nothing left by an earlier stay is later read as the task's current state.

fakeCrewTimersEachTest();

const SOURCE = "source-mac";
const DESTINATION = "destination-mac";
const TASK = "meter-units";
const BRANCH = "inf/meter-units";
const HEAD = "383bd2ef035efca835177f7e0a3863aeec7643aa";
const MODEL = { provider: "fm-mock", id: "mock-1" };
const NEXT_MODEL = { ...MODEL, id: "mock-2" };
const REFUSAL = "the destination ran out of disk space while restoring the index";

function world() {
  const copied = deferred<void>();
  const deliverCopy = deferred<void>();
  const packing = deferred<void>();
  const deliverPack = deferred<void>();
  const ready = new Set([SOURCE, DESTINATION]);
  const conversations: { computer: string; client: ReturnType<typeof fakeCrewmate> }[] = [];
  const removals: { computer: string; owner: string; verified: boolean }[] = [];
  let verified = false;
  let failLanding = false;
  let packPath = "";
  function open(computer: string) {
    const id = `${computer}-${conversations.length}`;
    const client = fakeCrewmate({
      sessionId: id,
      resume: { backend: "pi", sessionFile: `${id}.jsonl` },
    });
    conversations.push({ computer, client });
    return client;
  }
  const pool: ServedPool = {
    available: [MODEL],
    catalog: [],
    note: "Account on this computer",
    accounts: new Map([[MODEL.provider, "meter-account"]]),
    modelAccounts: new Map([[offeringKey(MODEL), "meter-account"]]),
    passingOver: () => pool,
    servesNow: () => true,
  };
  const devices = [
    { id: SOURCE, name: "Source Mac" },
    { id: DESTINATION, name: "Destination Mac" },
  ];
  const machines: CrewMachines = {
    computers: () => devices.map(({ id }) => id),
    ready: (id) => ready.has(id),
    takesMoves: () => true,
    nameOf: (id) => (id === SOURCE ? "Source Mac" : "Destination Mac"),
    placeOf: (id) => devicePlace(devices, id),
    folders: (id, task) => placedTaskFolders(join(h.paths.crewmatesDir, id), task),
    factories: (id) => ({
      pi: {
        backend: "pi",
        open: async () => open(id),
        controlProfile: local.controlProfile,
      } satisfies SessionFactory,
    }),
    served: async () => pool,
    servingAccount: () => undefined,
    accountOf: () => undefined,
    signInsOf: async () => null,
    cutOffOf: () => undefined,
    signInWait: () => undefined,
    knows: () => false,
    install: async () => ({ outcome: "skipped" }),
    prepare: async () => {
      throw new Error("the fixture starts with an existing working copy");
    },
    revision: async () => {
      throw new Error("the move does not read a review revision");
    },
    workStatus: async () => null,
    checkedOut: async () => null,
    bringBranchHome: async () => HEAD,
    accountPlace: () => undefined,
    homeCopy: async () => ({ head: HEAD, branch: BRANCH, repoDir: project.path, at: Date.now() }),
    moveOut: async (_computer, _task, _attempt, pack) => {
      packPath = pack;
      packing.resolve();
      await deliverPack.promise;
      writeFileSync(pack, "working copy in transit");
      return { head: HEAD, branch: BRANCH, repoDir: project.path };
    },
    moveIn: async (_computer, _task, _attempt, input) => {
      expect(existsSync(input.pack)).toBe(true);
      copied.resolve();
      await deliverCopy.promise;
      if (failLanding) throw new Error(REFUSAL);
      verified = true;
      return { cwd: join(h.paths.crewmatesDir, DESTINATION, TASK, "work"), branch: BRANCH };
    },
    retireMoved: async (computer) => {
      removals.push({ computer, owner: owner(), verified });
    },
  };
  const local = fakeCrewmate();
  const h = setup(local, {
    machines,
    routedModel: MODEL,
    movePick: () => NEXT_MODEL,
  });
  const project = seedProject(h.db, {
    id: "meter",
    name: "Meter",
    path: join(h.paths.fleetDir, "meter"),
    setupKind: "init",
  });
  // The project's folder is on this computer, as a move home's landing rehearsal reads it.
  mkdirSync(project.path, { recursive: true });
  seedTask(h.tasks, {
    id: TASK,
    title: "Correct the meter units",
    status: "completed",
    repoId: project.id,
    repoDir: project.path,
    deviceId: SOURCE,
    branch: BRANCH,
    sessionFile: "source-before.jsonl",
    model: MODEL,
  });
  const record = () => {
    const task = h.tasks.get(TASK);
    if (!task) throw new Error("the started task is missing");
    return task;
  };
  const owner = () => record().deviceId ?? RUNS_ON_THIS_MAC;
  const phase = () => record().shape?.computer_move?.phase;
  const notices = () => {
    const pending = h.inbox
      .allFor(TASK)
      .flatMap((row) => (row.facts?.kind === "computer-move-ended" ? [row.facts] : []));
    const turns = [local, ...conversations.map(({ client }) => client)].flatMap(
      ({ promptCalls }) => promptCalls,
    );
    return { pending, turns };
  };
  const live = () =>
    conversations.filter(({ client }) => !client.disposed).map(({ computer }) => computer);
  async function drain(supervisor = h.supervisor) {
    while (true) {
      const work = [...supervisor.moves.operations()];
      if (work.length === 0) break;
      await Promise.all(work);
    }
  }
  async function close(supervisor = h.supervisor) {
    deliverPack.resolve();
    deliverCopy.resolve();
    await drain(supervisor);
    for (const { client } of conversations) client.finishPrompt();
    local.finishPrompt();
    await supervisor.disposeAll();
  }
  return {
    h,
    ready,
    latestClient: () => conversations.at(-1)?.client,
    copied,
    deliverCopy,
    packing,
    deliverPack,
    removals,
    record,
    owner,
    phase,
    live,
    notices,
    packExists: () => existsSync(packPath),
    failLanding: () => {
      failLanding = true;
    },
    relaunch: () => reboot(h, async () => local, { machines }),
    drain,
    close,
  };
}

const actors = [
  "turn",
  "stream ended",
  "allowance ran out",
  "model switch",
  "line wake",
  "second move",
  "cancel",
  "source drops",
  "destination drops",
] as const;
type Actor = (typeof actors)[number];

async function interleave(w: ReturnType<typeof world>, actor: Actor) {
  const { moves, steer, watch } = w.h.supervisor;
  switch (actor) {
    case "turn":
      await steer.steerCrewmate(TASK, "Keep the meter's readout in watt-hours.");
      break;
    case "stream ended":
      await expect(w.h.supervisor.adoptPlaced(TASK)).rejects.toThrow("moving off that computer");
      break;
    case "allowance ran out":
      expect(
        (
          await moves.switchAccount(TASK, accountKeyOn(SOURCE, "spare"), {
            fromLabel: "Meter account",
            queueIfBusy: true,
          })
        ).ok,
      ).toBe(false);
      break;
    case "model switch":
      expect(await moves.switchModel(TASK, { model: offeringKey(NEXT_MODEL) })).toMatchObject({
        ok: false,
        text: expect.stringContaining("already moving"),
      });
      break;
    case "line wake":
      watch.deliverJobResult(TASK, {
        facts: {
          kind: "job-exit",
          to: "crewmate",
          jobId: "meter-check",
          command: "pnpm test meter",
          exitCode: 1,
          durationMs: 1200,
        },
      });
      break;
    case "second move":
      expect((await moves.requestComputerMove(TASK, RUNS_ON_THIS_MAC, "captain")).ok).toBe(false);
      break;
    case "cancel":
      expect((await moves.cancelComputerMove(TASK, "captain")).ok).toBe(false);
      break;
    case "source drops":
      w.ready.delete(SOURCE);
      break;
    case "destination drops":
      w.ready.delete(DESTINATION);
      break;
  }
}

// Each actor runs once during the pack and once before the landing reply, with both landing outcomes.
const schedules = actors.flatMap((actor) =>
  (["pack", "landing"] as const).flatMap((step) =>
    (["lands", "stays"] as const).map((end) => ({ actor, step, end })),
  ),
);

it.each(schedules)("$actor during $step: the move $end once", async ({ actor, step, end }) => {
  const w = world();
  try {
    await w.h.supervisor.adoptPlaced(TASK);
    expect(w.live()).toEqual([SOURCE]);
    const oldSession = w.record().sessionFile;
    expect((await w.h.supervisor.moves.requestComputerMove(TASK, DESTINATION, "captain")).ok).toBe(
      true,
    );
    await w.packing.promise;
    if (step === "landing") {
      w.deliverPack.resolve();
      await w.copied.promise;
    }
    expect(w.phase()).toBe("moving");
    await interleave(w, actor);
    await tick();
    expect(w.owner()).toBe(SOURCE);
    expect(w.live()).toEqual([]);
    expect(w.removals).toEqual([]);
    if (step === "landing") expect(w.packExists()).toBe(true);
    w.ready.add(SOURCE);
    w.ready.add(DESTINATION);
    if (end === "stays") w.failLanding();
    w.deliverPack.resolve();
    w.deliverCopy.resolve();
    await w.drain();
    await tick();
    const owner = end === "lands" ? DESTINATION : SOURCE;
    expect(w.phase()).toBeUndefined();
    expect(w.owner()).toBe(owner);
    expect(w.live()).toEqual([owner]);
    expect(w.record().branch).toBe(BRANCH);
    if (end === "lands") expect(w.record().sessionFile).not.toBe(oldSession);
    expect(w.removals).toEqual(
      end === "lands"
        ? [{ computer: SOURCE, owner: DESTINATION, verified: true }]
        : [{ computer: DESTINATION, owner: SOURCE, verified: false }],
    );
    const sentence =
      end === "lands" ? "Your task moved to Destination Mac and runs there now." : REFUSAL;
    expect(w.notices().turns.filter((text) => text.includes(sentence))).toHaveLength(1);
    expect(
      w.h.opWakes.filter(({ wake }) => wake.facts.kind === "computer-move-unfinished"),
    ).toHaveLength(end === "lands" ? 0 : 1);
    await w.h.supervisor.moves.driveComputerMoves();
    expect(w.notices().turns.filter((text) => text.includes(sentence))).toHaveLength(1);
  } finally {
    await w.close();
  }
});

it.each(["cancel", "review closes", "turn ends"] as const)(
  "a waiting move when %s",
  async (event) => {
    const w = world();
    const { moves } = w.h.supervisor;
    try {
      await w.h.supervisor.adoptPlaced(TASK);
      const client = w.latestClient();
      if (!client) throw new Error("the source conversation did not open");
      if (event === "turn ends") {
        await w.h.supervisor.steer.steerCrewmate(
          TASK,
          "Keep the original input unit in the report.",
        );
        await tick();
        expect(client.isStreaming()).toBe(true);
      }
      const review =
        event === "turn ends"
          ? undefined
          : seedTask(w.h.tasks, {
              id: "review-meter",
              title: "Review the meter unit change",
              status: "completed",
              parentId: TASK,
              shape: { kind: "review" },
            });
      expect((await moves.requestComputerMove(TASK, DESTINATION, "captain")).ok).toBe(true);
      await w.drain();
      expect(w.phase()).toBe("waiting");
      expect(w.live()).toEqual([SOURCE]);
      if (event === "cancel") {
        expect((await moves.cancelComputerMove(TASK, "captain")).ok).toBe(true);
        await moves.driveComputerMoves();
        await tick();
        expect(w.phase()).toBeUndefined();
        expect(w.owner()).toBe(SOURCE);
        expect(w.removals).toEqual([]);
        expect(w.notices().turns.filter((text) => text.includes("was called off"))).toHaveLength(1);
        return;
      }
      w.deliverPack.resolve();
      w.deliverCopy.resolve();
      if (review) {
        w.h.tasks.close(review.id, { status: "dropped", actor: "host", reason: "cancelled" });
        await moves.driveComputerMoves();
      } else {
        await endTurn(client, TASK, "The input unit is in the report.");
      }
      await w.drain();
      expect(w.owner()).toBe(DESTINATION);
      expect(w.phase()).toBeUndefined();
    } finally {
      await w.close();
    }
  },
);

it("moves off an unreachable computer from the home copy without retiring its only remote copy", async () => {
  const w = world();
  try {
    const at = Date.now();
    w.ready.delete(SOURCE);
    expect(
      (await w.h.supervisor.moves.requestComputerMove(TASK, RUNS_ON_THIS_MAC, "captain", [], true))
        .ok,
    ).toBe(true);
    await w.drain();
    await tick();
    expect(w.owner()).toBe(RUNS_ON_THIS_MAC);
    expect(w.phase()).toBeUndefined();
    expect(w.record().shape?.away_copies).toEqual([{ from: SOURCE, head: HEAD, at }]);
    expect(w.removals).toEqual([]);
    expect(
      w
        .notices()
        .turns.filter((text) =>
          text.includes("Your task moved to this computer and runs there now."),
        ),
    ).toHaveLength(1);
  } finally {
    await w.close();
  }
});

it.each(["moving", "undoing", "retiring"] as const)(
  "a new home process recovers the saved %s phase",
  async (phase) => {
    const w = world();
    const { tasks } = w.h;
    const move = { from: SOURCE, to: DESTINATION, by: "captain", at: Date.now(), phase } as const;
    if (phase === "retiring") {
      tasks.placement.commitComputerMove(TASK, {
        deviceId: DESTINATION,
        repoDir: w.record().repoDir,
        worktreeDir: "",
        branch: BRANCH,
        move,
        actor: "captain",
        text: "The task moved to Destination Mac.",
      });
    } else {
      tasks.placement.setComputerMove(TASK, {
        ...move,
        ...(phase === "undoing" ? { problem: REFUSAL } : {}),
      });
    }
    const fresh = w.relaunch();
    try {
      const wakes: string[] = [];
      fresh.setFirstmateHooks({
        notifyOp: (wake) => {
          wakes.push(wake.facts.kind);
        },
        retryConverse: () => {},
      });
      await fresh.moves.driveComputerMoves();
      await w.drain(fresh);
      await fresh.moves.driveComputerMoves();
      expect(w.phase()).toBeUndefined();
      const landed = phase === "retiring";
      const owner = landed ? DESTINATION : SOURCE;
      expect(w.owner()).toBe(owner);
      expect(w.removals.map(({ computer, owner }) => ({ computer, owner }))).toEqual([
        { computer: landed ? SOURCE : DESTINATION, owner },
      ]);
      expect(wakes.filter((kind) => kind === "computer-move-unfinished")).toHaveLength(
        phase === "moving" ? 1 : 0,
      );
    } finally {
      await w.close(fresh);
      await w.close();
    }
  },
);
