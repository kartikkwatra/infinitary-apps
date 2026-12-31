import { COST_LIMIT_DEFAULT_USD, type CostLimit } from "@shared/costLimit";
import { useEffect } from "react";
import { Input, Switch } from "../design";
import { COST_LIMIT_WORDS, costLimitDescription } from "./costLimitWords";
import { SettingRow } from "./GeneralTab";
import { useDraft } from "./useDraft";
import { useSettingSave } from "./useSettingSave";

/**
 * The app's own cost limit (docs/usage.md, "The cost limit"): a task, and
 * everything under it, that passes this many estimated dollars stops at a
 * safe point and asks the captain. The switch turns the asking off; the
 * amount saves on Enter or when focus leaves it.
 */
export function CostLimitRow() {
  const save = useSettingSave(() => window.infinitary.settings.getCostLimit());
  const { refresh } = save;
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const view = save.value;
  const on = view !== null && "usd" in view.limit;
  const saved = view && "usd" in view.limit ? view.limit.usd : COST_LIMIT_DEFAULT_USD;
  const draft = useDraft(String(saved));
  const set = (limit: CostLimit) =>
    save.save(
      () => window.infinitary.settings.setCostLimit(limit),
      (now) => ({ ...now, limit }),
    );
  const commit = () => {
    const sent = draft.value;
    const usd = Number(sent);
    if (!Number.isFinite(usd) || usd <= 0) {
      draft.type(String(saved));
      return;
    }
    if (usd === saved) return;
    void set({ usd }).then((made) => {
      if (made) draft.made(sent);
    });
  };
  return (
    <SettingRow
      id="cost-limit"
      error={save.error}
      title={COST_LIMIT_WORDS.title}
      description={costLimitDescription(view)}
      control={
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          {on ? (
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ color: "var(--fg-3)", fontSize: "var(--text-sm)" }}>$</span>
              <Input
                aria-label={COST_LIMIT_WORDS.amountLabel}
                type="number"
                min={1}
                step={1}
                value={draft.value}
                onChange={(event) => draft.type(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commit();
                }}
                style={{ width: 90 }}
              />
            </span>
          ) : null}
          <Switch
            aria-label={COST_LIMIT_WORDS.switchLabel}
            checked={on}
            disabled={view === null}
            onChange={(checked) => {
              draft.type(String(saved));
              void set(checked ? { usd: COST_LIMIT_DEFAULT_USD } : { none: true });
            }}
          />
        </div>
      }
    />
  );
}
