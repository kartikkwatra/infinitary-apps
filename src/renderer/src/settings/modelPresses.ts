import type { CrewSpeed } from "@shared/crewSpeed";
import type { DecisionModelId, DecisionsSettings, DecisionsView } from "@shared/decisions";
import {
  type ModelSlotsView,
  offeringKey,
  type ReasoningPick,
  type Slot,
  type SlotModelView,
  savedPick,
} from "@shared/modelSlots";
import type { SettingDraw } from "./settingSave";

const row =
  (key: string, change: (model: SlotModelView) => SlotModelView) =>
  (models: readonly SlotModelView[]): SlotModelView[] =>
    models.map((model) => (offeringKey(model) === key ? change(model) : model));

const onRow =
  (key: string, change: (model: SlotModelView) => SlotModelView): SettingDraw<ModelSlotsView> =>
  (view) => ({
    ...view,
    models: row(key, change)(view.models),
    byName: row(key, change)(view.byName),
  });

/** What each press on the Models board changes in its view, as the home saves it (`src/core/routing/modelSlots.ts`). */
export const MODEL_DRAWS = {
  /** A model placed by name is listed from then on; one the person placed is no longer new. */
  membership:
    (key: string, slot: Slot, on: boolean): SettingDraw<ModelSlotsView> =>
    (view) => {
      const { models, byName, usingDefaults } = onRow(key, ({ isNew: _placed, ...model }) => ({
        ...model,
        slots: !on
          ? model.slots.filter((held) => held !== slot)
          : model.slots.includes(slot)
            ? model.slots
            : [...model.slots, slot],
      }))(view);
      const placed = byName.filter((model) => model.slots.length > 0);
      return {
        models: [...models, ...placed],
        byName: byName.filter((model) => model.slots.length === 0),
        usingDefaults: usingDefaults && !on,
      };
    },
  speed: (key: string, speed: CrewSpeed) => onRow(key, (model) => ({ ...model, speed })),
  /** What the model then reasons at is the home's to say, so that waits for its answer. */
  reasoning: (key: string, slot: Slot, pick: ReasoningPick | null) =>
    onRow(key, (model) => {
      const saved = pick === null ? null : savedPick(pick);
      return {
        ...model,
        reasoning: {
          ...model.reasoning,
          [slot]: {
            ...model.reasoning?.[slot],
            chosen: saved?.level,
            persistent: saved?.persistent || undefined,
          },
        },
      };
    }),
};

export const DECISION_DRAWS = {
  /** Whether a pinned model answers is the home's to say, so the row names none until it does. */
  settings:
    (settings: DecisionsSettings): SettingDraw<DecisionsView> =>
    (view) => ({
      ...view,
      settings,
      ...(settings.answerer.kind === "adapted" &&
      view.settings.answerer.kind === "adapted" &&
      settings.answerer.offering === view.settings.answerer.offering
        ? {}
        : { pinned: undefined }),
    }),
  switched:
    (id: string, on: boolean): SettingDraw<DecisionsView> =>
    (view) =>
      view.uses
        ? { ...view, uses: view.uses.map((use) => (use.id === id ? { ...use, on } : use)) }
        : view,
  keyRemoved:
    (id: DecisionModelId): SettingDraw<DecisionsView> =>
    (view) => ({
      ...view,
      natives: view.natives.map((native) =>
        native.id === id ? { ...native, keyStored: false } : native,
      ),
    }),
};
