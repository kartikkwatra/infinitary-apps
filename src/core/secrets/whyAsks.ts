import { type AllowWhy, dayStart } from "@shared/allowMenu";
import type { HistoryItem } from "./journal";
import { intentTask } from "./requesters";
import type { TaskUseSecret, TaskUses } from "./taskUses";

type PastYes = "once" | "settings" | "replaced";

/** Whose yes a note is about: a task's, or a project's to all its tasks. */
type Holder = { task: string } | { project: string };
type Note = { how: PastYes; at: number };

/**
 * What the protected owner remembers of a task's or a project's newest yes to
 * each secret that neither its journal nor the yeses held now say: that it was
 * for one use, or how a longer one ended. Process-local, so after a restart a
 * card says only what the journal and the yeses held now show: that the
 * task's yes covers another secret, or that an earlier yes ended.
 */
export class PastYeses {
  private readonly held = new Map<string, Note>();
  /** Orders the notes, which one clock reading could share. */
  private noted = 0;

  /** The person allowed this task these secrets for one use. */
  once(task: string, refs: readonly string[]): void {
    this.note({ task }, refs, "once");
  }

  /** The person ended this task's allowance in Settings. */
  endedInSettings(task: string, refs: readonly string[]): void {
    this.note({ task }, refs, "settings");
  }

  /** The person ended this project's yes in Settings. */
  projectEndedInSettings(project: string, refs: readonly string[]): void {
    this.note({ project }, refs, "settings");
  }

  /** This secret was replaced or removed, which took it out of each of these tasks' allowances. */
  replaced(tasks: readonly string[], ref: string): void {
    for (const task of tasks) this.note({ task }, [ref], "replaced");
  }

  /** `replaced`, for each of these projects' yeses. */
  replacedForProjects(projects: readonly string[], ref: string): void {
    for (const project of projects) this.note({ project }, [ref], "replaced");
  }

  /** The person gave this task a yes that lasts beyond one use, so no older note is its newest. */
  lasting(task: string, refs: readonly string[]): void {
    for (const ref of refs) this.held.delete(key({ task }, ref));
  }

  /**
   * How the holder's yes to these secrets ended, where it ended the same way
   * for each; `at` orders it against another holder's note, the later being newer.
   */
  last(holder: Holder, refs: readonly string[]): Note | undefined {
    const notes = refs.map((ref) => this.held.get(key(holder, ref)));
    const [first] = notes;
    return first && notes.every((one) => one?.how === first.how)
      ? { how: first.how, at: Math.max(...notes.map((one) => one?.at ?? 0)) }
      : undefined;
  }

  /** This secret was set to Always allowed, a yes newer than every task's note about it. */
  always(ref: string): void {
    for (const held of [...this.held.keys()])
      if ((JSON.parse(held) as [Holder, string])[1] === ref) this.held.delete(held);
  }

  private note(holder: Holder, refs: readonly string[], how: PastYes): void {
    this.noted += 1;
    for (const ref of refs) this.held.set(key(holder, ref), { how, at: this.noted });
  }
}

const key = (holder: Holder, ref: string) => JSON.stringify([holder, ref]);

/**
 * Why a task's use waits on the person's card (docs/secrets.md, "Why it
 * asks"). Its caller decided to ask and passes what it decided on.
 */
export function whySecretAsks(facts: {
  task: string;
  /** The secrets it names, each at the record it would get. */
  secrets: readonly TaskUseSecret[];
  /** The device id of the computer that runs it; absent here. */
  computer?: string;
  /** A saved Ask rule or setting covers it. */
  ruled: boolean;
  allowances: Pick<TaskUses, "lacks" | "misses">;
  /** The task's project and its yes; absent for a task in none. */
  project?: {
    id: string;
    /** The administrator's policy stops project yeses applying. */
    off: boolean;
    /** Whether the project holds a yes to this secret, at whatever record. */
    holds: (ref: string) => boolean;
    /** `UseJournal.gaveProject`. */
    gave: (refs: readonly string[]) => number | undefined;
  };
  past: PastYeses;
  history: readonly HistoryItem[];
  sameProject: (other: string) => boolean;
  now: number;
}): AllowWhy {
  const { task, secrets, project } = facts;
  const refs = secrets.map((one) => one.ref);
  if (facts.ruled) return { reason: "asks-each" };
  // Before the allowances: one that lost only the replaced secret still holds the task's others.
  const lacks = facts.allowances.lacks(task, facts.computer, refs);
  const own = facts.past.last({ task }, lacks);
  if (own?.how === "replaced") return { reason: "replaced" };
  if (project && lacks.length > 0) {
    if (project.off && lacks.every(project.holds))
      return { reason: "ended", how: "project-policy" };
    const shared = facts.past.last({ project: project.id }, lacks);
    // A yes this task had since is the newer answer.
    if (shared && shared.at > (own?.at ?? 0))
      return shared.how === "replaced"
        ? { reason: "replaced", of: "project" }
        : { reason: "ended", how: "project-settings" };
  }
  const missed = facts.allowances.misses(task, facts.computer, secrets);
  if (missed) return { reason: missed };
  // A yes the person pressed for these secrets; a saved rule's or a setting's is none.
  const pressed = facts.history.filter(
    (use) =>
      (use.approval === "local" || use.approval === "remote") &&
      refs.every((ref) => use.secrets.includes(ref)),
  );
  const mine = pressed.filter((use) => intentTask(use.intent) === task);
  const gave = project?.gave(lacks);
  if (gave !== undefined && !own && mine.every((use) => use.requestedAt <= gave))
    return { reason: "ended", how: "project" };
  if (mine.length > 0) {
    const last = facts.past.last({ task }, refs)?.how;
    if (last === "once") return { reason: "once" };
    return { reason: "ended", ...(last === "settings" ? { how: last } : {}) };
  }
  const today = dayStart(facts.now);
  const others = new Set(
    pressed.flatMap((use) => {
      const other = use.requestedAt >= today ? intentTask(use.intent) : undefined;
      return other && facts.sameProject(other) ? [other] : [];
    }),
  );
  return { reason: "first", others: others.size };
}
