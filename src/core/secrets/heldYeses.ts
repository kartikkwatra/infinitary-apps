import type { AllowWhy } from "@shared/allowMenu";
import { type Coverage, type CoverageFacts, coverageOf, stillCovered } from "./coverage";
import type { UseJournal } from "./journal";
import { type ProjectUse, ProjectUses, type YesProject } from "./projectUses";
import type { SavedProjectUses } from "./savedProjectUses";
import type { SavedTaskUses } from "./savedTaskUses";
import { type TaskUse, type TaskUseSecret, TaskUses } from "./taskUses";
import { PastYeses, whySecretAsks } from "./whyAsks";

/** The two saved records of yeses and what each held when Secrets opened. */
export type OpenedYeses = {
  taskUses: { saved: SavedTaskUses; loaded: TaskUse[] };
  projectUses: { saved: SavedProjectUses; loaded: ProjectUse[] };
};

/**
 * The yeses that let a task's run start with no card: each task's allowances
 * and each project's yeses, with their saved records and what is remembered
 * of the ones that ended (docs/secrets.md, "Allow for this task", "For this
 * project"). ProtectedSecrets alone holds one: it grants, only from a proof it
 * spent, and decides which runs may ask `coverage`.
 */
export class HeldYeses {
  readonly tasks: TaskUses;
  readonly projects: ProjectUses;
  readonly past = new PastYeses();
  private readonly facts: CoverageFacts;

  constructor(
    private readonly opened: OpenedYeses | undefined,
    private readonly host: {
      now: () => number;
      /** Whether a yes past one task applies (`ProtectedSecretsOptions.standing`). */
      standing: () => boolean;
      /** The secrets set to Always allowed, whether or not the policy lets it apply. */
      alwaysAllowed: () => readonly string[];
      /** The task's project now, whether or not the policy lets its yes apply. */
      projectOf: (task: string) => YesProject | undefined;
      sameProject: (task: string, other: string) => boolean;
    },
  ) {
    this.tasks = new TaskUses(host.now, opened?.taskUses.loaded);
    this.projects = new ProjectUses(host.now, opened?.projectUses.loaded);
    this.facts = {
      taskUses: this.tasks,
      projectUses: this.projects,
      alwaysAllowed: () => (host.standing() ? host.alwaysAllowed() : []),
      projectOf: (task) => (host.standing() ? host.projectOf(task)?.id : undefined),
    };
  }

  coverage(
    task: string,
    computer: string | undefined,
    secrets: readonly TaskUseSecret[],
  ): Coverage | undefined {
    return coverageOf(this.facts, task, computer, secrets);
  }

  stillCovers(task: string, coverage: Coverage): boolean {
    return stillCovered(this.facts, task, coverage);
  }

  /** Why a task's use waits, where a saved decision `ruled` it or none did. */
  whyAsks(ask: {
    journal: Pick<UseJournal, "gaveProject" | "history">;
    task: string;
    secrets: readonly TaskUseSecret[];
    ruled: boolean;
    request: string;
    computer?: string | undefined;
  }): AllowWhy {
    const { journal, task, secrets, ruled, request, computer } = ask;
    const { projects } = this;
    const project = this.host.projectOf(task)?.id;
    const always = this.facts.alwaysAllowed();
    const needsYes = secrets.filter((one) => !always.includes(one.ref));
    // A secret some other yes covers is not why it asks.
    const uncovered = needsYes.filter(
      (one) => !(project !== undefined && this.host.standing() && projects.find(project, one)),
    );
    // The project's yes covers what no setting does and it still asks, as on a
    // computer whose build runs nothing in place. The settings alone name no project.
    if (uncovered.length === 0 && needsYes.length > 0 && !ruled)
      return { reason: "other-request", of: "project" };
    return whySecretAsks({
      task,
      secrets: uncovered.length > 0 ? uncovered : secrets,
      ...(project !== undefined
        ? {
            project: {
              id: project,
              off: !this.host.standing(),
              holds: (ref) => projects.naming(project, ref) !== undefined,
              gave: (refs) => journal.gaveProject(project, refs),
            },
          }
        : {}),
      ...(computer ? { computer } : {}),
      ruled,
      allowances: this.tasks,
      past: this.past,
      history: journal.history().filter((use) => use.request !== request),
      sameProject: (other) => this.host.sameProject(task, other),
      now: this.host.now(),
    });
  }

  /**
   * Ends one task allowance by its id, or every allowance one task holds, and
   * tells whether one ended. It covers nothing from the call on. Only with
   * `saved` is the end sure to outlast a restart: an end custody refused can
   * come back, so a caller the person asked tells them.
   */
  async endTask(
    which: { id: string } | { task: string },
  ): Promise<{ ended: boolean; saved: boolean }> {
    const going = this.tasks.list().filter((kept) => "id" in which && kept.id === which.id);
    const ended = this.tasks.end(which);
    for (const { task, secrets } of going)
      this.past.endedInSettings(
        task,
        secrets.map((one) => one.ref),
      );
    return { ended, saved: await this.saveTasks() };
  }

  /** Ends each allowance whose task closed at or after the time it was given, as at a start after tasks closed meanwhile. */
  async endClosedTasks(closed: (task: string, since: number) => boolean): Promise<void> {
    let ended = false;
    for (const { id, task, since } of this.tasks.list())
      if (closed(task, since)) ended = this.tasks.end({ id }) || ended;
    // A start that could not read them holds none, and must not save that over them.
    if (ended) await this.saveTasks();
  }

  /** Ends one project's yes to one secret, as Settings asks; `ended` and `saved` as `endTask` answers them. */
  async endProject(id: string): Promise<{ ended: boolean; saved: boolean }> {
    const ended = this.projects.end((kept) => kept.id === id);
    for (const { project, secret } of ended)
      this.past.projectEndedInSettings(project, [secret.ref]);
    return { ended: ended.length > 0, saved: await this.saveProjects() };
  }

  /** Ends every yes of a project since removed; true when one ended. */
  async endRemovedProjects(removed: (project: string) => boolean): Promise<boolean> {
    const ended = this.projects.end((kept) => removed(kept.project));
    // A start that could not read them holds none, and must not save that over them.
    if (ended.length > 0) await this.saveProjects();
    return ended.length > 0;
  }

  /** Takes a secret being replaced or removed out of every task and project yes naming it, and remembers whose. */
  endReplaced(ref: string): void {
    this.past.replaced(this.tasks.naming(ref), ref);
    this.tasks.end({ ref });
    const ended = this.projects.end((kept) => kept.secret.ref === ref);
    this.past.replacedForProjects(
      ended.map((kept) => kept.project),
      ref,
    );
  }

  endAll(): void {
    this.tasks.end();
    this.projects.end();
  }

  /** Saves the allowances held now, retrying what an earlier save could not write; false when custody refused them. */
  async saveTasks(): Promise<boolean> {
    return (await this.opened?.taskUses.saved.save(() => this.tasks.list())) ?? true;
  }

  /** `saveTasks`, for the project yeses. */
  async saveProjects(): Promise<boolean> {
    return (await this.opened?.projectUses.saved.save(() => this.projects.list())) ?? true;
  }

  async save(): Promise<void> {
    await Promise.all([this.saveTasks(), this.saveProjects()]);
  }
}
