/**
 * Bounded check of the rule (outside issue #2427): a task given a branch never
 * has its own pull request opened, offered or merged onto another branch,
 * unless the captain's words pass that, or it goes onto the task's own branch,
 * whose change goes into the given one.
 *
 * Every door a request passes, onto every kind of branch, under every kind of
 * override runs here on the real code. What each case must do is worked out
 * below from the rule alone.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { HoldOverride } from "@shared/holds";
import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { HEAD, onGitHub, openPull } from "../../../tests/helpers/mergeReviewsHarness";
import {
  FakeForge,
  insertDirectPrTask,
  insertTask,
  setup,
} from "../../../tests/helpers/prCiHarness";
import { original, saved } from "../../../tests/helpers/savedStory";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ForgeChange } from "../forge";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import type { ChangeChecks } from "./changeChecks";
import { ChangeContext, type ChangeDeliveryOptions } from "./changeContext";
import { ChangeMerge } from "./changeMerge";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts.md): real git, the slowest case under a second.
vi.setConfig({ testTimeout: 5_000 });

const TASK = "ab12cd34";
const OWN = `fm/task-${TASK}`;
const EXTRA = `${OWN}-extra`;
const OLDER = "0000000000000000000000000000000000000000";

/** The branch each task here was given, or none, for a task that follows its project. */
const GIVEN = ["release", undefined];
const BASES = ["release", "main", "staging", OWN];
const OVERRIDES = {
  none: undefined,
  "for the task": { holds: ["other-branch"], until: "task" },
  "for this version": { holds: ["other-branch"], until: "version" },
  "for an older version": { holds: ["other-branch"], until: "version", head: OLDER },
  "for another hold": { holds: ["checks"], until: "task" },
} satisfies Record<string, Pick<HoldOverride, "holds" | "until" | "head"> | undefined>;
type Said = keyof typeof OVERRIDES;
const PASSES: Said[] = ["for the task", "for this version"];

type Case = { given: string | undefined; base: string; said: Said };
/** The rule itself. */
const mayGo = ({ given, base, said }: Case) =>
  !given || base === given || base === OWN || PASSES.includes(said);

const shapeOf = (given: string | undefined) =>
  given ? { shape: { kind: "implement" as const, into: given } } : {};
const overridden = (tasks: TaskService, said: Said, version = original) => {
  const override: Partial<HoldOverride> | undefined = OVERRIDES[said] && {
    ...OVERRIDES[said],
    ...(said === "for this version" ? { head: version } : {}),
  };
  if (override)
    seedDelivery(tasks, TASK, {
      override: { words: "Put it there.", at: 1, ...override } as HoldOverride,
    });
};
/** A merge past the host's branch rules goes only where the work goes, which no override widens. */
const PAST_RULES = "merging it past the branch rules";
const mayGoPastRules = ({ given, base }: Case) => base === (given ?? "main");

/** The branch a request comes from: one onto the task's own branch comes from another of its branches. */
const from = (base: string) => (base === OWN ? EXTRA : OWN);

/** Each door answers whether the request went through it. */
const DOORS: Record<string, (at: Case) => Promise<boolean>> = {
  "opening a pull request": async ({ given, base, said }) => {
    const forge = new FakeForge();
    forge.change = null;
    const { tasks, repos, service } = setup({ forge });
    await insertDirectPrTask(tasks, repos, shapeOf(given));
    // Nothing is open yet, so the version is read from the branch itself.
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", tasks.get(TASK)?.repoDir ?? "", ...args], { stdio: "pipe" });
    git("branch", from(base));
    overridden(tasks, said, git("rev-parse", from(base)).toString().trim());
    const answer = await service.publication.open(TASK, {
      title: "fix: ship it",
      body: "why",
      branch: from(base),
      base,
    });
    expect(answer.startsWith("Nothing was opened")).toBe(forge.bases.length === 0);
    return forge.bases.length === 1;
  },
  "writing to one already open": async ({ given, base, said }) => {
    const forge = new FakeForge();
    forge.change = {
      ...(forge.change as ForgeChange),
      branch: from(base),
      headSha: original,
      base,
    };
    const { tasks, repos, service } = setup({ forge });
    await insertDirectPrTask(tasks, repos, shapeOf(given));
    overridden(tasks, said);
    await service.publication.open(TASK, {
      title: "fix: ship it, reworded",
      body: "why",
      branch: from(base),
    });
    return forge.calls.some((call) => call.startsWith("updateChangeBody"));
  },
  "showing its merge card": async ({ given, base, said }) => {
    const at = await saved("github", undefined, undefined, shapeOf(given));
    at.forge.change = { ...(at.forge.change as ForgeChange), base };
    overridden(at.tasks, said);
    return at.service.publication.completionPresentation(TASK, 1).then(
      () => true,
      (error: Error) => {
        expect(error.message).toContain(`goes into ${base}`);
        return false;
      },
    );
  },
  "merging it from its saved review": (at) => mergedFromReview(at, false),
  [PAST_RULES]: (at) => mergedFromReview(at, true),
  "merging it on the captain's click": (at) => merged(at, false),
  "merging it in a project that merges by itself": (at) => merged(at, true),
};

async function mergedFromReview({ given, base, said }: Case, skips: boolean): Promise<boolean> {
  const at = await onGitHub(given ? { into: given } : undefined);
  at.host.pull = openPull({ base, branch: from(base), ...(skips ? { readiness: "blocked" } : {}) });
  at.forge.change = { ...(at.forge.change as ForgeChange), branch: from(base), base };
  at.forge.atHead[HEAD] = [{ name: "build", state: "success" }];
  if (skips) {
    const answer = await at.service.checkTool.checkForCrew(TASK, at.skipInput());
    if (answer.startsWith("Merge review refused")) {
      expect(answer).toContain(`merges into ${base}`);
      return false;
    }
  } else await at.prepare();
  const review = at.reviews().find((item) => Boolean(item.skips) === skips);
  if (!review) throw new Error("no review stored");
  overridden(at.tasks, said, HEAD);
  await at.service.reviews.mergeReview(TASK, review.id, {
    head: HEAD,
    prNumber: 23,
    unattended: false,
    beforeDispatch: () => undefined,
  });
  return (
    at.putInSkippingRules.mock.calls.length +
      at.forge.calls.filter((call) => call.startsWith("putIn")).length ===
    1
  );
}

async function merged({ given, base, said }: Case, unattended: boolean): Promise<boolean> {
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true });
  const root = scratchDir("infinitary-other-branch-");
  const repos = new RepoRegistry(db, join(root, "fleet"));
  seedProject(db, {
    id: "repo-meter",
    name: "meter",
    path: root,
    origin: "https://github.com/acme/meter.git",
    delivery: "direct-pr",
  });
  if (unattended) repos.configure("repo-meter", { autonomy: true });
  insertTask(tasks, { repoId: "repo-meter", ...shapeOf(given) });
  overridden(tasks, said);
  const merges: number[] = [];
  const forge = {
    host: "github.com",
    place: "GitHub",
    label: () => "pull request #7",
    url: () => "https://github.com/acme/meter/pull/7",
    defaultBranch: async () => "main",
    putIn: async (change: { number: number }) => {
      merges.push(change.number);
      return { sha: original };
    },
  };
  const context = new ChangeContext({
    tasks: Object.assign(tasks, { changeFor: () => undefined }),
    repos,
    batches: () => ({ standing: () => undefined, enqueue: () => undefined }),
    forgeFor: () => forge,
    now: () => 1,
    validateRange: async () => {},
  } as unknown as ChangeDeliveryOptions);
  const change = { branch: from(base), headSha: original, number: 7, title: "fix: ship it", base };
  const checks = {
    run: async () => ({ checked: { change, forge }, recorded: true, text: "" }),
    reading: () => ({ overall: "green" }),
  } as unknown as ChangeChecks;
  const outcome = await new ChangeMerge(context, checks).merge(TASK, {
    head: original,
    prNumber: 7,
    unattended,
    beforeDispatch: () => undefined,
  });
  expect(outcome.ok).toBe(merges.length === 1);
  return merges.length === 1;
}

describe("a task given a branch puts its pull request into no other", () => {
  for (const [door, goes] of Object.entries(DOORS))
    it.each(GIVEN.flatMap((given) => BASES.map((base) => ({ given: given ?? "none", base }))))(
      `${door}: given $given, onto $base`,
      async ({ given, base }) => {
        const went: Partial<Record<Said, boolean>> = {};
        const asked: Partial<Record<Said, boolean>> = {};
        // A task that follows its project has no branch for an override to pass.
        const words = given === "none" ? (["none"] as const) : (Object.keys(OVERRIDES) as Said[]);
        for (const said of words) {
          const at = { given: given === "none" ? undefined : given, base, said };
          went[said] = await goes(at);
          asked[said] = (door === PAST_RULES ? mayGoPastRules : mayGo)(at);
        }
        expect(went).toEqual(asked);
      },
    );
});
