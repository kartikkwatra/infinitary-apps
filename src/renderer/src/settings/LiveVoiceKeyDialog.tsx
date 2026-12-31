import * as m from "@shared/i18n/messages.generated";
import type { LiveVoiceView } from "@shared/liveVoice";
import { useState } from "react";
import { Input } from "../design";
import { ConsentDialog } from "../design/core/ConsentDialog";
import { MODELS_WORDS } from "./modelsWords";
import { CHOICE_NOTE_STYLE } from "./SupportedChoices";

/** The providers whose key a person gives Live voice itself, kept in Secrets for calls alone. */
export const KEYED_VOICE_SOURCES = ["gemini", "openai"] as const;
export type KeyedVoiceSource = (typeof KEYED_VOICE_SOURCES)[number];

type KeyWords = {
  title: () => string;
  note: () => string;
  label: () => string;
  placeholder: () => string;
  actions: () => string;
  replace: () => string;
  remove: () => string;
  /** Where the provider lists the person's keys. */
  url: string;
};

export const VOICE_KEY_WORDS: Record<KeyedVoiceSource, KeyWords> = {
  gemini: {
    title: m.settingsLiveVoiceKeyTitle,
    note: m.settingsLiveVoiceKeyNote,
    label: m.settingsLiveVoiceKeyLabel,
    placeholder: m.settingsLiveVoiceKeyPlaceholder,
    actions: m.settingsLiveVoiceKeyActions,
    replace: m.settingsLiveVoiceReplaceKey,
    remove: m.settingsLiveVoiceRemoveKey,
    url: "aistudio.google.com/apikey",
  },
  openai: {
    title: m.settingsLiveVoiceOpenaiKeyTitle,
    note: m.settingsLiveVoiceOpenaiKeyNote,
    label: m.settingsLiveVoiceOpenaiKeyLabel,
    placeholder: m.settingsLiveVoiceOpenaiKeyPlaceholder,
    actions: m.settingsLiveVoiceOpenaiKeyActions,
    replace: m.settingsLiveVoiceReplaceOpenaiKey,
    remove: m.settingsLiveVoiceRemoveOpenaiKey,
    url: "platform.openai.com/api-keys",
  },
};

export const setVoiceKey = (source: KeyedVoiceSource, key: string): Promise<LiveVoiceView> =>
  source === "gemini"
    ? window.infinitary.models.setLiveVoiceKey(key)
    : window.infinitary.models.setLiveVoiceOpenAiKey(key);

export const removeVoiceKey = (source: KeyedVoiceSource): Promise<LiveVoiceView> =>
  source === "gemini"
    ? window.infinitary.models.removeLiveVoiceKey()
    : window.infinitary.models.removeLiveVoiceOpenAiKey();

/**
 * Asks for one provider's key and nothing else. Write-only: the field starts
 * empty every time it opens, and no call here returns a kept key.
 */
export function LiveVoiceKeyDialog({
  source,
  saving,
  problem,
  onSave,
  onClose,
}: {
  source: KeyedVoiceSource;
  /** The first mate's computer still has this provider's key to check and keep. */
  saving: boolean;
  /** Why the provider's last key was not kept. */
  problem: string | undefined;
  /** Resolves whether the key was kept. */
  onSave: (key: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const words = VOICE_KEY_WORDS[source];
  const [draft, setDraft] = useState("");
  /** The dialog's own last save failed: a key refused before it opened is not this one's. */
  const [refused, setRefused] = useState(false);

  const save = () => {
    const key = draft.trim();
    if (!key || saving) return;
    setRefused(false);
    void onSave(key).then((kept) => (kept ? onClose() : setRefused(true)));
  };

  return (
    <ConsentDialog
      title={words.title()}
      facts={[[MODELS_WORDS.decisionDisclosureLabels[0], words.note()]]}
      act={m.settingsLiveVoiceKeySave()}
      actDisabled={!draft.trim()}
      acting={saving}
      onClose={onClose}
      onAct={save}
    >
      <div
        aria-busy={saving}
        style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}
      >
        <Input
          type="password"
          mono
          autoComplete="off"
          aria-label={words.label()}
          wordHint
          placeholder={words.placeholder()}
          value={draft}
          disabled={saving}
          onChange={(event) => setDraft(event.target.value)}
        />
        <span style={CHOICE_NOTE_STYLE}>{m.settingsLiveVoiceKeysFrom({ url: words.url })}</span>
        <span
          role="alert"
          data-live-voice-key-problem=""
          style={{ ...CHOICE_NOTE_STYLE, color: "var(--danger)" }}
        >
          {refused ? problem : null}
        </span>
      </div>
    </ConsentDialog>
  );
}
