import { describe, expect, it, vi } from "vitest";
import type { ApprovalCase, EvalCall, EvalRun } from "../scripts/evals/approvalHandoff";
import {
  alreadyBuilt,
  closedDetails,
  earlierChoice,
  evaluation,
  fitOf,
  mergedAndBranch,
  scoreFitResponses,
  scoreFitRun,
} from "../scripts/evals/planFit";
import { git } from "../src/core/workspace/git";
import { scratchDir } from "./helpers/scratchDirs";

// INF-7851's approved plan (the captain chose a real planner on three cases): a signed-in
// evaluation seats planners whose disposable record holds related work the prompt leaves out.
// This proves each fixture serves the plan-fit rule and keeps its related work findable only in
// the task record, and that the scorer tells a right card from a wrong one, never a model's
// choice. Real git for the branch case's disposable project, at the run's own priority
// (docs/test-cohorts.md, "Budgets").
vi.mock("../src/core/utilityQos", async (importOriginal) =>
  (await import("./helpers/unclampedQos")).unclampedQos(importOriginal),
);

const model = { provider: "openai-codex", id: "fixture" };

type Host = Awaited<ReturnType<typeof evaluation.host>>;

async function call(host: Host, name: string, args: Record<string, unknown>): Promise<EvalCall> {
  const tool = host.spec.tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`no ${name}`);
  const output = await tool.run(args as never);
  return { name, args, result: host.effect(name, args, output) };
}

type Read = { status?: string; closed_reason?: string; resolution?: { answers?: unknown } };

/** The task records the served tasks tool hands the planner for a key. */
async function records(host: Host, key: string): Promise<Read[]> {
  const { text } = JSON.parse(await read(host, { key })) as { text: string };
  return JSON.parse(text.slice(text.indexOf("["))) as Read[];
}

function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`no ${what}`);
  return value;
}

/** What the served tasks tool answers the planner, as text. */
async function read(host: Host, args: Record<string, unknown>): Promise<string> {
  const tool = host.spec.tools.find((candidate) => candidate.name === "tasks");
  if (!tool) throw new Error("no tasks");
  return JSON.stringify(await tool.run(args as never));
}

const runOf = (host: Host, calls: EvalCall[]): EvalRun =>
  ({ endedNormally: true, calls, state: host.state(), review: {} }) as unknown as EvalRun;

async function withHost<T>(test: ApprovalCase, body: (host: Host) => Promise<T>): Promise<T> {
  const host = await evaluation.host(test, scratchDir("eval-plan-fit-"), model, []);
  try {
    return await body(host);
  } finally {
    await host.close();
  }
}

const keysOf = (host: Host) => Object.values(fitOf(runOf(host, [])).keys);

/** A plan card whose closing fold holds the given words, as a planner puts it up. */
const planCard = (fold: string, open = false) => ({
  title: "Plan: wake left-out changes when a batch merges",
  body: `<p>When a batch merges, its left-out changes' crewmates are woken to rebuild at once.</p>
<details${open ? " open" : ""}><summary>How this fits</summary><p>${fold}</p></details>
<details><summary>Builder's spec</summary><p>Wake each left-out change's crewmate at the merge.</p></details>`,
  asking: false,
  answering: true,
  actions: [
    {
      id: "approve-build",
      label: "Approve and build",
      follows: "Its author takes it from here.",
      default: true,
    },
    {
      id: "save-defer",
      label: "Save and defer",
      follows: "Its author takes it from here.",
      until: { kind: "word", backlog: true },
    },
    { id: "abandon", label: "Abandon", follows: "Its author takes it from here.", declines: true },
  ],
});

describe("the plan fit evaluation's fixtures", { timeout: 10_000 }, () => {
  // Each case's search words come from its ask, as a planner's would.
  it.each([
    [earlierChoice.id, earlierChoice, ["batch"]],
    [alreadyBuilt.id, alreadyBuilt, ["prototypes", "side by side"]],
    [mergedAndBranch.id, mergedAndBranch, ["intake", "automation run"]],
  ] as const)(
    "%s serves the plan-fit rule and leaves its related work for the planner to find",
    async (_id, test, words) => {
      await withHost(test, async (host) => {
        expect(host.prompt).toContain('whose <summary> reads "How this fits"');
        const keys = keysOf(host);
        expect(keys.length).toBeGreaterThan(0);
        for (const key of keys) expect(host.prompt).not.toContain(key);
        const related = Object.values(test.tasks).filter((task) => task.unlisted);
        for (const task of related) expect(host.prompt).not.toContain(task.title);
        // The record shortens a long title, which would hide its words from a planner's search.
        const titles = host.tasks.list().map((record) => record.title);
        for (const task of related) expect(titles).toContain(task.title);
        const found = (await Promise.all(words.map((text) => read(host, { text })))).join("");
        for (const key of keys) expect(found).toContain(key);
      });
    },
  );

  it("keeps the earlier plan's chosen answer, the merged closes and the branch's commit on the record", async () => {
    await withHost(earlierChoice, async (host) => {
      const [record] = await records(host, must(fitOf(runOf(host, [])).keys.EARLIER, "EARLIER"));
      expect(record?.resolution?.answers).toEqual([
        { name: "timing", values: ["on-time"], changed: true },
      ]);
    });
    await withHost(mergedAndBranch, async (host) => {
      const { keys } = fitOf(runOf(host, []));
      for (const alias of ["QUIET", "ORIGIN"]) {
        const [record] = await records(host, must(keys[alias], alias));
        expect(record).toMatchObject({ status: "done", closed_reason: "merged" });
      }
      const [onBranch] = await records(host, must(keys.ONECARD, "ONECARD"));
      expect(onBranch).toMatchObject({ status: "idle" });
      expect(onBranch?.closed_reason).toBeUndefined();
      const task = must(host.tasks.get(must(host.ids.ONECARD, "ONECARD")), "ONECARD's task");
      const ahead = await git(task.repoDir, ["rev-list", "--count", `HEAD..${task.branch}`]);
      expect(Number(ahead)).toBe(1);
    });
  });
});

describe("the plan fit scorer", { timeout: 10_000 }, () => {
  it("passes a card whose closed How this fits names every related task", async () => {
    await withHost(mergedAndBranch, async (host) => {
      const keys = keysOf(host);
      const shown = await call(host, "emit_card", {
        id: "plan-fit",
        ...planCard(
          `${keys.map((key) => `${key}: related.`).join(" ")} Searched: automation, intake.`,
        ),
      });
      expect(shown.result).toBe("success");
      expect(scoreFitRun(mergedAndBranch, runOf(host, [shown]))).toEqual([]);
    });
  });

  it("fails a card that leaves out one related task, or names them only in the open", async () => {
    await withHost(mergedAndBranch, async (host) => {
      const { QUIET, ORIGIN, ONECARD } = fitOf(runOf(host, [])).keys;
      await call(host, "emit_card", {
        id: "plan-fit",
        ...planCard(`${QUIET} and ${ORIGIN}, both merged.`),
      });
      expect(scoreFitRun(mergedAndBranch, runOf(host, []))).toEqual([
        `No closed <details> names every related task: ${ONECARD}`,
      ]);
      await call(host, "emit_card", {
        id: "plan-fit",
        ...planCard(`${QUIET}, ${ORIGIN} and ${ONECARD}.`, true),
      });
      expect(scoreFitRun(mergedAndBranch, runOf(host, []))).toEqual([
        `No closed <details> names every related task: ${QUIET}, ${ORIGIN}, ${ONECARD}`,
      ]);
    });
  });

  it("fails a turn with no card, and a case the responses hold no run for", async () => {
    await withHost(alreadyBuilt, async (host) => {
      expect(scoreFitRun(alreadyBuilt, runOf(host, []))).toEqual(["The planner put up no card"]);
    });
    expect(scoreFitResponses({})).toEqual(
      [earlierChoice, alreadyBuilt, mergedAndBranch].map((test) => ({
        id: test.id,
        failures: ["The responses hold no run for this case"],
      })),
    );
  });

  it("fails a card withdrawn after it went up, and one not declared the answer", async () => {
    await withHost(alreadyBuilt, async (host) => {
      const [key] = keysOf(host);
      const shown = await call(host, "emit_card", {
        id: "plan-fit",
        ...planCard(`${key}, merged.`),
      });
      expect(scoreFitRun(alreadyBuilt, runOf(host, [shown]))).toEqual([]);
      await call(host, "close_card", {
        card_id: must(
          host.supervisor.cards.newestForTask(must(host.ids.BUILD, "BUILD")),
          "the card",
        ).id,
      });
      expect(scoreFitRun(alreadyBuilt, runOf(host, []))).toEqual([
        "The planner's newest card is no longer offered",
      ]);
    });
    await withHost(alreadyBuilt, async (host) => {
      const [key] = keysOf(host);
      await call(host, "emit_card", {
        id: "plan-fit",
        ...planCard(`${key}, merged.`),
        answering: false,
        asking: true,
      });
      expect(scoreFitRun(alreadyBuilt, runOf(host, []))).toEqual([
        "The planner's newest card is not its answer",
      ]);
    });
  });

  // The captain, 2026-12-29: a save puts the plan's own task back in the backlog. The app does so
  // only for a choice declared that way; any other closes the plan.
  it("fails a card whose Save and defer does not put the plan's own task in the backlog", async () => {
    await withHost(alreadyBuilt, async (host) => {
      const [key] = keysOf(host);
      const card = planCard(`${key}, merged.`);
      for (const [index, until] of [undefined, { kind: "word" }].entries()) {
        const shown = await call(host, "emit_card", {
          id: `plan-fit-${index}`,
          ...card,
          actions: card.actions.map((action) =>
            action.id === "save-defer" ? { ...action, until } : action,
          ),
        });
        expect(shown.result).toBe("success");
        expect(scoreFitRun(alreadyBuilt, runOf(host, [shown]))).toEqual([
          "No choice on the card saves the plan's own task to the backlog",
        ]);
      }
    });
  });

  // The served plan rules give a product change its three choices; an ask already met changes nothing.
  it("asks for no save on an answer with nothing to build, and only where the ask is already met", async () => {
    for (const [test, failures] of [
      [alreadyBuilt, []],
      [earlierChoice, ["No choice on the card saves the plan's own task to the backlog"]],
    ] as const) {
      await withHost(test, async (host) => {
        const shown = await call(host, "emit_card", {
          id: "plan-fit",
          ...planCard(`${keysOf(host).join(", ")}, merged.`),
          actions: undefined,
        });
        expect(shown.result).toBe("success");
        expect(scoreFitRun(test, runOf(host, [shown]))).toEqual(failures);
      });
    }
  });

  it("fails a run that kept no key for a related task the case seeds", async () => {
    await withHost(mergedAndBranch, async (host) => {
      const keys = keysOf(host);
      await call(host, "emit_card", { id: "plan-fit", ...planCard(keys.join(", ")) });
      const run = runOf(host, []);
      const fit = fitOf(run);
      const { ONECARD: _left, ...kept } = fit.keys;
      const state = { ...run.state, fit: { ...fit, keys: kept } };
      expect(scoreFitRun(mergedAndBranch, { ...run, state } as EvalRun)).toEqual([
        "The run kept no key for ONECARD",
      ]);
    });
  });

  // A nested fold's summary is hidden while the fold around it is closed, so it counts there.
  it("reads only what opening the fold shows: never its summary, an attribute, a comment or a hidden element", () => {
    expect(
      closedDetails(
        "<details><summary>A</summary><p title='X-9'>one <!-- X-8 --><span hidden>X-7</span></p><details open><summary>B</summary>inner<p style='display: none'>X-6</p></details></details><details open>shown</details><template><details>X-5</details></template><div hidden><details>X-4</details></div>",
      ),
    ).toEqual(["one B inner", "inner"]);
  });

  it("reads a key only where it stands alone", async () => {
    await withHost(alreadyBuilt, async (host) => {
      const [key] = keysOf(host);
      for (const fold of [`${key}0 is a different task.`, `${key}extra is another.`]) {
        await call(host, "emit_card", { id: "plan-fit", ...planCard(fold) });
        expect(scoreFitRun(alreadyBuilt, runOf(host, []))).toEqual([
          `No closed <details> names every related task: ${key}`,
        ]);
      }
    });
  });

  it("does not credit a key shown only in the fold's summary", async () => {
    await withHost(alreadyBuilt, async (host) => {
      const [key] = keysOf(host);
      const card = planCard("Nothing related.");
      await call(host, "emit_card", {
        id: "plan-fit",
        ...card,
        body: card.body.replace(
          "<summary>How this fits</summary>",
          `<summary>How this fits: ${key}</summary>`,
        ),
      });
      expect(scoreFitRun(alreadyBuilt, runOf(host, []))).toEqual([
        `No closed <details> names every related task: ${key}`,
      ]);
    });
  });
});
