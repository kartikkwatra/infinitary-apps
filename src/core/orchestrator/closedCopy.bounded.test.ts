import type { UnremovedMounts } from "@shared/folderMounts";
import { describe, expect, it, vi } from "vitest";
import { type SettleWorld, settleWorld } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { type ComputerCopiesSide, retireCopy } from "../computers/copies";
import { FolderHoldsMount } from "../folderMounts";
import { seedTask } from "../tasks/seedTask";
import { CopyInUse } from "../workspace/copyInUse";
import type { SettleOwners } from "./settleOwners";

/**
 * Intent (docs/task-record.md, "After the close answers", from the ask that
 * a close answer without waiting for its working copy; rule 5 from
 * docs/task-retention.md, "What is mounted in a task's folder"; rule 6 from
 * #3565). Six rules:
 *
 * 1. A close answers without waiting for the sweep of what the task left
 *    running, or for its working copy to be saved or removed.
 * 2. A working copy is deleted only once what it holds is saved, unless the
 *    person discarded a task whose copy was already recorded as staying.
 * 3. A copy a close could not save or remove, or that something is mounted
 *    in, is told to the first mate and on the task's record, once for each
 *    reason, and never otherwise.
 * 4. A quit at any point leaves nothing half done: the next start saves and
 *    removes the copy, and the record says so.
 * 5. A copy something is, or may be, mounted in stays, the person's own
 *    discard included, until a try finds nothing mounted there.
 * 6. A copy a program is using stays, whoever asks for its removal, and goes
 *    at a later try that finds it free.
 *
 * A bounded check: every order of up to `BOUND` steps after each way a task
 * closes, on the real close, drop, task record and inbox and the real rule
 * that removes a copy (`retireCopy`), over a copy whose sweep, save and
 * removal end when a step says. What must follow is worked out from the
 * steps alone (`expected`).
 */

const BOUND = 5;

const CLOSES = ["discard", "finish", "failure", "failure with a pull request"] as const;
type Close = (typeof CLOSES)[number];

type Step =
  | "programs end"
  | "saved"
  | "save fails"
  | "removed"
  | "removal fails"
  /** The removal finds something mounted in the copy, or cannot read what is. */
  | "a mount found"
  | "mounts unread"
  /** The system refuses to move the copy, since a program is using it. */
  | "in use"
  /** The copy is gone, and the app quits before the record says so. */
  | "removed, then a quit"
  /** The app quits and starts again. */
  | "restart"
  /** The person discards the closed task. */
  | "discard again";

type Wait = "sweep" | "save" | "removal";
type Why = "unsaved" | "in-use" | "not-removed" | UnremovedMounts;

/** What a step's try meets in place of going well. */
const FAILS: Partial<Record<Step, (tries: number) => Error>> = {
  // Worded anew each time, as git names another temporary file: the inbox
  // drops an exact repeat by itself, so only the rule can keep the same
  // reason from being told twice.
  "save fails": (tries) => new Error(`save fails (try ${tries})`),
  "removal fails": (tries) => new Error(`removal fails (try ${tries})`),
  "a mount found": (tries) => new FolderHoldsMount("mounted", `/not-mounted/try-${tries}`),
  "mounts unread": (tries) => new FolderHoldsMount("unknown", `/not-mounted/try-${tries}`),
  "in use": (tries) => new CopyInUse(`in use (try ${tries})`),
};

/** One task's working copy, whose slow work ends when a step says. */
class Copy {
  there = true;
  saved = false;
  waiting: { on: Wait; end: (step: Step) => void } | undefined;
  private failures = 0;
  private sweep: Promise<void> = Promise.resolve();

  private slow(on: Wait): Promise<void> {
    return new Promise((resolve, reject) => {
      this.waiting = {
        on,
        end: (step) => {
          this.waiting = undefined;
          const failure = FAILS[step];
          if (failure) reject(failure(++this.failures));
          else resolve();
        },
      };
    });
  }

  beginSweep(): Promise<void> {
    this.sweep = this.slow("sweep");
    return this.sweep;
  }

  swept(): Promise<void> {
    return this.sweep;
  }

  /** Nothing the app was doing goes on, and no program it was ending is waited for again. */
  quit(): void {
    this.waiting = undefined;
    this.sweep = Promise.resolve();
  }

  async remove(): Promise<void> {
    if (!this.there) return;
    await this.slow("removal");
    this.there = false;
  }

  readonly side = {
    keep: async (id: string) => {
      if (!this.there) return null;
      await this.slow("save");
      this.saved = true;
      return { ref: `refs/kept/${id}`, sha: "c".repeat(40), dirty: true, unlandedCommits: 1 };
    },
    take: async () => {},
    retire: () => this.remove(),
  } as unknown as ComputerCopiesSide;
}

/** Where the rules leave a closed task after some steps. */
type Expected = {
  there: boolean;
  waiting: Wait | undefined;
  /** The person's discard of a copy that stayed is removing it now. */
  chosen: boolean;
  /** The rule kept the copy once more, so the discard makes the removal itself. */
  forced: boolean;
  /** That removal goes without a save, as the person chose. */
  thrownAway: boolean;
  /** What the first mate has been told since the task was last closed. */
  told: Why[];
  /** Every such line on the task's record. */
  lines: number;
  /** What the last step's discard answers: done now, refused, still removing, or failed. */
  discard?: "ok" | "refused" | "removing" | "failed";
};

const CLOSED: Expected = {
  there: true,
  waiting: "sweep",
  chosen: false,
  forced: false,
  thrownAway: false,
  told: [],
  lines: 0,
};

const STAYS_FOR = {
  "removal fails": "not-removed",
  "a mount found": "mounted",
  "mounts unread": "unknown",
  "in use": "in-use",
} as const;

function stays(at: Expected, why: Why): Expected {
  const known = at.told.includes(why);
  return {
    ...at,
    waiting: undefined,
    told: known ? at.told : [...at.told, why],
    lines: at.lines + (known ? 0 : 1),
  };
}

/** What the rules give after `step`; undefined when that step cannot happen then. */
function expected(from: Expected, step: Step, close: Close): Expected | undefined {
  const { discard: _answered, ...at } = from;
  const restarted: Expected = {
    ...at,
    chosen: false,
    forced: false,
    waiting: at.there ? "save" : undefined,
  };
  switch (step) {
    case "programs end":
      return at.waiting === "sweep" ? { ...at, waiting: "save" } : undefined;
    case "saved":
      return at.waiting === "save" ? { ...at, waiting: "removal" } : undefined;
    case "save fails":
      if (at.waiting !== "save") return undefined;
      return at.chosen
        ? { ...at, waiting: "removal", forced: true, thrownAway: true }
        : stays(at, "unsaved");
    case "removed":
      return at.waiting === "removal"
        ? {
            ...at,
            there: false,
            waiting: undefined,
            chosen: false,
            forced: false,
            ...(at.chosen ? { discard: "ok" as const } : {}),
          }
        : undefined;
    case "removal fails":
    case "a mount found":
    case "mounts unread":
    case "in use":
      if (at.waiting !== "removal") return undefined;
      if (!at.chosen) return stays(at, STAYS_FOR[step]);
      if (step !== "removal fails" && !at.forced) return { ...at, forced: true };
      return {
        ...at,
        waiting: undefined,
        chosen: false,
        forced: false,
        thrownAway: false,
        discard: "failed",
      };
    case "removed, then a quit":
      return at.waiting === "removal"
        ? { ...restarted, there: false, waiting: undefined }
        : undefined;
    case "restart":
      return { ...restarted, thrownAway: at.there ? false : at.thrownAway };
    case "discard again":
      // Nobody can choose to throw away a copy still being saved; a failure's
      // discard then settles its pull request alone.
      if (at.waiting || !at.there)
        return {
          ...at,
          discard: close === "failure with a pull request" && !at.chosen ? "ok" : "refused",
        };
      return { ...at, waiting: "save", chosen: true, told: [], discard: "removing" };
  }
}

const STEPS: readonly Step[] = [
  "programs end",
  "saved",
  "save fails",
  "removed",
  "removal fails",
  "a mount found",
  "mounts unread",
  "in use",
  "removed, then a quit",
  "restart",
  "discard again",
];

/** Every order of `BOUND` steps that can happen after `close`. */
function* orders(close: Close, at = CLOSED, before: readonly Step[] = []): Generator<Step[]> {
  if (before.length === BOUND) {
    yield [...before];
    return;
  }
  for (const step of STEPS) {
    const next = expected(at, step, close);
    if (next) yield* orders(close, next, [...before, step]);
  }
}

/** Lets everything that can go on without another step go on. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Follows a promise without waiting for it. */
function answerOf(promise: Promise<{ ok: boolean }>): () => Expected["discard"] {
  let answer: Expected["discard"] = "removing";
  promise.then(
    (outcome) => {
      answer = outcome.ok ? "ok" : "refused";
    },
    () => {
      answer = "failed";
    },
  );
  return () => answer;
}

async function runOrder(
  world: SettleWorld,
  copies: Map<string, Copy>,
  id: string,
  close: Close,
  steps: readonly Step[],
): Promise<void> {
  const { tasks } = world;
  const copy = new Copy();
  copies.set(id, copy);
  seedTask(tasks, {
    id,
    title: "Correct the meter",
    status: "idle",
    repoId: "project",
    repoDir: "/not-mounted/project",
    worktreeDir: `/not-mounted/worktrees/${id}`,
    branch: `fm/task-${id}`,
  });
  if (close === "failure with a pull request")
    seedDelivery(tasks, id, { prNumber: 1_000 + copies.size, headSha: "a".repeat(40) });
  let owners: SettleOwners = world.restartSettles();
  const restart = () => {
    copy.quit();
    owners = world.restartSettles();
    void owners.closing.retireLeftCopies();
  };

  let closed = false;
  const { closing, drops } = owners;
  const closes: Record<Close, () => Promise<unknown>> = {
    discard: () => drops.drop(id, { actor: "captain", reason: "discarded" }),
    finish: () => closing.closeTask(id, { status: "done", reason: "finished", actor: "firstmate" }),
    failure: async () => closing.closeRecord(id, "failed", "The model stopped.", "host"),
    "failure with a pull request": async () =>
      closing.closeRecord(id, "failed", "The model stopped.", "host"),
  };
  void closes[close]().then(() => {
    closed = true;
  });
  await settle();
  expect(closed, `${id}: the ${close} answers while the copy waits`).toBe(true);

  let at = CLOSED;
  let discard: (() => Expected["discard"]) | undefined;
  const check = (words: string) => {
    const lines = tasks.timeline(id).filter((event) => event.data?.kept === true);
    const told = world.inbox
      .allOfKind("closed-copy-stays")
      .filter((row) => row.ref === id)
      .map((row) => row.facts.mounts ?? row.facts.why);
    expect(
      {
        there: copy.there,
        waiting: copy.waiting?.on,
        record: tasks.get(id)?.workspaceState,
        told,
        lines: lines.length,
      },
      words,
    ).toEqual({
      there: at.there,
      waiting: at.waiting,
      record: at.there ? "present" : "removed",
      told: at.told,
      lines: at.lines,
    });
    expect(copy.there || copy.saved || at.thrownAway, `${words}: its work is saved`).toBe(true);
    if (at.discard) expect(discard?.(), words).toBe(at.discard);
  };

  const run = async (step: Step) => {
    const next = expected(at, step, close);
    if (!next) throw new Error(`${step} cannot happen here`);
    at = next;
    if (step === "discard again")
      discard = answerOf(owners.drops.drop(id, { actor: "captain", reason: "discarded" }));
    else if (step === "restart") restart();
    else if (step === "removed, then a quit") {
      copy.there = false;
      restart();
    } else copy.waiting?.end(step);
    await settle();
  };

  check(`${close}`);
  for (const [index, step] of steps.entries()) {
    await run(step);
    check([close, ...steps.slice(0, index + 1)].join(" > "));
  }
  // Whatever came before, the next start puts the copy away, with nothing left to do.
  for (const step of ["restart", "saved", "removed"] as const)
    if (expected(at, step, close)) await run(step);
  check([close, ...steps, "and the next start goes well"].join(" > "));
  expect(copy.there).toBe(false);
}

describe("a closed task's working copy, behind the close's answer", () => {
  for (const close of CLOSES)
    it(`after a ${close}, is saved before it goes, told when it stays and never forgotten, for every order of up to ${BOUND} steps (bounded check)`, async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const copies = new Map<string, Copy>();
      const copyOf = (id: string) => {
        const copy = copies.get(id);
        if (!copy) throw new Error(`no copy for ${id}`);
        return copy;
      };
      const world = settleWorld({
        leftovers: {
          begin: (id) => copyOf(id).beginSweep(),
          settled: (id) => copies.get(id)?.swept() ?? Promise.resolve(),
        },
      });
      // Each task's crewmate has already left its conversation.
      world.live.runtime = undefined;
      world.retireCopy = async ({ taskId }) => {
        const retired = await retireCopy(copyOf(taskId).side, taskId, {
          home: async () => "/not-mounted/project",
        });
        if (retired.outcome === "nowhere") throw new Error("the home keeps every save");
        return retired;
      };
      world.removeCopy = ({ taskId }) => copyOf(taskId).remove();
      let count = 0;
      for (const steps of orders(close)) {
        count += 1;
        await runOrder(world, copies, `${close.replaceAll(" ", "-")}-${count}`, close, steps);
      }
      expect(count).toBeGreaterThan(100);
      // Five times the slowest close's fastest run on a Linux check machine, 5.6 s (docs/test-cohorts.md, "Budgets").
    }, 30_000);
});
