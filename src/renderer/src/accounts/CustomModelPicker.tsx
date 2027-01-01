import type { CustomListedModel } from "@shared/customApi";
import { FACT_GAP } from "@shared/factGap";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { useRef, useState } from "react";
import { Button } from "../design";
import { focusWithRing } from "../design/focus";
import { FormInput } from "./FormInput";

/**
 * The server's listed models above the form's lines: a filter by any part of
 * the ID with its count, Add N shown, and one pill per model that adds its
 * line, or takes it away again once added.
 */
export function CustomListedModels({
  listed,
  added,
  disabled,
  onAdd,
  onRemove,
}: {
  listed: CustomListedModel[];
  /** The IDs the form's lines already hold. */
  added: ReadonlySet<string>;
  disabled: boolean;
  onAdd: (entries: CustomListedModel[]) => void;
  onRemove: (modelId: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const filterField = useRef<HTMLInputElement>(null);
  const query = filter.trim().toLowerCase();
  const shown = listed.filter((entry) => entry.id.toLowerCase().includes(query));
  const addable = shown.filter((entry) => !entry.notChat && !added.has(entry.id));
  return (
    <div className="fm-custom-avail" data-custom-listed-models>
      <p className="fm-custom-hint">
        {listed.length
          ? m.accountsCustomApiListed({ count: listed.length })
          : m.accountsCustomApiListedNone()}
      </p>
      {listed.length > 0 && (
        <div className="fm-custom-pick-tools">
          <FormInput
            ref={filterField}
            type="search"
            spellCheck={false}
            autoComplete="off"
            aria-label={m.accountsCustomApiFilterModels()}
            placeholder={m.accountsCustomApiFilterModels()}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              // The dialog closes on Escape from anywhere in it (useModalKeys, on the
              // document), so a filter with words empties first and keeps the form,
              // as the app's other searches do (docs/keyboard.md); the next Escape closes.
              if (event.key !== "Escape" || !filter) return;
              event.preventDefault();
              event.stopPropagation();
              setFilter("");
            }}
          />
          <span className="fm-custom-pick-count" data-custom-shown-count>
            {m.accountsCustomApiShownCount({
              shown: formatNumber(shown.length),
              count: formatNumber(listed.length),
            })}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!addable.length || disabled}
            onClick={() => {
              onAdd(addable);
              // The button turns disabled once every shown model is added, so the
              // keyboard stays in the picker on the filter rather than falling to the page.
              if (filterField.current) focusWithRing(filterField.current);
            }}
          >
            {addable.length
              ? m.accountsCustomApiAddShown({ count: addable.length })
              : m.accountsCustomApiAllShownAdded()}
          </Button>
        </div>
      )}
      {listed.length > 0 && !shown.length && (
        <p className="fm-custom-hint">{m.accountsCustomApiNoMatch()}</p>
      )}
      {shown.map((entry) => {
        const on = added.has(entry.id);
        return (
          <button
            type="button"
            key={entry.id}
            className="fm-custom-pick"
            data-custom-listed={entry.id}
            aria-pressed={entry.notChat ? undefined : on}
            disabled={entry.notChat || disabled}
            onClick={() => (on ? onRemove(entry.id) : onAdd([entry]))}
          >
            {entry.notChat ? "" : on ? "✓ " : "+ "}
            {entry.id}
            {entry.notChat && (
              <span className="fm-custom-pick-note">
                {FACT_GAP}
                {m.accountsCustomApiNotChat()}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
