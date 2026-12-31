import { OPENROUTER_PROVIDER_ID } from "@shared/budgetProviders";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  LIVE_VOICE_APPROVAL_VERSION,
  LIVE_VOICE_SOURCES,
  type LiveVoiceCatalog,
  type LiveVoiceCatalogVoice,
  type LiveVoiceLock,
  type LiveVoiceModel,
  type LiveVoiceMoves,
  type LiveVoicePick,
  type LiveVoiceSource,
  type LiveVoiceView,
  liveVoiceCheckLine,
  liveVoiceConsent,
  liveVoiceListUnread,
  liveVoiceMoves,
  liveVoiceSourceName,
  NOVA_VOICE_REGIONS,
  OPENAI_VOICE_ADDRESS,
} from "@shared/liveVoice";
import type { LiveVoiceSample } from "@shared/liveVoiceSample";
import type { LiveVoiceStyleSet } from "@shared/liveVoiceStyle";
import { BEDROCK_PROVIDER_ID, GROK_PROVIDER_ID } from "@shared/providers";
import { Fragment, useEffect, useState } from "react";
import { CustomApiDialog, CustomApiForm } from "../accounts/CustomApiForm";
import { useShellStore } from "../app/store";
import { RowMenu, type RowMenuItem, WorkingMark } from "../design";
import { ConsentDialog } from "../design/core/ConsentDialog";
import { arrivalOf } from "./accountArrival";
import {
  KEYED_VOICE_SOURCES,
  type KeyedVoiceSource,
  LiveVoiceKeyDialog,
  removeVoiceKey,
  setVoiceKey,
  VOICE_KEY_WORDS,
} from "./LiveVoiceKeyDialog";
import { LiveVoiceStyle } from "./LiveVoiceStyle";
import { MODELS_WORDS } from "./modelsWords";
import {
  CHOICE_NOTE_STYLE,
  ChoiceProvider,
  ChoiceRow,
  ChoiceSection,
  LockedChoice,
} from "./SupportedChoices";
import { SettingError } from "./settingRows";
import { rowAt, type SettingDraw } from "./settingSave";
import { useSettingSave } from "./useSettingSave";

/** The name a new connection for OpenAI's voices is filled in with. */
// i18n-exempt: a product's own name
const OPENAI_CONNECTION_NAME = "OpenAI";

const NOTE_STYLE = CHOICE_NOTE_STYLE;

/** Where a locked source's sign-in starts: its provider's Add account in Intelligence. */
const SIGN_IN_PROVIDER: Record<"xai" | "bedrock" | "openrouter", string> = {
  xai: GROK_PROVIDER_ID,
  bedrock: BEDROCK_PROVIDER_ID,
  openrouter: OPENROUTER_PROVIDER_ID,
};

type Dialog =
  /** `answer` hears whether the person agreed, for Hear it, which asks for its sample then. */
  | { kind: "approve"; model: LiveVoiceModel; answer?: (agreed: boolean) => void }
  | { kind: "key"; source: KeyedVoiceSource }
  /** The connection form, for a first mate's computer that keeps no OpenAI key by itself. */
  | { kind: "connection" };

/** Read at each use: a window drawn without the app's bridge, as a test draws it, reads nothing. */
function modelsApi() {
  return window.infinitary.models;
}

const keyOf = (pick: LiveVoicePick) => `${pick.source}/${pick.model}`;

/** The places of the changes that no voice's row carries. */
const OFF = "off";
const STYLE = "style";
const APPROVE = "approve";
const keyAt = (source: KeyedVoiceSource) => `key-${source}`;
const removeKeyAt = (source: KeyedVoiceSource) => `remove-key-${source}`;

const drawStyle =
  ({ speaker, ...shared }: LiveVoiceStyleSet): SettingDraw<LiveVoiceView> =>
  (view) =>
    view.style
      ? {
          ...view,
          style: {
            ...view.style,
            ...shared,
            ...(speaker && view.style.pick
              ? { pick: { ...view.style.pick, speaker: speaker.speaker } }
              : {}),
          },
        }
      : view;

/** The group's own words where the home refuses with none a person can use. */
const orWords = async <T,>(answer: Promise<T>, words: string): Promise<T> => {
  try {
    return await answer;
  } catch {
    throw new Error(words);
  }
};

/** A model and its provider, since two providers may offer the same model. */
function lineOf(model: Pick<LiveVoiceModel, "name" | "source">): string {
  return m.settingsLiveVoiceLine({
    model: model.name,
    provider: liveVoiceSourceName(model.source),
  });
}

/** A voice's own name in the list, which says the provider in between for OpenRouter's. */
function nameOf(source: LiveVoiceSource, voice: Pick<LiveVoiceCatalogVoice, "name">): string {
  return source === "openrouter"
    ? m.settingsLiveVoiceThrough({ model: voice.name, provider: liveVoiceSourceName(source) })
    : m.settingsLiveVoiceVoiceName({ model: voice.name });
}

const MOVES: Record<LiveVoiceMoves, () => string> = {
  full: m.settingsLiveVoiceMovesFull,
  answers: m.settingsLiveVoiceMovesAnswers,
  talks: m.settingsLiveVoiceMovesTalks,
};

const PRICE: Record<LiveVoiceSource, () => string> = {
  xai: m.settingsLiveVoicePriceGrok,
  gemini: m.settingsLiveVoicePriceGemini,
  openai: m.settingsLiveVoicePriceOpenai,
  bedrock: m.settingsLiveVoicePriceBedrock,
  openrouter: m.settingsLiveVoicePriceOpenrouter,
};

/** Whether an OpenAI key can be kept by itself: not on a computer from before it, or with no Secrets. */
function keepsOpenAiKey(view: LiveVoiceView): boolean {
  return view.openAiKey !== undefined && view.openAiKey !== "unavailable";
}

/** Whether a key kept for Live voice is there to replace or remove, taken by its provider or not. */
function keyKept(state: LiveVoiceView["geminiKey"] | undefined): boolean {
  return state === "kept" || state === "rejected";
}

/** What a locked source needs, whatever the person has. */
function needOf(source: LiveVoiceSource, openAiKeyAlone: boolean): string {
  switch (source) {
    case "xai":
      return m.settingsLiveVoiceNeedGrok();
    case "gemini":
      return m.settingsLiveVoiceNeedGemini();
    case "openai":
      return openAiKeyAlone
        ? m.settingsLiveVoiceNeedOpenaiKey()
        : m.settingsLiveVoiceNeedOpenai({ address: OPENAI_VOICE_ADDRESS });
    case "bedrock":
      return m.settingsLiveVoiceNeedBedrock({ regions: formatList(NOVA_VOICE_REGIONS) });
    case "openrouter":
      return m.settingsLiveVoiceNeedOpenrouter();
  }
}

/** Why a sign-in or key the person has does not count; nothing when they have none. */
function whyOf(source: LiveVoiceSource, reason: LiveVoiceLock): string | undefined {
  const provider = liveVoiceSourceName(source);
  switch (reason) {
    case "no-account":
      return undefined;
    case "no-key":
      return source === "openai" ? m.settingsLiveVoiceWhyOpenaiNoKey() : undefined;
    case "key-only":
      return m.settingsLiveVoiceWhyKeyOnly();
    case "paused":
      return source === "openai"
        ? m.settingsLiveVoiceWhyOpenaiPaused()
        : m.settingsLiveVoiceWhyPaused({ provider });
    case "signed-out":
      return m.settingsLiveVoiceWhySignedOut({ provider });
    case "key-rejected":
      return source === "openai"
        ? m.settingsLiveVoiceOpenaiKeyRejected()
        : m.settingsLiveVoiceKeyRejected();
    case "no-storage":
      return m.settingsLiveVoiceWhyNoStorage();
    case "other-plan":
      return m.settingsLiveVoiceWhyOtherPlan();
    case "no-profile":
      return m.settingsLiveVoiceWhyNoProfile();
    case "region":
      return m.settingsLiveVoiceWhyRegion();
    case "custom-address":
      return source === "bedrock"
        ? m.settingsLiveVoiceWhyBedrockAddress()
        : m.settingsLiveVoiceWhyOpenaiAddress({ address: OPENAI_VOICE_ADDRESS });
    case "key-command":
      return m.settingsLiveVoiceWhyOpenaiCommand();
    case "list-region":
      return m.settingsLiveVoiceWhyListRegion();
    case "list-limited":
      return m.settingsLiveVoiceWhyListLimited();
    case "list-unreachable":
      return m.settingsLiveVoiceWhyListUnreachable();
    case "list-failed":
      return m.settingsLiveVoiceWhyListFailed();
  }
}

/** The step that unlocks a source, or none where nothing here can. */
function unlockWords(source: LiveVoiceSource, reason: LiveVoiceLock): string | undefined {
  switch (source) {
    case "xai":
      return m.settingsLiveVoiceUnlockGrok();
    case "gemini":
      if (reason === "no-storage" || liveVoiceListUnread(reason)) return undefined;
      return reason === "key-rejected"
        ? m.settingsLiveVoiceReplaceKey()
        : m.settingsLiveVoiceAddKey();
    case "openai":
      return reason === "key-rejected"
        ? m.settingsLiveVoiceReplaceOpenaiKey()
        : m.settingsLiveVoiceUnlockOpenai();
    case "bedrock":
      return m.settingsLiveVoiceUnlockBedrock();
    case "openrouter":
      return m.settingsLiveVoiceUnlockOpenrouter();
  }
}

/**
 * Every source as the list draws it. A first mate's computer from before
 * the catalog sends only the voices its sign-ins reach, so only those show.
 */
export function catalogOf(view: LiveVoiceView): LiveVoiceCatalog[] {
  if (view.sources) return view.sources;
  return LIVE_VOICE_SOURCES.flatMap((source): LiveVoiceCatalog[] => {
    const voices = view.models
      .filter((row) => row.source === source)
      .map(({ model, name, refused }) => ({
        model,
        name,
        moves: liveVoiceMoves({ source, model }),
        ...(refused ? { refused } : {}),
      }));
    return voices.length ? [{ source, state: "ready", voices }] : [];
  });
}

/**
 * The Live voice group (docs/live-voice.md, "Settings"): every provider the
 * app can hold a call through, in the open. A ready provider's voices are
 * radio rows saying what each can do on a call and what it costs; a locked
 * one says what it needs, why a sign-in the person has does not count, and
 * offers the one step that unlocks it. A first pick of a source goes through
 * its approval screen, and every new pick holds one short test call before
 * it is kept. The Gemini and OpenAI keys share one write-only dialog; nothing
 * here reads one back. The list is read again when the accounts change (`accountsKey`),
 * when the key changes and when an unlock step closes.
 */
export function LiveVoiceGroup({
  accountsKey = "",
  onGeminiKept,
  decisionsGeminiKept = false,
}: {
  accountsKey?: string;
  /** Hears whether a Gemini key is kept here, each time the view is read. */
  onGeminiKept?: (kept: boolean) => void;
  /**
   * Whether Decisions keeps a Gemini key. The two keys stay apart, each spent
   * only through its own broker in Secrets, so a locked Google row says so
   * (INF-16350's plan) rather than leave that key looking like it counts.
   */
  decisionsGeminiKept?: boolean;
}) {
  const callsShown = useShellStore((s) => s.callsShown);
  const {
    value: view,
    errors,
    working,
    refresh: read,
    save,
    orSay,
  } = useSettingSave(() => modelsApi().liveVoice());
  /**
   * The model this window's newest test call tried, for a home from before
   * the view named it (`tried`). A failed test call keeps the earlier pick,
   * so the line names the tried model, never the pick.
   */
  const [checked, setChecked] = useState<LiveVoiceModel | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /** The pick whose test call the home holds now. */
  const checking = working?.find((at) => at.includes("/"));

  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of accounts is the reason to read again
  useEffect(() => void read(), [read, accountsKey]);
  const geminiKept = keyKept(view?.geminiKey);
  useEffect(() => {
    if (view) onGeminiKept?.(geminiKept);
  }, [view, geminiKept, onGeminiKept]);

  if (!view) return null;
  const keysKept = KEYED_VOICE_SOURCES.filter((source) =>
    keyKept(source === "gemini" ? view.geminiKey : view.openAiKey),
  );
  // Secrets sends a person here to remove a key kept on an alpha, whatever build runs now.
  if (!callsShown && !keysKept.length) return null;

  const removeKey = (source: KeyedVoiceSource): RowMenuItem => ({
    id: "remove-key",
    label: VOICE_KEY_WORDS[source].remove(),
    onSelect: () =>
      // Which of the provider's voices then need a key is the home's to say.
      void save(() => removeVoiceKey(source), undefined, removeKeyAt(source)),
  });
  const removing = (source: KeyedVoiceSource) => working?.includes(removeKeyAt(source)) ?? false;
  const keyMenu = (source: KeyedVoiceSource, items: RowMenuItem[]) => (
    <RowMenu label={VOICE_KEY_WORDS[source].actions()} items={items} size={24} />
  );

  const shell = (children: React.ReactNode) => (
    <ChoiceSection
      group="live-voice"
      heading={m.settingsLiveVoiceHeading()}
      intro={m.settingsLiveVoiceSubtitle()}
    >
      {children}
    </ChoiceSection>
  );

  if (!callsShown)
    return shell(
      keysKept.map((source) => (
        <div
          key={source}
          data-live-voice-source={source}
          style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}
        >
          <span style={{ ...NOTE_STYLE, flex: 1 }}>{liveVoiceSourceName(source)}</span>
          {removing(source) && <WorkingMark />}
          {keyMenu(source, [removeKey(source)])}
          <SettingError error={errors?.[removeKeyAt(source)]} surface="live-voice-key" />
        </div>
      )),
    );

  const choose = (model: LiveVoiceModel, approve: boolean) => {
    setChecked(model);
    void save(
      () =>
        orWords(
          modelsApi().setLiveVoice({
            pick: { source: model.source, model: model.model },
            ...(approve ? { approve: LIVE_VOICE_APPROVAL_VERSION } : {}),
          }),
          m.settingsLiveVoicePickFailed({ model: model.name }),
        ),
      undefined,
      keyOf(model),
    );
  };
  const turnOff = () =>
    void save(
      () => modelsApi().setLiveVoice({ pick: null }),
      (now) => ({ ...now, pick: null, state: "none", check: undefined, tried: undefined }),
      OFF,
    );
  const approved = (source: LiveVoiceSource) =>
    (view.approvals[source] ?? 0) >= view.approvalVersion;
  const unlock = (source: LiveVoiceSource) => {
    if (source === "gemini") setDialog({ kind: "key", source });
    else if (source === "openai")
      setDialog(keepsOpenAiKey(view) ? { kind: "key", source } : { kind: "connection" });
    else
      useShellStore.setState({
        accountArrival: arrivalOf({
          target: "subscriptions",
          addAccount: SIGN_IN_PROVIDER[source],
        }),
      });
  };

  /** Hear it on the pick; a source with no current approval shows its approval screen first. */
  const hear = async (model: LiveVoiceModel): Promise<LiveVoiceSample | null> => {
    const pick = { source: model.source, model: model.model };
    const ask = async () => {
      const sample = await modelsApi().hearLiveVoice(pick);
      // A provider that refused the style is named beside the settings from now on.
      if (sample.outcome !== "approve") void read();
      return sample;
    };
    if (approved(model.source)) {
      const sample = await ask();
      if (sample.outcome !== "approve") return sample;
    }
    const agreed = await new Promise<boolean>((answer) =>
      setDialog({ kind: "approve", model, answer }),
    );
    if (!agreed) return null;
    await orSay(
      save(
        () => modelsApi().setLiveVoice({ pick, approve: LIVE_VOICE_APPROVAL_VERSION }),
        undefined,
        APPROVE,
      ),
      APPROVE,
    );
    return ask();
  };

  const closeDialog = () => {
    if (dialog?.kind === "approve") dialog.answer?.(false);
    setDialog(null);
  };
  /** Replace and Remove, on the row of a provider whose own key is kept here. */
  const keyMenuOf = (entry: LiveVoiceCatalog) => {
    const source = keysKept.find((kept) => kept === entry.source);
    if (!source) return undefined;
    if (
      entry.state === "locked" &&
      entry.reason !== "key-rejected" &&
      !liveVoiceListUnread(entry.reason)
    )
      return undefined;
    return keyMenu(source, [
      {
        id: "key",
        label: VOICE_KEY_WORDS[source].replace(),
        onSelect: () => setDialog({ kind: "key", source }),
      },
      removeKey(source),
    ]);
  };

  const catalog = catalogOf(view);
  const pickKey = view.pick ? keyOf(view.pick) : null;
  // The home keeps the tried model with the check, so Settings opened again still names it.
  const tried = view.tried ?? checked;
  const triedKey = tried ? keyOf(tried) : null;
  const statusOf = (source: LiveVoiceSource, voice: LiveVoiceCatalogVoice): string | undefined => {
    const key = keyOf({ source, model: voice.model });
    if (checking)
      return checking === key ? m.settingsLiveVoiceChecking({ model: voice.name }) : undefined;
    if (errors?.[key]) return errors[key];
    if (view.check && triedKey === key) return liveVoiceCheckLine(view.check, { name: voice.name });
    return undefined;
  };
  // Call with no voice picked lands on the first voice it could pick, else the first unlock step.
  const firstReady = catalog.find((entry) => entry.state === "ready" && entry.voices.length);
  const landing = firstReady
    ? `voice:${keyOf({ source: firstReady.source, model: firstReady.voices[0]?.model ?? "" })}`
    : catalog.find((entry) => entry.state === "locked" && unlockWords(entry.source, entry.reason))
        ?.source;

  // A pick no row carries - a voice its provider no longer lists, or a provider an older
  // first mate's computer leaves out - is still named, so the list never reads as nothing picked.
  const pickDrawn =
    !view.pick ||
    catalog.some((entry) =>
      entry.state === "ready"
        ? entry.source === view.pick?.source &&
          entry.voices.some((voice) => voice.model === view.pick?.model)
        : entry.source === view.pick?.source && !liveVoiceListUnread(entry.reason),
    );
  const pickName =
    view.models.find((row) => row.source === view.pick?.source && row.model === view.pick?.model)
      ?.name ?? view.pick?.model;

  return shell(
    <>
      <div
        role="radiogroup"
        aria-label={m.settingsLiveVoiceHeading()}
        data-live-voice-list=""
        className="fm-choices-list"
      >
        <ChoiceRow
          checked={!view.pick}
          disabled={checking !== undefined}
          name={m.settingsLiveVoiceCallsOff()}
          about={m.settingsLiveVoiceCallsOffNote()}
          status={errors?.[OFF]}
          data={{ "data-live-voice-off": "" }}
          onPick={turnOff}
        />
        {!pickDrawn && pickName && (
          <span data-live-voice-pick-gone="" style={{ ...NOTE_STYLE, color: "var(--warn)" }}>
            {m.settingsLiveVoiceUnavailable({ model: pickName })}
          </span>
        )}
        {catalog.map((entry) => {
          const provider = liveVoiceSourceName(entry.source);
          const pickedHere = view.pick?.source === entry.source;
          const keyed = KEYED_VOICE_SOURCES.find((source) => source === entry.source);
          return (
            <ChoiceProvider
              key={entry.source}
              name={m.settingsLiveVoiceProviderName({ provider })}
              state={
                keyed && removing(keyed)
                  ? m.uiButtonPending()
                  : entry.state === "ready"
                    ? m.settingsLiveVoiceStateReady()
                    : m.settingsLiveVoiceStateLocked()
              }
              tone={entry.state === "ready" ? "ok" : "muted"}
              menu={keyMenuOf(entry)}
              data={{ "data-live-voice-source": entry.source, "data-state": entry.state }}
            >
              {entry.source === "openai" &&
                entry.state === "ready" &&
                view.openAiKey === "rejected" && (
                  <span style={{ ...NOTE_STYLE, color: "var(--warn)" }}>
                    {m.settingsLiveVoiceOpenaiKeyStoodIn()}
                  </span>
                )}
              {entry.state === "ready" ? (
                entry.voices.length ? (
                  entry.voices.map((voice) => {
                    const key = keyOf({ source: entry.source, model: voice.model });
                    const model: LiveVoiceModel = {
                      source: entry.source,
                      model: voice.model,
                      name: voice.name,
                    };
                    const styled =
                      pickKey === key &&
                      (view.state === "ready" || !approved(entry.source)) &&
                      view.style?.pick
                        ? { ...view.style, pick: view.style.pick }
                        : undefined;
                    return (
                      <Fragment key={key}>
                        <ChoiceRow
                          checked={pickKey === key}
                          disabled={checking !== undefined}
                          name={nameOf(entry.source, voice)}
                          label={lineOf(model)}
                          about={m.settingsLiveVoiceAbout({
                            moves: MOVES[voice.moves](),
                            price: PRICE[entry.source](),
                          })}
                          {...(voice.refused ? { warning: m.settingsLiveVoiceCannotCall() } : {})}
                          status={statusOf(entry.source, voice)}
                          data={{
                            "data-live-voice-voice": key,
                            ...(landing === `voice:${key}` ? { "data-live-voice-land": "" } : {}),
                          }}
                          onPick={() => {
                            if (pickKey === key && view.state === "ready") return;
                            if (approved(entry.source)) choose(model, false);
                            else setDialog({ kind: "approve", model });
                          }}
                        />
                        {styled && (
                          <LiveVoiceStyle
                            style={styled}
                            modelName={voice.name}
                            disabled={checking !== undefined}
                            error={errors?.[STYLE]}
                            onSet={(sent) =>
                              void save(
                                () => modelsApi().setLiveVoiceStyle(sent),
                                drawStyle(sent),
                                rowAt(STYLE, Object.keys(sent).join()),
                              )
                            }
                            onHear={() => hear(model)}
                          />
                        )}
                      </Fragment>
                    );
                  })
                ) : (
                  <span style={NOTE_STYLE}>
                    {view.geminiLeftOut
                      ? m.settingsLiveVoiceGeminiLeftOut({
                          names: formatList(view.geminiLeftOut.names),
                          supported: formatList(view.geminiLeftOut.supported),
                        })
                      : m.settingsLiveVoiceGeminiNone()}
                  </span>
                )
              ) : liveVoiceListUnread(entry.reason) ? (
                // Its key is kept, so what a key would unlock is left unsaid.
                <span
                  data-live-voice-locked={entry.reason}
                  style={{ ...NOTE_STYLE, color: "var(--warn)" }}
                >
                  {whyOf(entry.source, entry.reason)}
                </span>
              ) : (
                <LockedChoice
                  names={
                    entry.voices.length
                      ? m.settingsLiveVoiceVoiceList({
                          names: formatList(
                            entry.voices.map((voice) => nameOf(entry.source, voice)),
                          ),
                        })
                      : m.settingsLiveVoiceGeminiVoices()
                  }
                  need={needOf(entry.source, keepsOpenAiKey(view))}
                  warnings={[
                    whyOf(entry.source, entry.reason),
                    entry.source === "gemini" && decisionsGeminiKept
                      ? m.settingsLiveVoiceDecisionsKeyApart()
                      : undefined,
                    pickedHere ? m.settingsLiveVoicePickGone() : undefined,
                  ].filter((line): line is string => Boolean(line))}
                  act={(() => {
                    const label = unlockWords(entry.source, entry.reason);
                    return label
                      ? {
                          label,
                          data: {
                            "data-live-voice-unlock": entry.source,
                            ...(landing === entry.source ? { "data-live-voice-land": "" } : {}),
                          },
                          onPress: () => unlock(entry.source),
                        }
                      : undefined;
                  })()}
                  data={{ "data-live-voice-locked": entry.reason }}
                />
              )}
              {keyed && (
                <SettingError error={errors?.[removeKeyAt(keyed)]} surface="live-voice-key" />
              )}
            </ChoiceProvider>
          );
        })}
      </div>
      {dialog?.kind === "approve" && (
        <ConsentDialog
          title={m.settingsLiveVoiceTurnOnTitle({ model: dialog.model.name })}
          facts={MODELS_WORDS.decisionDisclosureLabels.map(
            (label, index) => [label, liveVoiceConsent(dialog.model)[index] ?? ""] as const,
          )}
          act={m.settingsLiveVoiceTurnOn()}
          onClose={closeDialog}
          onAct={() => {
            if (dialog.answer) dialog.answer(true);
            else choose(dialog.model, true);
            closeDialog();
          }}
        />
      )}
      {dialog?.kind === "key" && (
        <LiveVoiceKeyDialog
          source={dialog.source}
          saving={working?.includes(keyAt(dialog.source)) ?? false}
          problem={errors?.[keyAt(dialog.source)]}
          onSave={(key) =>
            save(
              () => orWords(setVoiceKey(dialog.source, key), m.settingsLiveVoiceKeyNotKept()),
              undefined,
              keyAt(dialog.source),
            )
          }
          onClose={closeDialog}
        />
      )}
      {dialog?.kind === "connection" && (
        <CustomApiDialog
          onClose={() => {
            closeDialog();
            void read();
          }}
        >
          <CustomApiForm
            preset={{ label: OPENAI_CONNECTION_NAME, baseUrl: OPENAI_VOICE_ADDRESS }}
            onClose={() => {
              closeDialog();
              void read();
            }}
            onSaved={() => void read()}
          />
        </CustomApiDialog>
      )}
    </>,
  );
}
