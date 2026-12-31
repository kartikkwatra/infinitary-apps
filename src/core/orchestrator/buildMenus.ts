import type { BuildMenu, BuildModel } from "@shared/buildMenu";
import { hasBuildMenu } from "@shared/buildMenu";
import * as m from "@shared/i18n/messages.generated";
import { offeringKey, SLOTS } from "@shared/modelSlots";
import type { SwitchMiss } from "@shared/modelSwitch";
import { AUTOMATIC_COMPUTER } from "@shared/placement";
import type { PlanPart } from "@shared/planParts";
import { providerEnters } from "@shared/providers";
import { servedProviderOf } from "@shared/quota";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { wordedPlace } from "@shared/signIns";
import type { TaskRecord } from "../storage/taskRecords";
import { partPolicies, partRepoId } from "../tasks/planChain";
import { TaskService } from "../tasks/taskService";
import type { CrewCore } from "./crewCore";

/**
 * What the settings menu on a plan's approval lists (docs/task-graph.md,
 * "Settings picked at approval"), read when the menu opens. It only reads:
 * the press carries the picks and start_plan files them.
 */
export class BuildMenus {
  constructor(private readonly core: CrewCore) {}

  /**
   * `picked` is the computer picked on the menu now, whose sign-ins then
   * decide which models can take the builds; `home` names the home computer.
   */
  async read(
    cardId: string,
    actionId: string,
    picked: string | null,
    home: string,
  ): Promise<BuildMenu> {
    const card = this.core.cards.shown(cardId);
    const action = card?.actions.find((each) => each.id === actionId);
    const plan = card?.taskId ? this.core.options.tasks.get(card.taskId) : undefined;
    const parts = plan?.delivery?.requiredActionOffer?.chain?.parts ?? [];
    if (!action || !hasBuildMenu(action) || !plan || TaskService.isClosed(plan) || !parts.length)
      return { ok: false, reason: "no-menu" };
    const repos = this.reposOf(plan, parts);
    const computers = this.computers(repos);
    const places = picked && computers.includes(picked) ? [picked] : this.places(repos, computers);
    return {
      ok: true,
      computers: computers.map((id) => ({
        id,
        name:
          id === RUNS_ON_THIS_MAC ? home : id === CLOUD ? m.recordRunsOnCloud() : this.nameOf(id),
      })),
      models: await this.models(plan, places),
      merging: parts.some(
        (part) => partPolicies(this.core.options.repos, part, plan.repoId ?? undefined) !== null,
      ),
    };
  }

  /** As the filed task's Runs on names it: another user on the home computer by that user. */
  private nameOf(id: string): string {
    const place = this.core.options.machines?.placeOf(id);
    return place ? wordedPlace(place).label : id;
  }

  private reposOf(plan: TaskRecord, parts: readonly PlanPart[]): (string | null)[] {
    const { repos } = this.core.options;
    return [
      ...new Set(parts.map((part) => partRepoId(repos, part, plan.repoId ?? undefined) ?? null)),
    ];
  }

  /**
   * Each place every build may run on, the home first and a cloud sandbox
   * last where an account is connected; none where that leaves no choice.
   */
  private computers(repos: readonly (string | null)[]): string[] {
    const { machines, cloud } = this.core.options;
    const all = [
      RUNS_ON_THIS_MAC,
      ...(machines?.computers() ?? []),
      ...(cloud?.offered() ? [CLOUD] : []),
    ];
    const open = all.filter((id) =>
      repos.every((repoId) => !this.core.placement.placeRefusal("", { repoId }, id)),
    );
    return open.length > 1 ? open : [];
  }

  /** Where the builds may go with no computer picked: every computer of the menu under Automatic, which picks no cloud sandbox, else their projects' own. */
  private places(repos: readonly (string | null)[], computers: readonly string[]): string[] {
    const own = repos.map((repoId) => this.core.placement.startPlace({ repoId }));
    if (own.includes(AUTOMATIC_COMPUTER) && computers.length)
      return computers.filter((id) => id !== CLOUD);
    return [
      ...new Set(
        own.map((place) => (!place || place === AUTOMATIC_COMPUTER ? RUNS_ON_THIS_MAC : place)),
      ),
    ];
  }

  /** Each placed model once at its strongest level, out only where no place can serve it now. */
  private async models(plan: TaskRecord, places: readonly string[]): Promise<BuildModel[]> {
    const reads = await Promise.all(
      places.map(async (place) => {
        if (place !== CLOUD)
          return this.core.placement.placedModels(
            place === RUNS_ON_THIS_MAC ? null : place,
            plan.id,
          );
        // The home runs a cloud task's crewmate, so its models are the home's that may enter one.
        const here = await this.core.placement.placedModels(null, plan.id);
        return here?.filter(({ ref }) => providerEnters(servedProviderOf(ref.provider)));
      }),
    );
    const models = new Map<string, BuildModel>();
    const misses = new Map<string, (SwitchMiss | undefined)[]>();
    for (const { ref, slots, miss } of reads.flatMap((read) => read ?? [])) {
      const level = SLOTS.find((slot) => slots.includes(slot));
      if (!level) continue;
      const key = offeringKey(ref);
      const name = this.core.options.router?.modelLabel(ref) ?? ref.id;
      models.set(key, { key, name, level });
      misses.set(key, [...(misses.get(key) ?? []), miss]);
    }
    return [...models.values()]
      .map((model) => {
        const why = misses.get(model.key) ?? [];
        const miss = why.every((each) => each !== undefined) ? why[0] : undefined;
        return { ...model, ...(miss ? { miss } : {}) };
      })
      .sort((a, b) => SLOTS.indexOf(a.level) - SLOTS.indexOf(b.level));
  }
}
