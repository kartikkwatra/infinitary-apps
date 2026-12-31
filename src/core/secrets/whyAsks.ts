import { type AllowWhy, dayStart } from "@shared/allowMenu";
import type { HistoryItem } from "./journal";
import { intentTask } from "./requesters";
import type { TaskUseSecret, TaskUses } from "./taskUses";

type PastYes = "once" | "settings" | "replaced";

/**
 * What the protected owner remembers of a task's newest yes to each secret
 * that neither its journal nor the allowances held now say: that it was for
 * one use, or how a longer one ended. Process-local, so after a restart a card
 * says only what the journal and the allowances held now show: that the
 * task's yes covers another secret, or that its earlier yes ended.
 */
export class PastYeses {
  private readonly held = new Map<string, PastYes>();

  /** The person allowed this task these secrets for one use. */
  once(task: string, refs: readonly string[]): void {
    this.note(task, refs, "once");
  }

  /** The person ended this task's allowance in Settings. */
  endedInSettings(task: string, refs: readonly string[]): void {
    this.note(task, refs, "settings");
  }

  /** This secret was replaced or removed, which took it out of each of these tasks' allowances. */
  replaced(tasks: readonly string[], ref: string): void {
    for (const task of tasks) this.note(task, [ref], "replaced");
  }

  /** The person gave this task a yes that lasts beyond one use, so no older note is its newest. */
  lasting(task: string, refs: readonly string[]): void {
    for (const ref of refs) this.held.delete(key(task, ref));
  }

  last(task: string, refs: readonly string[]): PastYes | undefined {
    const [first, ...rest] = refs.map((ref) => this.held.get(key(task, ref)));
    return rest.every((one) => one === first) ? first : undefined;
  }

  /** This secret was set to Always allowed, a yes newer than every task's note about it. */
  always(ref: string): void {
    for (const held of [...this.held.keys()])
      if ((JSON.parse(held) as [string, string])[1] === ref) this.held.delete(held);
  }

  private note(task: string, refs: readonly string[], how: PastYes): void {
    for (const ref of refs) this.held.set(key(task, ref), how);
  }
}

const key = (task: string, ref: string) => JSON.stringify([task, ref]);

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
  past: PastYeses;
  history: readonly HistoryItem[];
  sameProject: (other: string) => boolean;
  now: number;
}): AllowWhy {
  const { task, secrets } = facts;
  const refs = secrets.map((one) => one.ref);
  if (facts.ruled) return { reason: "asks-each" };
  // Before the allowances: one that lost only the replaced secret still holds the task's others.
  const lacks = facts.allowances.lacks(task, facts.computer, refs);
  if (facts.past.last(task, lacks) === "replaced") return { reason: "replaced" };
  const missed = facts.allowances.misses(task, facts.computer, secrets);
  if (missed) return { reason: missed };
  // A yes the person pressed for these secrets; a saved rule's or a setting's is none.
  const pressed = facts.history.filter(
    (use) =>
      (use.approval === "local" || use.approval === "remote") &&
      refs.every((ref) => use.secrets.includes(ref)),
  );
  if (pressed.some((use) => intentTask(use.intent) === task)) {
    const last = facts.past.last(task, refs);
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
