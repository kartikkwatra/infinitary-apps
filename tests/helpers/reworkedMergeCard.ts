import { createHash } from "node:crypto";
import { mergeEffectOf } from "@shared/cardActionEffects";
import type { Card } from "@shared/cards";
import type { ChangePresentation } from "@shared/changePresentation";
import { expect, vi } from "vitest";
import {
  presentationCardBody,
  presentationContentHash,
  presentationMarkdown,
} from "../../src/core/forge";
import type { WatchedReading } from "../../src/core/orchestrator/checkWatch";
import type { MergeCardWalk } from "../../src/core/orchestrator/mergeCardSteps";
import type { TaskService } from "../../src/core/tasks/taskService";
import { seedProject } from "../../src/core/workspace/seedProject";
import {
  askedOn,
  endTurn,
  type FakeCrewmate,
  fakeCrewmate,
  intentOf,
  METER_RISK,
  setup,
  tick,
} from "./crewHarness";
import { scratchDir } from "./scratchDirs";
import { seedDelivery } from "./taskDelivery";

/** The version the card shows, and the newer one its crewmate pushes after the captain's reply. */
export const HEAD = "5ca2d466ee21f9733827383f23df81f3874e0d10";
export const PUSHED = "732a709e5b1c48d2a9f03e6c7d1b84a2f5e90c13";
export const TITLE = "The meter reads true";

/** What the project's host holds for the task's branch: its version and that version's checks. */
type Remote = { head: string; checks: "pending" | "green" | "red" | "none" | "manual" };

/**
 * A queue-pr task in a project that merges in batches of its own, whose
 * merge card shows story revision 1 at `HEAD` with its checks passed.
 * `remote` is the pushed branch as the next read finds it; `read` mimics
 * `ChangeChecks.readWatched`, recording the reading on the task.
 */
export async function shown(
  options: {
    checks?: boolean;
    /** The crewmates the tasks after this one get, such as its reviewer. */
    crewmates?: FakeCrewmate[];
    rigor?: "quick" | "reviewed";
  } = {},
) {
  const crewmate = fakeCrewmate();
  const remote: Remote = { head: HEAD, checks: "green" };
  let story: ChangePresentation | undefined;
  let fail = false;
  /** How long the host takes to answer a read, on the fake clock. */
  let answerAfter = 0;
  /** Whether a background job of the crewmate's runs, as the job store reports it. */
  let jobRunning = false;
  let own = "";
  const completionPresentation = vi.fn(async (_taskId: string, revision: number) => {
    if (!story) throw new Error("No story yet");
    return {
      title: story.title,
      body: presentationCardBody(story),
      riskDeclaration: story.risk,
      requiredActions: story.requiredActions,
      pictures: story.pictures,
      revision,
    };
  });
  let next: MergeCardWalk = {
    did: ["Published the story on the branch and read it back."],
    ready: { revision: 1, title: TITLE, head: HEAD },
  };
  const mergeCardSteps = vi.fn(async () => structuredClone(next));
  const reads: string[] = [];
  /** The task record the read writes to: a restart opens it again. */
  let record: TaskService;
  const readCheckWatch = vi.fn(async (taskId: string): Promise<WatchedReading> => {
    reads.push(remote.head);
    if (answerAfter > 0) await new Promise((resolve) => setTimeout(resolve, answerAfter));
    if (fail) return { kind: "failed", transient: true, problem: "The host did not answer." };
    const { checks, head } = remote;
    const ci = checks === "none" || checks === "manual" ? "pending" : checks;
    seedDelivery(record, taskId, { headSha: head, ci, ciAt: Date.now() });
    const change = `branch ${head.slice(0, 7)}`;
    if (checks === "pending")
      return { kind: "pending", head, change, pending: [{ name: "linux", state: "pending" }] };
    if (checks === "none") return { kind: "pending", head, change, pending: [], noneStarted: true };
    if (checks === "manual")
      return {
        kind: "pending",
        head,
        change,
        pending: [{ name: "deploy", state: "pending", manual: true }],
      };
    return {
      kind: "finished",
      head,
      change,
      checks: [{ name: "linux", state: checks === "green" ? "success" : "failure" }],
    };
  });
  const at = setup(crewmate, {
    checkCi: async () => "green",
    completionPresentation,
    prepareChange: async () => "Prepared presentation 1.",
    openChange: async () => "Opened the change.",
    checkChange: async () => "Checks passed.",
    mergeCardSteps,
    hasRunningJobs: (id) => id === own && jobRunning,
    ...(options.crewmates ? { crewmates: options.crewmates } : {}),
    ...(options.checks === false ? {} : { readCheckWatch }),
  });
  record = at.tasks;
  const repoId = seedProject(at.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/octo/meter.git",
    delivery: "queue-pr",
  }).id;
  const { taskId } = await at.supervisor.intake.commission({
    title: "Share the meter fix",
    intent: intentOf("share the meter fix"),
    repoId,
    shape: { rigor_ask: options.rigor ?? "quick" },
  });
  own = taskId;
  await tick();
  vi.spyOn(at.supervisor.facts, "taskAutonomy").mockReturnValue(false);
  const destination = {
    host: "github.com",
    projectId: 1,
    fullName: "octo/meter",
    visibility: "private",
  } as const;
  /** The crewmate's story revision at `head`, saved, published and read back. */
  const publish = (revision: number, head: string) => {
    const saved: ChangePresentation = {
      version: 1,
      taskId,
      revision,
      destination,
      title: TITLE,
      base: HEAD,
      head,
      why: ["The meter read high."],
      whatChanged: ["The meter reads the true value."],
      before: ["The meter read high."],
      after: [revision === 1 ? "The meter reads true." : "The meter reads true at night too."],
      views: [],
      noPicture: "This changes a reading, not a view.",
      verification: ["The meter test passed."],
      risk: METER_RISK,
      requiredActions: [],
      unfinished: [],
      projectText: "",
      assets: [],
      pictures: [],
    };
    story = saved;
    const region = presentationMarkdown(saved, new Map(), "passed");
    const publication = {
      revision,
      head,
      state: "confirmed" as const,
      region,
      regionHash: createHash("sha256").update(region).digest("hex"),
      contentHash: presentationContentHash(saved),
    };
    at.tasks.delivery.updateChangePresentation(taskId, (current) => ({
      revisions: [...(current?.revisions ?? []), saved],
      receipts: [],
      publication,
      published: publication,
    }));
  };
  publish(1, HEAD);
  seedDelivery(at.tasks, taskId, { headSha: HEAD, ci: "green", ciAt: Date.now() });
  const call = async (walk?: MergeCardWalk, reply?: { text: string; answers: number }) => {
    if (walk) next = walk;
    const show = at.specs[0]?.onShowMergeCard;
    if (!show) throw new Error("show_merge_card is not served");
    return show({
      card: {
        id: "merge-meter",
        ...(reply ? { reply: reply.text, answersMessage: reply.answers } : {}),
      },
    });
  };
  await call();
  await tick();
  await endTurn(crewmate, taskId);
  const card = at.cards().find((entry) => entry.title === TITLE) as Card;
  expect(merges(card)).toHaveLength(1);

  /** The captain's reply under the card, and the crewmate's answer naming it in the thread. */
  const replyAndAnswer = async (words: string, answer: string) => {
    at.supervisor.cardActions.replyToCard(card.id, words);
    await tick();
    at.specs[0]?.onReply?.({
      cardId: card.id,
      text: answer,
      answersMessage: askedOn(at.supervisor, card.id),
    });
    await tick();
  };
  /** The shared tick a minute on: watches read, held cards rechecked. */
  const minute = async () => {
    await vi.advanceTimersByTimeAsync(60_000);
    await at.supervisor.watch.pollCheckWatches(Date.now());
    await tick();
  };
  return {
    ...at,
    crewmate,
    taskId,
    cardId: card.id,
    remote,
    reads,
    readCheckWatch,
    publish,
    call,
    replyAndAnswer,
    minute,
    reopen: (tasks: TaskService) => {
      record = tasks;
    },
    failReads: (now: boolean) => {
      fail = now;
    },
    answerReadsAfter: (ms: number) => {
      answerAfter = ms;
    },
    runJob: (running: boolean) => {
      jobRunning = running;
    },
    /** The card as the captain's stage shows it. */
    onStage: () => at.cards().find((entry) => entry.id === card.id),
    /** Whether the card still waits in its close-out, kept from the captain. */
    held: () => at.supervisor.cards.get(card.id)?.awaiting === "close-out",
    /** The hold's notes on the timeline, read from `tasks` (the record a restart opens). */
    holdNotes: (tasks: TaskService = at.tasks) =>
      tasks
        .timeline(taskId)
        .filter(
          (event) =>
            event.kind === "note" && event.data?.cardId === card.id && "held" in (event.data ?? {}),
        ),
    raised: () =>
      at.tasks
        .timeline(taskId)
        .filter((event) => event.kind === "card_raised" && event.ref === card.id),
  };
}

/** The Merge actions a card offers. */
export function merges(card: Card | undefined) {
  return (card?.actions ?? []).filter((action) => mergeEffectOf(action));
}
