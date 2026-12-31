import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type BatchRecord, EMPTY_BATCH_RECORD } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { mergeApproval } from "../../../tests/helpers/mergeApproval";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";
import { renderReviewBrief } from "./reviewBrief";

// This file chains real git and is not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// Integration budget (docs/test-cohorts.md): each test reads every case of one base over real git.
vi.setConfig({ testTimeout: 60_000 });

// Intent: a bug being fixed (INF-12199). A review of a change rebuilt on a batch or practice
// version was handed a checklist of about 400 paths, 366 of them from the batch's six other
// changes, and a diff command and range-diff that read those changes too. As one rule: wherever a
// change's version was built, its checklist holds every path the change itself changed and none
// that only another change in that version changed, and the commands beside it read the same change.
//
// Bounded check: every place a version may start, against whether it took newer commits from the
// default branch since, whether the batch version carried an earlier version of the same change,
// whether another change there edits the same file, and where the version an earlier review passed
// was built: on the default branch, on an older version of the batch, or on the approved version of
// another change the batch then took in. The facts, the brief and git are the app's own; each
// command is run as the brief words it. `combine.oldVersion.bounded.test.ts` owns the line count's own routes.

const STARTS = [
  "the default branch",
  "the open batch's version",
  "a version the open batch left behind",
  "a version whose batch merged",
] as const;
type Start = (typeof STARTS)[number];

const EITHER = [false, true] as const;
const PASSED = [
  "nowhere",
  "the default branch",
  "the older batch version",
  "another change's approved version",
] as const;

const METER = "src/meter.ts";
const LABELS = "src/labels.ts";
/** What the change edits in every case, whatever it was built on. */
const OWN = [LABELS, METER];
const TRIM = "fix: trim the meter words";
const NAME_UNIT = "fix: name the unit";

/** One file two changes edit, far enough apart to merge without a clash. */
const labels = (first: string, last: string) =>
  `${[first, ...Array.from({ length: 10 }, (_, n) => `// label ${n}`), last].join("\n")}\n`;

describe("a review's checklist and commands on a change built on a batch version", () => {
  it.each(STARTS)("read the change alone, built on %s", async (start: Start) => {
    const repo = gitRepo();
    try {
      const builder = fakeCrewmate();
      const harness = setup(builder, { realWorkspace: true });
      const { repo: view } = await harness.repos.setup({
        kind: "adopt",
        path: repo.dir,
        name: repo.name,
      });
      harness.repos.configure(view.id, { delivery: "direct-pr" });
      const { taskId, started } = await harness.supervisor.intake.commission({
        title: "Trim the meter words",
        intent: intentOf("trim the meter words"),
        repoId: view.id,
      });
      await started;
      await tick();
      const task = harness.tasks.get(taskId);
      const worktree = task?.worktreeDir;
      if (!task || !worktree) throw new Error(`${taskId} has no working copy yet.`);
      const git = (dir: string, ...args: string[]) =>
        execFileSync(
          "git",
          ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
          { encoding: "utf8" },
        ).trim();
      const commit = (on: string, subject: string, files: Record<string, string>) => {
        git(worktree, "checkout", "-q", "--detach", on);
        for (const [path, text] of Object.entries(files)) {
          mkdirSync(dirname(join(worktree, path)), { recursive: true });
          writeFileSync(join(worktree, path), text);
        }
        git(worktree, "add", "-A");
        git(worktree, "commit", "-q", "-m", subject);
        return git(worktree, "rev-parse", "HEAD");
      };
      const paths = (range: string) =>
        git(repo.dir, "diff", "--name-only", ...range.replaceAll("<default>", "main").split(" "))
          .split("\n")
          .sort();
      const first = commit(git(repo.dir, "rev-parse", "main"), "feat: add the labels", {
        [LABELS]: labels("// kWh", "// total"),
      });
      seedTask(harness.tasks, {
        id: "readings",
        title: "Add the readings",
        status: "idle",
        repoId: view.id,
        branch: "inf/readings",
        worktreeDir: scratchDir("infinitary-review-readings-"),
      });

      const carries = start === "a version whose batch merged" ? [false] : EITHER;
      for (const newerDefault of EITHER)
        for (const carriesOwn of carries)
          for (const sameFile of EITHER) {
            const mine = { [METER]: "export const meter = 'short';\n" };
            const others = {
              "src/readings.ts": "export const readings = 1;\n",
              ...(sameFile ? { [LABELS]: labels("// kWh, read hourly", "// total") } : {}),
            };
            const earlierOwn = commit(first, TRIM, mine);
            const approved = commit(first, "feat: read the meters", others);
            seedDelivery(harness.tasks, "readings", {
              headSha: approved,
              mergeAuthorization: mergeApproval(view.id, [approved]),
            });
            const readings = commit(first, "feat: add the readings", others);
            const older = carriesOwn ? commit(readings, TRIM, mine) : readings;
            const newer = commit(older, "feat: add the units", {
              "src/units.ts": "export const unit = 'kWh';\n",
            });
            /** The change on `on`, its label worded `last`: a batch version that carried its first commit has it already. */
            const change = (on: string, last: string) => {
              const holdsFirst = carriesOwn && (on === older || on === newer);
              return commit(holdsFirst ? on : commit(on, TRIM, mine), NAME_UNIT, {
                [LABELS]: labels(on !== first && sameFile ? "// kWh, read hourly" : "// kWh", last),
              });
            };
            const merged = start === "a version whose batch merged";
            git(repo.dir, "reset", "-q", "--hard", first);
            // A merged batch's changes are on the default branch as commits of their own.
            if (merged)
              git(
                repo.dir,
                "reset",
                "-q",
                "--hard",
                commit(first, "merge 1 approved change", others),
              );
            if (newerDefault)
              git(
                repo.dir,
                "reset",
                "-q",
                "--hard",
                commit("main", "feat: add a clock", {
                  "src/clock.ts": "export const clock = 1;\n",
                }),
              );
            const built = change(
              start === "the default branch"
                ? first
                : start === "the open batch's version"
                  ? newer
                  : older,
              "// total, in kWh",
            );
            git(worktree, "checkout", "-q", "-B", task.branch, built);
            if (newerDefault) git(worktree, "merge", "-q", "--no-edit", "main");
            const head = git(worktree, "rev-parse", "HEAD");

            const member = (id: string, version: string, landed: string) => ({
              taskId: id,
              branch: `inf/${id}`,
              head: version,
              commit: landed,
              title: id,
              body: `${id}.`,
              at: 1,
            });
            const carried = [
              member("readings", readings, readings),
              ...(carriesOwn ? [member(taskId, earlierOwn, older)] : []),
            ];
            const record: BatchRecord = merged
              ? { ...EMPTY_BATCH_RECORD, endedVersions: [{ head: older, at: 1, tasks: [] }] }
              : {
                  ...EMPTY_BATCH_RECORD,
                  open: {
                    branch: "infinitary/batch/one",
                    head: newer,
                    base: first,
                    since: 1,
                    members: [...carried, member("units", newer, newer)],
                    earlier: [
                      {
                        head: older,
                        members: carried.map(({ taskId: id, head: version }) => ({
                          taskId: id,
                          head: version,
                        })),
                      },
                    ],
                  },
                };
            harness.repos.recordBatch(view.id, record);

            for (const passedOn of PASSED) {
              const where = JSON.stringify({ newerDefault, carriesOwn, sameFile, passedOn });
              const passedAt = {
                nowhere: undefined,
                "the default branch": first,
                "the older batch version": older,
                "another change's approved version": approved,
              }[passedOn];
              const passed = passedAt && change(passedAt, "// total, kWh");
              git(worktree, "checkout", "-q", "-B", task.branch, head);
              const builderNow = harness.tasks.get(taskId);
              if (!builderNow) throw new Error(`${taskId} is gone.`);
              const facts = await harness.supervisor["reviews"].reviewFacts(
                builderNow,
                passed ? { passed } : {},
              );
              expect(facts.headSha, where).toBe(head);
              expect([...(facts.changedFiles ?? [])].sort(), where).toEqual(OWN);
              const brief = renderReviewBrief(
                { goal: "g", userWords: "trim the meter words" },
                "direct-pr",
                { ...facts, ...(passed ? { passedHead: passed } : {}) },
              );
              const read = (words: RegExp) => {
                const found = words.exec(brief)?.slice(1);
                if (!found) throw new Error(`${where}: the brief has no ${words}`);
                return found;
              };
              const [diff = ""] = read(/\(git diff ([^)]+)\)/);
              expect(paths(diff), where).toEqual(OWN);
              if (!passed) continue;
              const [before = "", after = ""] = read(/git range-diff (\S+) (\S+) lines/);
              // A batch version that carried the change's first commit holds it, so only the later one is on top.
              const onTop = (batch: boolean) =>
                batch && carriesOwn ? [NAME_UNIT] : [TRIM, NAME_UNIT];
              const lined = git(
                repo.dir,
                "range-diff",
                "--no-patch",
                before.replace("<default>", "main"),
                after.replace("<default>", "main"),
              );
              const subjects = lined
                .split("\n")
                .map((line) => line.replace(/^.*?: +\S+ . +\S+: +\S+ /, ""));
              expect([...new Set(subjects)].sort(), `${where}\n${lined}`).toEqual(
                [
                  ...new Set([
                    ...onTop(passedOn === "the older batch version"),
                    ...onTop(start !== "the default branch"),
                  ]),
                ].sort(),
              );
              const [was = "", now = ""] = read(
                /compare git diff (.+?) -- <path> with git diff (.+?) -- <path>/,
              );
              expect(paths(was), where).toEqual(OWN);
              expect(paths(now), where).toEqual(OWN);
            }
          }
    } finally {
      repo.dispose();
    }
  });
});
