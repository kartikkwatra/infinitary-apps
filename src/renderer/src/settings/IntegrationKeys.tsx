import { INTEGRATION_SECRET_WORDS, type IntegrationView } from "@shared/integrations";
import { useState } from "react";
import { Button, Input } from "../design";
import { useHereAs } from "../devices/useFirstMatePlace";

/**
 * An open row's keys (docs/integrations.md, "Keys"): each slot its kind
 * declares, whether a value is kept, and a write-only field. The field
 * starts empty every time, and no call this component makes ever returns
 * a kept value.
 */
export function IntegrationKeys({
  integration,
  working,
  onSave,
}: {
  integration: IntegrationView;
  /** Whether a slot's Save (`true`) or Remove is with the first mate's computer. */
  working: (slot: string, saving: boolean) => boolean;
  onSave: (slot: string, value: string | null) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const words = INTEGRATION_SECRET_WORDS;
  const here = useHereAs();
  return (
    <div className="fm-integrations-keys" data-integration-keys={integration.id}>
      <div className="fm-integrations-keys-head">{words.heading}</div>
      <ul aria-label={`${integration.name} ${words.heading.toLowerCase()}`}>
        {(integration.secrets ?? []).map((slot) => {
          const draft = drafts[slot.name] ?? "";
          const save = () => {
            if (!draft.trim()) return;
            onSave(slot.name, draft);
            setDrafts((all) => ({ ...all, [slot.name]: "" }));
          };
          return (
            <li key={slot.name} data-integration-key={slot.name} data-kept={slot.kept}>
              <span className="fm-integrations-action-label">{slot.label}</span>
              <span className="fm-forges-state" data-tone={slot.kept ? undefined : "danger"}>
                {slot.kept ? here(words.kept) : words.missing}
              </span>
              <form
                className="fm-integrations-key-entry"
                onSubmit={(event) => {
                  event.preventDefault();
                  save();
                }}
              >
                <Input
                  type="password"
                  mono
                  autoComplete="off"
                  aria-label={slot.label}
                  wordHint
                  placeholder={words.placeholder}
                  value={draft}
                  onChange={(event) =>
                    setDrafts((all) => ({ ...all, [slot.name]: event.target.value }))
                  }
                />
                <Button
                  variant="primary"
                  size="sm"
                  pending={working(slot.name, true)}
                  disabled={!draft.trim()}
                  onClick={save}
                >
                  {slot.kept ? words.replace : words.save}
                </Button>
                {slot.kept && (
                  <Button
                    variant="ghost"
                    size="sm"
                    pending={working(slot.name, false)}
                    onClick={() => onSave(slot.name, null)}
                  >
                    {words.remove}
                  </Button>
                )}
              </form>
            </li>
          );
        })}
      </ul>
      <p className="fm-integrations-keys-note">{here(words.stays)}</p>
    </div>
  );
}
