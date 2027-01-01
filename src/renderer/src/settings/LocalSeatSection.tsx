import * as m from "@shared/i18n/messages.generated";
import {
  DEFAULT_LOCAL_ORCHESTRATOR_SETTING,
  type LocalOrchestratorSetting,
  type LocalOrchestratorView,
  localSeatDescription,
} from "@shared/localOrchestrator";
import { useEffect, useState } from "react";
import { useShellStore } from "../app/store";
import { Input, Switch } from "../design";
import { ROW_GAP, SECTION_GAP, SectionLabel, SettingRow } from "./settingRows";
import { useSettingSave } from "./useSettingSave";

/** Sample values the fields show: a URL and a model id, never words. */
const LOCAL_ENDPOINT_SAMPLE = "http://localhost:11434/v1";
// i18n-exempt: a model id, not words
const LOCAL_MODEL_SAMPLE = "qwen3:8b";

/**
 * The dev-only local seat (roadmap 1.7; docs/local-orchestrator.md): the
 * Settings side of the same choice the environment variables make - a
 * switch, the endpoint, the model - rendered ONLY while the core says the
 * control is available, which it never is on a packaged build (the view
 * says so and the write is refused, so there is nothing to hide). Dev
 * checkout only: the plain-language vocabulary (roadmap 1.5) does not
 * govern these words, which name the machinery a developer is pointing at.
 */

export function LocalSeatSectionView({
  view,
  draft,
  error = null,
  onToggle,
  onDraft,
  onCommit,
}: {
  view: LocalOrchestratorView | null;
  draft: LocalOrchestratorSetting;
  /** Why the last change was not saved. */
  error?: string | null;
  onToggle: (enabled: boolean) => void;
  onDraft: (draft: LocalOrchestratorSetting) => void;
  /** The fields save on blur or Enter, the switch at once. */
  onCommit: () => void;
}) {
  if (!view?.available) return null;
  const commitOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") onCommit();
  };
  const fieldStyle = { width: "calc(var(--space-9) * 3)" };
  return (
    <div data-local-seat style={{ marginTop: SECTION_GAP }}>
      <SectionLabel>{m.settingsLocalSeatHeading()}</SectionLabel>
      <div style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}>
        <SettingRow
          id="local-seat"
          title={m.settingsLocalSeatRun()}
          description={localSeatDescription(view)}
          error={error}
          control={<Switch checked={draft.enabled} onChange={onToggle} />}
        />
        <SettingRow
          id="local-seat-url"
          title={m.settingsLocalSeatEndpoint()}
          description={m.settingsLocalSeatEndpointDescription({ url: LOCAL_ENDPOINT_SAMPLE })}
          control={
            <Input
              mono
              aria-label={m.settingsLocalSeatEndpointLabel()}
              placeholder={LOCAL_ENDPOINT_SAMPLE}
              value={draft.baseUrl}
              onChange={(event) => onDraft({ ...draft, baseUrl: event.target.value })}
              onBlur={onCommit}
              onKeyDown={commitOnEnter}
              style={fieldStyle}
            />
          }
        />
        <SettingRow
          id="local-seat-model"
          title={m.settingsLocalSeatModel()}
          description={m.settingsLocalSeatModelDescription({ model: LOCAL_MODEL_SAMPLE })}
          control={
            <Input
              mono
              aria-label={m.settingsLocalSeatModelLabel()}
              placeholder={LOCAL_MODEL_SAMPLE}
              value={draft.model}
              onChange={(event) => onDraft({ ...draft, model: event.target.value })}
              onBlur={onCommit}
              onKeyDown={commitOnEnter}
              style={fieldStyle}
            />
          }
        />
      </div>
    </div>
  );
}

export function LocalSeatSection() {
  const {
    value: view,
    error,
    refresh,
    save,
  } = useSettingSave(() => window.infinitary.settings.getLocalOrchestrator());
  /** What is typed in the two fields and not saved yet. */
  const [typed, setTyped] = useState<Partial<LocalOrchestratorSetting>>({});
  const loadFirstRun = useShellStore((s) => s.loadFirstRun);
  useEffect(() => void refresh(), [refresh]);
  const draft = { ...(view?.setting ?? DEFAULT_LOCAL_ORCHESTRATOR_SETTING), ...typed };

  const write = (setting: LocalOrchestratorSetting) => {
    setTyped({});
    void save(
      () => window.infinitary.settings.setLocalOrchestrator(setting),
      (now) => ({ ...now, setting }),
    ).then((made) => {
      // One not saved stays in the fields to try again, under what was typed since.
      if (!made) setTyped((now) => ({ ...typed, ...now }));
      // The seat is a model that can answer: the stage's gate follows it.
      else void loadFirstRun();
    });
  };

  const commit = () => {
    if (!view) return;
    if (draft.baseUrl === view.setting.baseUrl && draft.model === view.setting.model) return;
    write(draft);
  };

  return (
    <LocalSeatSectionView
      view={view}
      draft={draft}
      error={error}
      onToggle={(enabled) => write({ ...draft, enabled })}
      onDraft={({ baseUrl, model }) => setTyped({ baseUrl, model })}
      onCommit={commit}
    />
  );
}
