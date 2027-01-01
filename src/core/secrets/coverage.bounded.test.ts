import { expect, it } from "vitest";
import { coverageOf } from "./coverage";
import { ProjectUses } from "./projectUses";
import { type TaskUseSecret, TaskUses } from "./taskUses";

// Intent: INF-18860, from INF-18856's approved plan ("a run starts with no
// card only when every secret it names is covered for its task or its project
// or set to Always allowed"; docs/secrets.md, "For this project"). A mix of
// yeses covers a run, a yes to an earlier record covers nothing, and a yes to
// another task, project or computer covers nothing.
//
// A bounded check on the real TaskUses, ProjectUses and coverageOf. Bound: two
// secrets, each with one of the 11 yeses below, for a run naming the first,
// the second or both, by a task in project A, in project B or in none, on
// this computer or one that runs work, with the administrator's policy off and
// on: 4,356 runs. A saved Never or Ask is settings.projectYes.test.ts's.

const TASK = "task-a1";
const WORK = "work-mac";

const YESES = [
  "none",
  "always",
  "task here",
  "task on the work computer",
  "another task here",
  "task here, earlier version",
  "project A",
  "project B",
  "project A, earlier version",
  "project A, another secret of the same version",
  "task and project A",
] as const;
type Yes = (typeof YESES)[number];

const now = (ref: string): TaskUseSecret => ({ ref, version: 2, revision: `${ref}-r2` });
const earlier = (ref: string): TaskUseSecret => ({ ref, version: 1, revision: `${ref}-r1` });
const sameVersion = (ref: string): TaskUseSecret => ({ ref, version: 2, revision: `${ref}-old` });

/** Which run each yes lets one secret into, worked out from its name alone. */
function covers(yes: Yes, project: string | undefined, computer: string | undefined, off: boolean) {
  const byTask = (yes === "task here" || yes === "task and project A") && computer === undefined;
  const byProject =
    !off &&
    (((yes === "project A" || yes === "task and project A") && project === "a") ||
      (yes === "project B" && project === "b"));
  return {
    setting: yes === "always" && !off,
    task: byTask || (yes === "task on the work computer" && computer === WORK),
    project: byProject,
  };
}

function give(yes: Yes, ref: string, tasks: TaskUses, projects: ProjectUses) {
  const task = (secret: TaskUseSecret, of = TASK, computer?: string) =>
    tasks.grant({
      task: of,
      ...(computer ? { computer: { id: computer, label: computer } } : {}),
      program: "sh",
      secrets: [secret],
    });
  switch (yes) {
    case "task here":
      return task(now(ref));
    case "task on the work computer":
      return task(now(ref), TASK, WORK);
    case "another task here":
      return task(now(ref), "task-a2");
    case "task here, earlier version":
      return task(earlier(ref));
    case "project A":
      return projects.grant("a", [now(ref)]);
    case "project B":
      return projects.grant("b", [now(ref)]);
    case "project A, earlier version":
      return projects.grant("a", [earlier(ref)]);
    case "project A, another secret of the same version":
      return projects.grant("a", [sameVersion(ref)]);
    case "task and project A":
      task(now(ref));
      return projects.grant("a", [now(ref)]);
  }
}

it("needs no card exactly when each secret it names has a yes of its own for this run", () => {
  let runs = 0;
  for (const first of YESES)
    for (const second of YESES)
      for (const project of ["a", "b", undefined])
        for (const computer of [undefined, WORK])
          for (const off of [false, true]) {
            const taskUses = new TaskUses(() => 0);
            const projectUses = new ProjectUses(() => 0);
            const given = { key: first, token: second };
            for (const [ref, yes] of Object.entries(given)) give(yes, ref, taskUses, projectUses);
            const facts = {
              taskUses,
              projectUses,
              alwaysAllowed: () =>
                off ? [] : Object.keys(given).filter((ref) => given[ref as "key"] === "always"),
              projectOf: () => (off ? undefined : project),
            };
            for (const named of [["key"], ["token"], ["key", "token"]] as const) {
              runs += 1;
              const each = named.map((ref) => covers(given[ref], project, computer, off));
              const covered = each.every((one) => one.setting || one.task || one.project);
              // The setting alone is the saved decision's own reading.
              const settingAlone = each.every((one) => one.setting);
              const by = each.some((one) => !one.setting && !one.task) ? "project" : "task";
              const expected = covered && !settingAlone ? by : undefined;
              const answer = coverageOf(facts, TASK, computer, named.map(now))?.by;
              if (answer !== expected)
                expect({ given, project, computer, off, named, answer }).toEqual({
                  answer: expected,
                });
            }
          }
  expect(runs).toBe(11 * 11 * 3 * 2 * 2 * 3);
});
