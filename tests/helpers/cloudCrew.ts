import type { Card } from "@shared/cards";
import { placementSnapshotSchema } from "@shared/placement";
import { CLOUD } from "@shared/runsIn";
import { vi } from "vitest";
import {
  type CloudSandboxes,
  cloudSandboxes,
  cloudTask,
} from "../../src/core/environments/cloudSandboxes";
import { cloudAskCardId } from "../../src/core/orchestrator/cloudHold";
import type { Router } from "../../src/core/routing/router";
import { CloudConnectionStore } from "../../src/core/storage/cloudConnectionStore";
import { seedTask } from "../../src/core/tasks/seedTask";
import { seedProject } from "../../src/core/workspace/seedProject";
import {
  type FakeCrewmate,
  fakeCrewmate,
  reboot,
  type SetupExtras,
  setup,
  tick,
} from "./crewHarness";
import { scratchDir } from "./scratchDirs";

export const CODEX = { provider: "openai-codex", id: "gpt-6.1-sol" };

/** The one account, as the person connected it. */
export const BOAT = { id: "boat", provider: "boat", ref: "k" } as const;

/**
 * A crew with one account at a cloud sandbox provider and a project whose
 * code may not go there yet: the real choice of account, its real tables and
 * the real supervisor. The provider is never reached, so `opened` names each
 * task whose sandbox a start asked for, and nothing runs in one. `left` names
 * each step that took a task out of one, in turn, with the ignored files it was to bring.
 */
export function cloudCrew(extras: SetupExtras = {}) {
  /** What the integrations' own settings say. */
  const account = { paused: false, served: true };
  /** Set, it holds the account's answer to a start until it settles, as a slow read of one would. */
  const slow: { answer?: Promise<void> } = {};
  const opened: string[] = [];
  const left: string[] = [];
  /** Set, the work in a sandbox cannot come to the first mate's computer, for this reason. */
  const stuck: { why?: string } = {};
  /** Set, the app quits as it comes to this step, which then never ends. */
  const quits: { before?: "left" | "deleted" } = {};
  const step = (name: "left" | "deleted") => async (taskId: string) => {
    if (quits.before === name) await new Promise(() => {});
    left.push(`${taskId} ${name}`);
  };
  const crewmate: FakeCrewmate = fakeCrewmate({ model: CODEX });
  const dataDir = scratchDir("cloud-crew-");
  let cloud: CloudSandboxes | undefined;
  const accounts = () => {
    if (!cloud) throw new Error("The harness opened no account.");
    return cloud;
  };
  const taskCommands: SetupExtras["taskCommands"] = {
    grant: () => ({ env: {}, path: ["/app/axi-bin"] }),
    grantAppTools: () => ({ env: {}, path: ["/app/axi-bin"] }),
  };
  const environments: SetupExtras["environments"] = {
    refusal: async (_runtime, taskId) => {
      await slow.answer;
      return accounts().clouds.refusal(taskId);
    },
    open: async ({ taskId, runtime }) => {
      if (runtime !== CLOUD) throw new Error(`A ${runtime} was opened.`);
      opened.push(taskId);
      return { name: "boat.dev", enter: "/enter", size: { cpus: 2, memoryMiB: 4096 } };
    },
    bringHome: async (taskId, keep = []) => {
      if (stuck.why) throw new Error(stuck.why);
      left.push([`${taskId} brought`, ...keep].join(" with "));
    },
    leaveCloud: step("left"),
    deleteLeft: step("deleted"),
  };
  const h = setup(crewmate, {
    routedModel: CODEX,
    taskCommands,
    ...extras,
    cloud: (db) => {
      new CloudConnectionStore(db, () => Date.now()).add(BOAT);
      cloud = cloudSandboxes({
        db,
        dataDir,
        resourcesDir: ".",
        secrets: { shown: () => true, registerBroker: () => {} } as never,
        taskOf: (id) => cloudTask(h.tasks.get(id)),
        standing: () => ({ name: "boat.dev", paused: account.paused, served: account.served }),
        environments: () => ({}) as never,
        changed: () => h.supervisor.starts.cloud.recheck(),
        now: () => Date.now(),
        log: () => {},
      });
      return cloud;
    },
    environments,
  });
  seedProject(h.db, {
    id: "tides",
    name: "Tides",
    path: scratchDir("cloud-crew-project-"),
    delivery: "local-only",
  });
  return {
    ...h,
    account,
    accounts,
    /** The kept accounts themselves, for a change no window makes. */
    store: new CloudConnectionStore(h.db, () => Date.now()),
    slow,
    opened,
    left,
    stuck,
    quits,
    /** The app started again over the same record, with nothing of what the last one knew. */
    relaunched: () => {
      delete quits.before;
      const next = reboot(h, async () => fakeCrewmate({ model: CODEX }), {
        environments,
        cloud: accounts(),
        taskCommands,
        ...(h.router ? { router: h.router as unknown as Router } : {}),
        ...(extras.leftovers ? { leftovers: extras.leftovers } : {}),
      });
      next.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
      return next;
    },
    crewmate,
    queue: (
      id: string,
      title: string,
      runsOn?: string,
      under?: { parentId: string; kind?: "review" },
    ) =>
      seedTask(h.tasks, {
        id,
        title,
        repoId: "tides",
        prompt: title,
        status: "queued",
        startPolicy: "when-ready",
        ...(under ? { parentId: under.parentId } : {}),
        shape: { kind: under?.kind ?? "fix", ...(runsOn ? { runs_on_ask: runsOn } : {}) },
      }),
    /** The person's words on one task, as update_task writes them; false where the app refuses them. */
    name: (id: string, ask: string | null): boolean => {
      const { placement } = h.supervisor;
      if (placement.runsOnRefusal(id, ask)) return false;
      const words = placement.runsOnWords(id, ask);
      const said = placement.runsOnChangeSaid(id, ask);
      h.tasks.updateFields(id, { runsOn: { ask, words, said } }, "captain");
      placement.runsOnChanged(id);
      return true;
    },
    ask: (): Card | undefined => h.cards().find(({ id }) => id === cloudAskCardId("tides")),
    waits: (id: string) => h.tasks.get(id)?.shape?.placement_wait?.words,
  };
}

/** Who chose the cloud sandbox a task runs in. */
export type SandboxPick = "task" | "parent" | "project" | "automatic";

/** A crew with the task `id` at work in a cloud sandbox that `pick` chose for it. */
export async function crewInSandbox(id: string, pick: SandboxPick, h = cloudCrew()) {
  h.accounts().allow([BOAT.id], ["tides"]);
  if (pick === "project") h.repos.setRunsOn("tides", CLOUD);
  const parentId = `${id}-parent`;
  if (pick === "parent") h.queue(parentId, "Redraw the panels", CLOUD);
  h.queue(
    id,
    "Build the tide panel",
    pick === "task" ? CLOUD : undefined,
    pick === "parent" ? { parentId } : undefined,
  );
  if (pick === "automatic")
    h.tasks.placement.commitPlacement(id, () =>
      placementSnapshotSchema.parse({
        version: 1,
        at: Date.now(),
        computerId: CLOUD,
        computerName: "boat.dev",
        physicalComputerId: "b".repeat(64),
        orderId: `order-${id}`,
        demand: { cpu: 0.5, memoryBytes: 2 * 1024 ** 3 },
        model: CODEX,
        acceptedFallback: false,
        requirements: { tools: [] },
        candidateCount: 1,
        candidates: [],
      }),
    );
  await h.supervisor.starts.dispatchQueuedTask(id);
  await vi.waitFor(() => {
    if (!h.opened.includes(id)) throw new Error("its sandbox has not opened");
  });
  await tick();
  return h;
}

/** The crewmate's word that its sandbox lacks `missing`, as `sandbox_lacks` on its report. */
export function saysSandboxLacks(h: ReturnType<typeof cloudCrew>, missing: string) {
  const report = h.specs.at(-1)?.onReport;
  if (!report) throw new Error("the crewmate's tools are not bound");
  return report("The panel is drawn; its build needs Xcode.", undefined, {
    sandboxLacks: missing,
  });
}
