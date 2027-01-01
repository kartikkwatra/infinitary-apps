import type { QuotaService } from "@core/quota/quotaService";
import { ModelSlots } from "@core/routing/modelSlots";
import { Router } from "@core/routing/router";
import type { AppDatabase } from "@core/storage/db";
import { DecisionStore } from "@core/storage/decisionStore";
import { SettingsStore } from "@core/storage/settingsStore";
import { offeringKey, SLOTS, type Slot } from "@shared/modelSlots";
import type { CatalogModelView } from "@shared/quota";

export const opus = { provider: "anthropic-claude", id: "claude-opus-5-5" };
export const haiku = { provider: "anthropic-claude", id: "claude-haiku-5-5" };

/** The provider id a person's own models.json gives the models on their computer. */
export const LOCAL = "local-lab";

/** The Claude reading: Opus's reset, and what Opus and Haiku have left (Opus 0, Haiku 64 unless set). */
export type SpentReading = {
  resetsAtMs: number | undefined;
  haikuLeft?: number;
  opusLeft?: number;
  /** Other Claude models at low with an allowance of their own and room, ranked before Haiku. */
  more?: { id: string; label: string }[];
  /** Whether Use on leaves the task an account serving the model; every account is on All projects when unset. */
  servesProject?: (taskId: string | undefined, modelId: string | undefined) => boolean;
  /**
   * The person set these levels themselves, in the real `ModelSlots`: what
   * this Mac's runtime serves from their models.json (`LOCAL`), by model id,
   * each with the level they placed it at, or null for Not in use.
   */
  local?: Record<string, Slot | null>;
  /** Set by the router over `local`: the person moves one of those models to this level. */
  place?: (id: string, level: Slot | null) => void;
};

/**
 * This Mac's sign-in to Claude: Opus at high and medium with its allowance
 * spent until `resetsAtMs`, and Haiku at low with room. A high task's ladder
 * reaches medium and stops there, so no model takes it. The reading is read
 * at each routing, so a test can spend or refill an allowance part way.
 */
export function spentClaudeRouter(db: AppDatabase, reading: SpentReading) {
  const more = () => reading.more ?? [];
  const slots = (): Record<string, string[]> => ({
    [`${opus.provider}/${opus.id}`]: ["high", "medium"],
    [`${haiku.provider}/${haiku.id}`]: ["low"],
    ...Object.fromEntries(more().map((model) => [`${haiku.provider}/${model.id}`, ["low"]])),
  });
  const slotsOf = (model: { provider: string; id: string }) =>
    slots()[`${model.provider}/${model.id}`] ?? [];
  const local = Object.keys(reading.local ?? {}).map((id) => ({ provider: LOCAL, id }));
  const settings = new SettingsStore(db);
  // The levels as the person set them on the Models board.
  const ownSlots = () => {
    const accounts = [
      { providerId: haiku.provider, models: [opus, haiku] },
      { providerId: LOCAL, models: local },
    ].map((row) => ({ ...row, accountId: row.providerId, accountLabel: "personal" }));
    const own = new ModelSlots({
      settings,
      accounts: () => accounts,
      quotaModels: () => undefined,
    });
    own.reconcile();
    const placed = (model: { provider: string; id: string }) =>
      model.provider === LOCAL ? [reading.local?.[model.id]] : slotsOf(model);
    for (const model of [opus, haiku, ...local])
      for (const slot of SLOTS)
        own.setSlotMembership(offeringKey(model), slot, placed(model).includes(slot));
    reading.place = (id, level) => {
      for (const slot of SLOTS)
        own.setSlotMembership(offeringKey({ provider: LOCAL, id }), slot, slot === level);
    };
    return own;
  };
  // The ranked row as the placed-work ranking leaves it, with the reading's reset.
  const opusRow = {
    provider: "claude",
    id: opus.id,
    label: "Claude Opus 5.5",
    get effectivePercentRemaining() {
      return reading.opusLeft ?? 0;
    },
    get resetsAtMs() {
      return reading.resetsAtMs;
    },
  };
  const haikuRow = {
    provider: "claude",
    id: haiku.id,
    label: "Claude Haiku 5.5",
    get effectivePercentRemaining() {
      return reading.haikuLeft ?? 64;
    },
  };
  const catalog = () =>
    [
      opusRow,
      ...more().map((model) => ({ ...model, provider: "claude", effectivePercentRemaining: 50 })),
      haikuRow,
    ] as CatalogModelView[];
  return new Router({
    settings,
    decisions: new DecisionStore(db),
    quota: {
      latestModels: () => ({ generatedAt: "now", models: catalog() }),
      latest: () => undefined,
    } as unknown as QuotaService,
    availableModels: () => [
      opus,
      ...more().map(({ id }) => ({ provider: haiku.provider, id })),
      haiku,
      ...local,
    ],
    servesProject: (_provider, taskId, modelId) => reading.servesProject?.(taskId, modelId) ?? true,
    slots: reading.local
      ? ownSlots()
      : ({
          routable: (available: { provider: string; id: string }[]) => ({
            models: available.flatMap((model) =>
              slotsOf(model).map((slot) => ({ ...model, slot })),
            ),
            note: "",
          }),
          slotsOf,
          listedAmong: (served: { provider: string; id: string }[]) =>
            new Set(served.map((model) => `${model.provider}/${model.id}`)),
          namedSlots: (named: string) => slots()[named] ?? [],
          reasoningChoice: () => undefined,
          persistentChoice: () => false,
          nameOf: () => undefined,
        } as unknown as ModelSlots),
  });
}
