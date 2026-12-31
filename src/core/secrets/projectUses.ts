import { randomUUID } from "node:crypto";
import { dayStart } from "@shared/allowMenu";
import type { TaskUseSecret } from "./taskUses";

/** A project as a yes binds it, by its id, and as a card names it. */
export type YesProject = { id: string; name: string };

/**
 * One project's yes to one secret (docs/secrets.md, "For this project"): any
 * program in any task of that project may use the secret at this exact
 * record, on any of the person's computers. It binds the project's id, never
 * its name or a folder, and no program, task or computer. It has no end of
 * its own: it lasts until the person ends it, the secret is replaced or
 * removed, or the project is removed.
 */
export type ProjectUse = {
  id: string;
  project: string;
  secret: TaskUseSecret;
  since: number;
  /** The start of the last day a run used it, on this computer's clock: saved at most once a day. */
  usedOn: number;
};

/**
 * The project yeses held now, owned by ProtectedSecrets beside the task
 * allowances (`TaskUses`). Each was granted by a fresh confirmation of the
 * person, once its card's run had begun. This answers from memory; its owner
 * saves each change (`SavedProjectUses`) and starts with the saved ones. A
 * project holds at most one yes to a secret: a later one replaces its record
 * and keeps its id.
 */
export class ProjectUses {
  private readonly yeses = new Map<string, ProjectUse>();

  constructor(
    private readonly now: () => number,
    saved: readonly ProjectUse[] = [],
  ) {
    for (const kept of saved) this.yeses.set(kept.id, structuredClone(kept));
  }

  grant(project: string, secrets: readonly TaskUseSecret[]): void {
    const now = this.now();
    for (const { ref, version, revision } of secrets) {
      const kept = this.naming(project, ref);
      const id = kept?.id ?? randomUUID();
      this.yeses.set(id, {
        id,
        project,
        secret: { ref, version, revision },
        since: kept?.since ?? now,
        usedOn: dayStart(now),
      });
    }
  }

  /** The project's yes to this secret at this exact record. */
  find(project: string, secret: TaskUseSecret): ProjectUse | undefined {
    const kept = this.naming(project, secret.ref);
    return kept &&
      kept.secret.version === secret.version &&
      kept.secret.revision === secret.revision
      ? structuredClone(kept)
      : undefined;
  }

  /** The project's yes to this secret, at whatever record. */
  naming(project: string, ref: string): ProjectUse | undefined {
    return [...this.yeses.values()].find(
      (kept) => kept.project === project && kept.secret.ref === ref,
    );
  }

  /** Notes that a run used these yeses today; true when that is a new day for any, so its owner saves once a day. */
  used(ids: readonly string[]): boolean {
    const today = dayStart(this.now());
    let moved = false;
    for (const id of ids) {
      const kept = this.yeses.get(id);
      if (!kept || kept.usedOn === today) continue;
      kept.usedOn = today;
      moved = true;
    }
    return moved;
  }

  list(): ProjectUse[] {
    return [...this.yeses.values()].map((kept) => structuredClone(kept));
  }

  /** Ends the yeses `which` picks, or all, and answers the ones it ended. */
  end(which: (kept: ProjectUse) => boolean = () => true): ProjectUse[] {
    const ended = [...this.yeses.values()].filter(which);
    for (const { id } of ended) this.yeses.delete(id);
    return ended;
  }
}
