import { randomUUID } from "node:crypto";
import type { RepoView } from "@shared/repos";
import type { NameTasks } from "../batches/batchNames";
import { lackingFiles, type NameFilesOn } from "../batches/nameRules";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskGraph } from "../tasks/taskGraph";
import { TaskService } from "../tasks/taskService";
import { SUPERVISOR_STEER } from "./crewRuntime";
import type { CrewSupervisor } from "./crewSupervisor";

/** How many files of each kind a brief names; the crewmate searches for the rest itself. */
const NAMED = 40;

/**
 * The crew tasks behind a change of a project's batch branch name (docs/forge.md, "A new name
 * waits for the checks"): one adds the new name to the rules, one takes the old name out. A
 * task's whole brief is its goal, so another name replaces all of it.
 */
export function batchNameTasks({
  tasks,
  supervisor,
  now,
}: {
  tasks: TaskService;
  supervisor: () => Pick<CrewSupervisor, "steer" | "settling" | "facts" | "watch">;
  now: () => number;
}): NameTasks {
  const file = (repo: RepoView, title: string, goal: string, into: string | undefined) => {
    const record = tasks.create({
      id: randomUUID().slice(0, 8),
      kind: "work",
      title,
      goal,
      // i18n-exempt: served to the crewmate, a model, never shown
      prompt: `Goal: ${goal}`,
      repoId: repo.id,
      shape: { kind: "unclear", kind_source: "none", ...(into ? { into } : {}) },
      startPolicy: "when-ready",
      status: "open",
      actor: "host",
    });
    supervisor().facts.broadcastCrewCounts();
    void supervisor().watch.sweepGates(now());
    return { id: record.id, key: record.key };
  };
  return {
    add: (repo, names, files, taskId) => {
      const title = addTitle(names.name);
      const goal = addGoal(repo, names, files);
      const into = ownBranch(files, addingOn(files));
      const open = taskId === undefined ? undefined : tasks.get(taskId);
      // Started work keeps the branch it goes into, so a change on another branch is another task.
      if (!open || TaskService.isClosed(open) || open.shape?.into !== into)
        return file(repo, title, goal, into);
      tasks.updateFields(open.id, { title, goal }, "host");
      if (started(open))
        void supervisor()
          .steer.steerInternal(
            open.id,
            // i18n-exempt: served to the crewmate, a model, never shown
            `The captain chose another batch branch name while you work: ${names.name}. It replaces the name you were adding; take that one out again wherever you put it. Your goal now reads:\n\n${goal}`,
            SUPERVISOR_STEER,
          )
          .catch((caught: unknown) => console.warn("[batches] a new name's steer:", caught));
      return { id: open.id, key: open.key };
    },
    remove: (repo, names, files) =>
      file(
        repo,
        removeTitle(names.name),
        removeGoal(repo, names, files),
        ownBranch(files, namingOn(files)),
      ),
    withdraw: (taskId) => {
      const record = tasks.get(taskId);
      if (!record || TaskService.isClosed(record)) return;
      // The captain's own choice in Settings ended it, so it passes the holds their Drop task passes.
      void supervisor()
        .settling.drops.drop(taskId, { actor: "captain", reason: "cancelled" })
        .then((outcome) => {
          if (!outcome.ok) console.warn(`[batches] ${taskId} was not withdrawn: ${outcome.text}`);
        })
        .catch((caught: unknown) => console.warn(`[batches] withdrawing ${taskId}:`, caught));
    },
    stands: (taskId) => {
      const record = tasks.get(taskId);
      if (!record) return "closed";
      if (TaskGraph.workMerged(record)) return "merged";
      return TaskService.isClosed(record) ? "closed" : "open";
    },
  };
}

function started(record: TaskRecord): boolean {
  return record.status === "active";
}

// i18n-exempt: a task's title, saved in the record as the crew's titles are
const addTitle = (name: string) => `Add ${name} to the checks`;
// i18n-exempt: a task's title, saved in the record as the crew's titles are
const removeTitle = (name: string) => `Take ${name} out of the checks`;

function listed(paths: readonly string[]): string[] {
  const rest = paths.length - NAMED;
  return [
    ...paths.slice(0, NAMED).map((path) => `- ${path}`),
    // i18n-exempt: served to the crewmate, a model, never shown
    ...(rest > 0 ? [`- and ${rest} more, which a search for the name finds`] : []),
  ];
}

/** The files of each branch, as a brief lists them. */
function found(files: readonly NameFilesOn[], name: string): string[] {
  return files.flatMap(({ branch, checksOld, othersOld }) => [
    ...(checksOld.length
      ? // i18n-exempt: served to the crewmate, a model, never shown
        [`Check files on ${branch} that name ${name}:`, ...listed(checksOld)]
      : []),
    ...(othersOld.length
      ? // i18n-exempt: served to the crewmate, a model, never shown
        [`Other files on ${branch} that name ${name}:`, ...listed(othersOld)]
      : []),
  ]);
}

/** What the project's files cannot show: rules kept on the host itself. */
function hostRules(repo: RepoView): string {
  const kind = repo.host?.kind;
  // i18n-exempt: served to the crewmate, a model, never shown
  const where =
    kind === "github"
      ? "the repository's rule sets and its environments' deployment branch rules. Classic branch protection and the settings of a check service outside GitHub may be out of your reach"
      : kind === "gitlab"
        ? "the project's protected branches and push rules. The settings of a check service outside GitLab may be out of your reach"
        : "the branch rules you can read. The settings of a check service outside it may be out of your reach";
  // i18n-exempt: served to the crewmate, a model, never shown
  return `Some rules live on the host and in no file. Read ${where}; name in your report each kind you could not read. Before you edit any rule there, ask the captain on a card that names the rule and the exact change.`;
}

const ONLY_RULES =
  // i18n-exempt: served to the crewmate, a model, never shown
  "A rule may write the name as a pattern, with its slashes escaped, or without its last mark. Leave alone a mention that decides nothing, such as a changelog's or a test's own data, unless it would now be wrong.";

/** The branches whose check files lack the new name; where no check file does, those that name the old one at all. */
function addingOn(files: readonly NameFilesOn[]): string[] {
  const lacking = files.filter((on) => lackingFiles([on]).length > 0);
  return lacking.length ? lacking.map(({ branch }) => branch) : namingOn(files);
}

function namingOn(files: readonly NameFilesOn[]): string[] {
  return files
    .filter(({ checksOld, othersOld }) => checksOld.length > 0 || othersOld.length > 0)
    .map(({ branch }) => branch);
}

/** The branch the task's own change goes into, where that is not the one the project's work goes into. */
function ownBranch(files: readonly NameFilesOn[], on: readonly string[]): string | undefined {
  return on[0] === files[0]?.branch ? undefined : on[0];
}

/** Which branch the change is for: a change reaches one branch, and some rules run from the default one's copy. */
function intoBranches(files: readonly NameFilesOn[], on: readonly string[]): string {
  const [into, other] = files.map(({ branch }) => branch);
  if (!other) return "";
  // i18n-exempt: served to the crewmate, a model, never shown
  const why = `Batches go into ${into}, but some rules run from the copy on ${other}, the host's default branch.`;
  const [own, second] = on;
  return second
    ? // i18n-exempt: served to the crewmate, a model, never shown
      `${why} Both need this change and yours goes into ${own} alone: file a follow-up for the same change to the files listed on ${second}, as work that goes into ${second}.`
    : // i18n-exempt: served to the crewmate, a model, never shown
      `${why} The change is needed on ${own ?? into}, so yours goes into that branch.`;
}

function paragraphs(...lines: readonly string[]): string {
  return lines.filter(Boolean).join("\n");
}

// i18n-exempt: served to the crewmate, a model, never shown
export const ON_BATCHES_NAMED = "a batch branch starting with";
/** The two briefs' first words, which say which task it is and both names. */
export const NAME_TASK_OPENS = {
  // i18n-exempt: served to the crewmate, a model, never shown
  add: (project: string, before: string, name: string) =>
    `Every check and rule of ${project} that runs on ${ON_BATCHES_NAMED} ${before} also runs on one starting with ${name}, and ${before} keeps working.`,
  // i18n-exempt: served to the crewmate, a model, never shown
  remove: (project: string, name: string, inUse: string) =>
    `No check or rule of ${project} names ${name} any more, and each still runs on ${ON_BATCHES_NAMED} ${inUse}.`,
};

export function addGoal(
  repo: RepoView,
  { before, name }: { before: string; name: string },
  files: readonly NameFilesOn[],
): string {
  // i18n-exempt: served to the crewmate, a model, never shown
  return paragraphs(
    `${NAME_TASK_OPENS.add(repo.name, before, name)} The captain chose ${name} in Settings as the project's next batch branch name; batches keep ${before} until your change merges and each check file below holds both names.`,
    ...found(files, before),
    `Add ${name} beside ${before} in each check file; never replace it, since open batches still use it. In a check file whose mention decides nothing, add the new name to that mention too, so the app can see the file is done.`,
    ONLY_RULES,
    intoBranches(files, addingOn(files)),
    hostRules(repo),
  );
}

export function removeGoal(
  repo: RepoView,
  { name, inUse }: { name: string; inUse: string },
  files: readonly NameFilesOn[],
): string {
  // i18n-exempt: served to the crewmate, a model, never shown
  return paragraphs(
    `${NAME_TASK_OPENS.remove(repo.name, name, inUse)} The project's batches start with ${inUse} now, one of them merged with its checks passed, and no batch or branch starts with ${name}.`,
    ...found(files, name),
    `Take out only ${name}; ${inUse} stays in every rule. First check again that no branch where the project lives starts with ${name}; if one does, change nothing and report it.`,
    ONLY_RULES,
    intoBranches(files, namingOn(files)),
    `Say on your merge card, in plain words, that anyone else who runs Infinitary on this project with ${name} as its batch branch name loses these checks on their batches once this merges.`,
    hostRules(repo),
  );
}
