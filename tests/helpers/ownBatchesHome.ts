import { join } from "node:path";
import { type MockInstance, onTestFinished, vi } from "vitest";
import type { Batches } from "../../src/core/batches/batches";
import type { ConfirmedFix } from "../../src/core/batches/trial";
import { batchesViewOf } from "../../src/core/batches/viewSources";
import { KeptApproval } from "../../src/core/orchestrator/keptApproval";
import type { MergeDirections } from "../../src/core/orchestrator/mergeDirections";
import { createOwnBatches } from "../../src/core/orchestrator/ownBatches";
import type { SettleServiceHost } from "../../src/core/orchestrator/settleHost";
import { SettleLocks } from "../../src/core/orchestrator/settleLocks";
import type { TypedWake } from "../../src/core/orchestrator/wakes";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../../src/core/storage/inboxStore";
import type { MergeAuthorization } from "../../src/core/storage/taskRecordTypes";
import { TaskService } from "../../src/core/tasks/taskService";
import { gitStarts } from "../../src/core/workspace/gitStarts";
import { RepoRegistry } from "../../src/core/workspace/repoRegistry";
import { type ProjectSeed, seedProject } from "../../src/core/workspace/seedProject";
import type { BatchHoldRow } from "../../src/shared/batches";
import { BatchHostForge, standInGit } from "./batchHost";
import { freshDatabase } from "./database";
import { insertTask } from "./prCiHarness";
import { scratchDir } from "./scratchDirs";
import { standingApproval } from "./settleHarness";
import { seedDelivery } from "./taskDelivery";

/**
 * A person's own batches wired to a fresh task record and project list, as the app wires them,
 * over a stand-in host (its pull request and checks) and git; the owners the wiring only calls
 * are stand-ins that record what they heard.
 */
export const REPO = "repo-meter";
export const PARSER = {
  id: "parser01",
  title: "fix(parser): read dates with a time zone",
  head: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
};
export const EXPORT = {
  id: "export02",
  title: "feat(export): add a CSV export",
  head: "0f9e8d7c6b5a49382716f5e4d3c2b1a009182736",
};
export const LEGEND = {
  id: "legend03",
  title: "fix(chart): keep the legend inside the chart",
  head: "7e6d5c4b3a2918070f6e5d4c3b2a190817263544",
};
export type Change = typeof PARSER;
export const branchOf = (change: Change) => `fm/task-${change.id}`;

/** The captain's click on a change's merge card: no pull request of its own, at this version. */
export function approvalOf(
  change: Change,
  patch: Partial<MergeAuthorization> = {},
): MergeAuthorization {
  return standingApproval({
    id: `approval-${change.id}`,
    target: {
      repoId: REPO,
      host: "github.com",
      owner: "acme",
      name: "meter",
      branch: branchOf(change),
      delivery: "direct-pr",
      method: "squash",
    },
    approvedHead: change.head,
    ...patch,
  });
}

/** Git as a test gives it; what it leaves out is the app's own. */
type OwnGit = NonNullable<Parameters<typeof createOwnBatches>[0]["git"]>;

/** The project's folder where a test names none: not there, so git could only refuse it. */
const NO_FOLDER = "/code/meter";

/**
 * The running test's homes with no folder, by each run of the app they had. Held weakly, or a test
 * of hundreds of homes would keep every one's database until it ends; a try still under way on a
 * run's tip keeps its own run.
 */
const withoutFolder = new Set<WeakRef<Batches>>();
let refused: MockInstance<typeof gitStarts.start> | undefined;

/**
 * Refuses every git the app starts as git refuses `NO_FOLDER`, with no program started, until the
 * running test ends: the app asks git more than `standInGit` answers, such as for the tip it kept,
 * and in a case of 49 homes those starts alone can take most of a unit test's 5 seconds.
 */
function refuseGit(run: Batches): void {
  if (withoutFolder.size === 0) {
    const stderr = `fatal: cannot change to '${NO_FOLDER}': No such file or directory\n`;
    const refusing = vi.spyOn(gitStarts, "start").mockImplementation(async () => {
      throw Object.assign(new Error(`Command failed: git\n${stderr}`), { code: 128, stderr });
    });
    onTestFinished(async () => {
      const runs = [...withoutFolder];
      withoutFolder.clear();
      // No pass waits for its tries, and one still under way would start git once this is undone.
      await Promise.allSettled(runs.map((held) => held.deref()?.fitted(REPO)));
      refusing.mockRestore();
    });
    refused = refusing;
  }
  // A spy keeps every call's answer, and V8 keeps the home that asked in a refusal's stack.
  refused?.mockClear();
  withoutFolder.add(new WeakRef(run));
}

export function home(
  git: OwnGit | ((forge: BatchHostForge) => OwnGit) | undefined = undefined,
  /** Whether the start reads the stuck rule's sources, as the app's wiring does. */
  options: {
    stalled?: true;
    mergeDecision?: SettleServiceHost["mergeDecision"];
    mergeOutdated?: MergeDirections["outdated"];
    approvalsRead?: SettleServiceHost["approvalsRead"];
    /** The project's folder at home, where a test runs real git; without one, no git starts. */
    path?: string;
    /** When the batches' clock starts (epoch ms): git refuses to date a commit in 1970's first minutes. */
    startsAt?: number;
    /** The project's host, where a test's git is real (`GitBatchHost`). */
    forge?: BatchHostForge;
  } = {},
) {
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true });
  const repos = new RepoRegistry(db, join(scratchDir("infinitary-own-batches-"), "fleet"));
  seedProject(db, {
    id: REPO,
    name: "meter",
    path: options.path ?? NO_FOLDER,
    origin: "https://github.com/acme/meter.git",
    delivery: "queue-pr",
  });
  const forge = options.forge ?? new BatchHostForge();
  let clock = options.startsAt ?? 10_000;
  const tick = () => {
    clock += 1;
    return clock;
  };
  /** The story each task last confirmed on its own branch, as the story ledger keeps it. */
  const confirmedStories = new Map<string, ConfirmedFix>();
  // The real kept approval's end: only a former address's change has its approval ended.
  const approvals = new KeptApproval(
    { tasks, now: () => clock } as unknown as SettleServiceHost,
    new SettleLocks({} as never),
  );
  // The real store's once rule: a wake naming a fact already told goes nowhere.
  const store = new InboxStore(db, { now: () => clock });
  const heard = {
    ran: [] as string[],
    steered: [] as { taskId: string; wake: TypedWake }[],
    told: [] as { wake: TypedWake; origin: string }[],
    regions: [] as string[],
    ticks: [] as { name: string; period: number; run: (now: number) => void }[],
  };
  /** The board's rows as the task protocol lists them, for the stuck rule. */
  const board: BatchHoldRow[] = [];
  /** One run of the app: the wiring as the app builds it when it starts. */
  const start = () =>
    createOwnBatches({
      mergeDecision: options.mergeDecision,
      mergeOutdated: options.mergeOutdated,
      approvalsRead: options.approvalsRead,
      repos,
      forgeFor: () => forge,
      ticker: {
        now: tick,
        register: (name, period, run) => {
          heard.ticks.push({ name, period, run });
          return () => {};
        },
      },
      tasks,
      presentations: {
        batchRegion: async (taskId, branch) => {
          heard.regions.push(`${taskId} ${branch}`);
          return {
            story: { projectText: "" } as never,
            region: `<!-- the story of ${taskId} -->`,
          };
        },
        batchSubject: (taskId, branch, head) => `${taskId} on ${branch} at ${head}`,
        confirmedOnBranch: (taskId, branch) => {
          const story = confirmedStories.get(taskId);
          return story?.branch === branch ? story : undefined;
        },
      },
      inbox: {
        enqueue: (taskId, wake) => {
          heard.steered.push({ taskId, wake: wake as TypedWake });
          return heard.steered.length;
        },
        enqueueWake: (taskId, wake, origin, ref) => {
          const id = store.enqueueWake(taskId, wake, origin, ref);
          if (id !== null) heard.steered.push({ taskId, wake: wake as TypedWake });
          return id;
        },
        allOfKind: (kind) => store.allOfKind(kind),
        withdraw: (ids) => store.withdraw(ids),
      },
      late: () => ({
        settling: {
          kept: {
            runMergeAuthorization: async (taskId) => {
              heard.ran.push(taskId);
            },
          },
          // The app's own ending of a kept approval, over the task record.
          approvals,
        },
      }),
      firstmate: () => ({
        notifyOp: (wake, origin, ref) => {
          if (wake.once && store.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref) === null)
            return null;
          heard.told.push({ wake, origin });
          return heard.told.length;
        },
      }),
      note: () => {},
      git: typeof git === "function" ? git(forge) : (git ?? standInGit(forge)),
      ...(options.stalled
        ? {
            stalled: {
              view: (own: Batches) => batchesViewOf({ repos, batches: own, tasks }),
              rows: () => board,
            },
          }
        : {}),
    });
  const open = () => {
    const run = start();
    if (options.path === undefined) refuseGit(run);
    return run;
  };
  let batches = open();
  /** A change whose merge card the captain approved, put in line as the merge does. */
  const approve = (change: Change, approval: MergeAuthorization = approvalOf(change)) => {
    insertTask(tasks, { id: change.id, repoId: REPO, branch: branchOf(change) });
    seedDelivery(tasks, change.id, { mergeAuthorization: approval });
    batches.enqueue(REPO, {
      taskId: change.id,
      branch: branchOf(change),
      head: change.head,
      title: change.title,
      body: "",
      at: tick(),
    });
  };
  return {
    /** Adds another project beside `REPO`. */
    addProject(seed: ProjectSeed): void {
      seedProject(db, seed);
    },
    tasks,
    repos,
    forge,
    heard,
    confirmedStories,
    board,
    approvals,
    approve,
    /** What each lane still has to be handed. */
    undelivered: (recipient: string) => store.allFor(recipient),
    enqueue: (change: Parameters<Batches["enqueue"]>[1]) => batches.enqueue(REPO, change),
    pass: () => batches.pass(REPO),
    /** One pass, with `act` run while it waits on the host for the batch's pull request. */
    async duringPass(act: () => void) {
      const read = forge.pull.bind(forge);
      let acted = 0;
      forge.pull = async (number) => {
        if (acted++ === 0) act();
        return read(number);
      };
      try {
        await batches.pass(REPO);
      } finally {
        forge.pull = read;
      }
      if (acted === 0) throw new Error("The pass never read the batch's pull request");
    },
    /** Time passes on the batches' clock. */
    advance(ms: number) {
      clock += ms;
    },
    members: () => batches.record(REPO).open?.members.map((member) => member.taskId),
    record: () => batches.record(REPO),
    batches: () => batches,
    restart() {
      heard.ticks.length = 0;
      batches = open();
    },
  };
}

type Home = ReturnType<typeof home>;

/** The app's minute look at its batches. */
export const look = (at: Home) => at.heard.ticks.find((tick) => tick.name === "batches")?.run(0);

/** What the first mate was told of an approved fix that stopped. */
export const fixTold = (at: Home) =>
  at.heard.told.flatMap(({ wake }) =>
    wake.facts.kind === "batch-fix-stopped" ? [wake.facts] : [],
  );

/** What a crewmate was told of one, and which task's. */
export const fixSteered = (at: Home) =>
  at.heard.steered.flatMap(({ taskId, wake }) =>
    wake.facts.kind === "batch-fix-stopped" ? [{ taskId, facts: wake.facts }] : [],
  );
