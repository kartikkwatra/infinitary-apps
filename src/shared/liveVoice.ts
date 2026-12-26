import { z } from "zod";
import { shellBrowserSchema } from "./cards";
import * as m from "./i18n/messages.generated";
import { GROK_PROVIDER_ID } from "./providers";
import { VOICE_MOVES } from "./voiceMoves";

export const voiceViewSchema = z.enum(["list", "stack", "conversation"]);

/**
 * Live voice models (docs/live-voice.md): the models a call with the first
 * mate talks through, listed from the person's sign-ins and keys, picked
 * once in Settings, Intelligence, Models, Live voice, as Decisions picks its
 * model. A pick is kept only after its approval screen and one test call.
 */

/**
 * Where a live voice model comes from: a Grok subscription sign-in, a Gemini
 * key kept in Secrets, an Amazon Bedrock account's AWS profile, a connection
 * to OpenAI with a key, or an OpenRouter account. An older app knows only the
 * first two (`src/shared/contract-changes/live-voice-sources.md`).
 */
export const LIVE_VOICE_SOURCES = ["xai", "gemini", "openai", "bedrock", "openrouter"] as const;
export const liveVoiceSourceSchema = z.enum(LIVE_VOICE_SOURCES);
export type LiveVoiceSource = z.infer<typeof liveVoiceSourceSchema>;

/** The provider a Grok live voice model is listed through, as the accounts list names it. */
export const LIVE_VOICE_GROK_PROVIDER = GROK_PROVIDER_ID;

/**
 * Grok Voice, which xAI's model list leaves out, so the app's own adapter
 * lists it for every Grok subscription sign-in.
 */
export const GROK_VOICE_MODEL = "grok-voice-latest";
// i18n-exempt: a product's own name
export const GROK_VOICE_NAME = "Grok Voice";

/**
 * The voices of the other providers, which their model lists leave out or
 * the app does not read: each is listed for the accounts that reach it, and
 * its test call says whether that account may use it.
 */
// i18n-exempt: products' own names
export const NOVA_VOICE_MODELS = [
  { model: "amazon.nova-2-5-sonic", name: "Nova 2.5 Sonic" },
  { model: "amazon.nova-2-sonic-v1:0", name: "Nova 2 Sonic" },
] as const;
export const GPT_LIVE_MODEL = "gpt-live-1.2";
/** The GPT-Live an earlier build offered; a pick saved on it reads as `GPT_LIVE_MODEL`. */
export const EARLIER_GPT_LIVE_MODEL = "gpt-live-1.1";
// i18n-exempt: products' own names
export const OPENAI_VOICE_MODELS = [
  { model: GPT_LIVE_MODEL, name: "GPT-Live 1.2" },
  { model: "gpt-realtime-2.1", name: "GPT-Realtime-2.1" },
] as const;
export const OPENROUTER_GROK_VOICE_MODEL = "x-ai/grok-voice";

/** OpenAI's own API address, the one a connection's key must be saved for to reach its voices. */
export const OPENAI_VOICE_ADDRESS = "https://api.openai.com/v1";

/** The AWS regions Amazon serves Nova Sonic from. */
export const NOVA_VOICE_REGIONS = [
  "us-east-1",
  "us-west-2",
  "eu-north-1",
  "ap-northeast-1",
] as const;

/** The approval screen's version: a newer screen asks again before a call uses that source. */
export const LIVE_VOICE_APPROVAL_VERSION = 1;

export const liveVoicePickSchema = z.strictObject({
  source: liveVoiceSourceSchema,
  model: z.string().min(1).max(160),
});
export type LiveVoicePick = z.infer<typeof liveVoicePickSchema>;

/** The saved row (`live-voice`): the pick and each source's approval, never a key. */
export const liveVoiceSettingsSchema = z.strictObject({
  version: z.literal(1),
  pick: liveVoicePickSchema.nullable(),
  approvals: z.strictObject({
    xai: z.number().int().positive().optional(),
    gemini: z.number().int().positive().optional(),
    bedrock: z.number().int().positive().optional(),
    openai: z.number().int().positive().optional(),
    openrouter: z.number().int().positive().optional(),
  }),
});
export type LiveVoiceSettings = z.infer<typeof liveVoiceSettingsSchema>;

export const DEFAULT_LIVE_VOICE: LiveVoiceSettings = { version: 1, pick: null, approvals: {} };

/** One model the person's sign-ins and keys reach, as the list shows it. */
export const liveVoiceModelSchema = z.strictObject({
  source: liveVoiceSourceSchema,
  model: z.string().min(1).max(160),
  name: z.string().min(1).max(200),
  /** Its test call came back without speech or work on this computer: it cannot hold a call. */
  refused: z.boolean().optional(),
});
export type LiveVoiceModel = z.infer<typeof liveVoiceModelSchema>;

/**
 * What a voice can do on a call, from what its protocol carries
 * (docs/live-voice.md, "Moving through the cards" and "Buttons held for the
 * click"): `full` moves through cards, answers them and confirms a held
 * button after a spoken yes, since its provider names each turn; `answers`
 * moves and answers but leaves held buttons to the click, since its provider
 * names no turns; `talks` calls no tool, so the first mate makes every move.
 */
export const LIVE_VOICE_MOVES = ["full", "answers", "talks"] as const;
export const liveVoiceMovesSchema = z.enum(LIVE_VOICE_MOVES);
export type LiveVoiceMoves = z.infer<typeof liveVoiceMovesSchema>;

/** The one owner of what each voice can do on a call; a call reads `namesTurns` from it. */
export function liveVoiceMoves(pick: LiveVoicePick): LiveVoiceMoves {
  switch (pick.source) {
    case "xai":
    case "openrouter":
      return "full";
    case "openai":
      return pick.model === GPT_LIVE_MODEL ? "talks" : "full";
    case "gemini":
    case "bedrock":
      return "answers";
  }
}

/**
 * Why a source offers no voice, read only from typed facts the first mate's
 * computer holds about its sign-ins and keys:
 * - `no-account`: nothing signed in for it;
 * - `key-only`: a Grok API key, which Grok Voice does not take;
 * - `paused`: its sign-in or connection is turned off;
 * - `signed-out`: its sign-in is known to be signed out;
 * - `no-key`: no Gemini key kept for Live voice, or an OpenAI connection with none;
 * - `key-rejected`: Google refused the kept key;
 * - `no-storage`: this computer cannot keep a key;
 * - `other-plan`: a Codex subscription, which OpenAI's voices do not take;
 * - `no-profile`: an Amazon Bedrock sign-in with a key and no AWS profile;
 * - `region`: an AWS region Nova Sonic is not served from;
 * - `custom-address`: an organization's own Bedrock address, or a connection
 *   to OpenAI at an address other than `https://api.openai.com/v1`;
 * - `key-command`: an OpenAI connection whose key comes from a command.
 */
export const LIVE_VOICE_LOCKS = [
  "no-account",
  "key-only",
  "paused",
  "signed-out",
  "no-key",
  "key-rejected",
  "no-storage",
  "other-plan",
  "no-profile",
  "region",
  "custom-address",
  "key-command",
] as const;
export const liveVoiceLockSchema = z.enum(LIVE_VOICE_LOCKS);
export type LiveVoiceLock = z.infer<typeof liveVoiceLockSchema>;

/** One voice a source offers, or would offer once unlocked. */
export const liveVoiceCatalogVoiceSchema = z.strictObject({
  model: z.string().min(1).max(160),
  name: z.string().min(1).max(200),
  moves: liveVoiceMovesSchema,
  /** As `LiveVoiceModel.refused`. */
  refused: z.boolean().optional(),
});
export type LiveVoiceCatalogVoice = z.infer<typeof liveVoiceCatalogVoiceSchema>;

/**
 * One provider in the Live voice list, ready or locked
 * (`src/shared/contract-changes/live-voice-catalog.md`). A locked source
 * names the voices it would offer from the app's own constants, except
 * Gemini, whose names only Google's list read with a key supplies.
 */
export const liveVoiceCatalogSchema = z.discriminatedUnion("state", [
  z.strictObject({
    source: liveVoiceSourceSchema,
    state: z.literal("ready"),
    voices: z.array(liveVoiceCatalogVoiceSchema),
  }),
  z.strictObject({
    source: liveVoiceSourceSchema,
    state: z.literal("locked"),
    reason: liveVoiceLockSchema,
    voices: z.array(liveVoiceCatalogVoiceSchema),
  }),
]);
export type LiveVoiceCatalog = z.infer<typeof liveVoiceCatalogSchema>;

/** Where the Gemini key stands: none kept, kept, or refused by Google. */
export const liveVoiceKeyStateSchema = z.enum(["none", "kept", "rejected", "unavailable"]);
export type LiveVoiceKeyState = z.infer<typeof liveVoiceKeyStateSchema>;

/**
 * What a pick's test call came to: `passed` once the model spoke and called
 * work; `refused` when it answered without both, which marks it; `unreachable`
 * when it could not be reached, which marks nothing.
 */
export const liveVoiceCheckSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("passed") }),
  z.strictObject({ outcome: z.literal("refused") }),
  z.strictObject({
    outcome: z.literal("unreachable"),
    reason: z.enum(["timeout", "sign-in", "limited", "network", "no-account"]),
  }),
]);
export type LiveVoiceCheck = z.infer<typeof liveVoiceCheckSchema>;

/**
 * The pick as it stands: `ready` while a call can open on it, `unavailable`
 * when its sign-in or key is gone, `none` with nothing picked or a saved pick
 * on a voice the app stopped offering.
 */
export const liveVoicePickStateSchema = z.enum(["none", "ready", "unavailable"]);

export const liveVoiceViewSchema = z.strictObject({
  pick: liveVoicePickSchema.nullable(),
  state: liveVoicePickStateSchema,
  models: z.array(liveVoiceModelSchema),
  geminiKey: liveVoiceKeyStateSchema,
  approvals: liveVoiceSettingsSchema.shape.approvals,
  approvalVersion: z.number().int().positive(),
  /** The newest pick's test call, until the next write. */
  check: liveVoiceCheckSchema.optional(),
  /**
   * The model that test call tried, beside `check`: a failed one keeps the
   * earlier pick, so `pick` never names it. A home from before it sends none
   * (`src/shared/contract-changes/live-voice-check-tried.md`).
   */
  tried: liveVoicePickSchema.optional(),
  /**
   * Every source in `LIVE_VOICE_SOURCES` order, ready or locked with its
   * reason. A home from before it sends none, and a view then lists only
   * `models` (`src/shared/contract-changes/live-voice-catalog.md`).
   */
  sources: z.array(liveVoiceCatalogSchema).optional(),
});
export type LiveVoiceView = z.infer<typeof liveVoiceViewSchema>;

/** A write from Settings: the pick (null turns calls off) and, from the approval screen, its approval. */
export const liveVoiceSetSchema = z.strictObject({
  pick: liveVoicePickSchema.nullable(),
  /** The approval screen's version the person just approved for the pick's source. */
  approve: z.number().int().positive().optional(),
});
export type LiveVoiceSet = z.infer<typeof liveVoiceSetSchema>;

/** Whether a source's approval covers the current screen. */
export function liveVoiceApproved(settings: LiveVoiceSettings, source: LiveVoiceSource): boolean {
  return (settings.approvals[source] ?? 0) >= LIVE_VOICE_APPROVAL_VERSION;
}

// i18n-exempt: providers' own names
const SOURCE_NAMES: Record<LiveVoiceSource, string> = {
  xai: "Grok",
  gemini: "Google",
  bedrock: "Amazon Bedrock",
  openai: "OpenAI",
  openrouter: "OpenRouter",
};

/** The provider's name a source shows. */
export function liveVoiceSourceName(source: LiveVoiceSource): string {
  return SOURCE_NAMES[source];
}

const COSTS: Record<LiveVoiceSource, () => string> = {
  xai: m.settingsLiveVoiceCostGrok,
  gemini: m.settingsLiveVoiceCostGemini,
  bedrock: m.settingsLiveVoiceCostBedrock,
  openai: m.settingsLiveVoiceCostOpenai,
  openrouter: m.settingsLiveVoiceCostOpenrouter,
};

/** The approval screen's three rows, Shared, Your choice and Cost, for a model. */
export function liveVoiceConsent(
  model: Pick<LiveVoiceModel, "source" | "name">,
): [string, string, string] {
  const words = { model: model.name, provider: liveVoiceSourceName(model.source) };
  return [
    model.source === "openrouter"
      ? m.settingsLiveVoiceSharedOpenrouter({ model: model.name })
      : m.settingsLiveVoiceShared(words),
    m.settingsLiveVoiceChoice(),
    COSTS[model.source](),
  ];
}

/** What a pick's test call came to, in one line; nothing once it passed. */
export function liveVoiceCheckLine(
  check: LiveVoiceCheck,
  model: Pick<LiveVoiceModel, "name">,
): string | undefined {
  const words = { model: model.name };
  if (check.outcome === "passed") return undefined;
  if (check.outcome === "refused") return m.settingsLiveVoiceCheckRefused(words);
  switch (check.reason) {
    case "timeout":
      return m.settingsLiveVoiceCheckTimeout(words);
    case "sign-in":
      return m.settingsLiveVoiceCheckSignIn(words);
    case "limited":
      return m.settingsLiveVoiceCheckLimited(words);
    case "no-account":
      return m.settingsLiveVoiceCheckNoAccount(words);
    default:
      return m.settingsLiveVoiceCheckNetwork(words);
  }
}

// ---- A call ---------------------------------------------------------------

/** A call's state as its window hears it. */
export const callStateSchema = z.enum(["connecting", "live", "ended"]);
export type CallState = z.infer<typeof callStateSchema>;

/** Why a call ended or could not start. */
export const callEndSchema = z.enum([
  "hung-up",
  "no-model",
  "unavailable",
  "busy",
  "failed",
  "provider-closed",
  "listener-gone",
]);
export type CallEnd = z.infer<typeof callEndSchema>;

export const callStartSchema = z.strictObject({
  /** The card in front when the call starts, as the composer names it. */
  cardId: z.string().min(1).max(128).optional(),
});

export const callStartedSchema = z.discriminatedUnion("started", [
  z.strictObject({ started: z.literal(true), callId: z.string().min(1).max(64) }),
  z.strictObject({ started: z.literal(false), reason: callEndSchema }),
]);
export type CallStarted = z.infer<typeof callStartedSchema>;

/** At most a second of 16 kHz 16-bit mono speech per piece, as base64. */
export const CALL_AUDIO_IN_RATE = 16_000;
export const CALL_AUDIO_OUT_RATE = 24_000;

export const callAudioSchema = z.string().max(Math.ceil((CALL_AUDIO_IN_RATE * 2 * 4) / 3) + 4);

/**
 * Where a phone plays the first mate's voice on a call (`call-output`): its
 * kind alone, never a device's name, kept in the call-start trace.
 */
export const CALL_OUTPUTS = ["loudspeaker", "earpiece", "wired", "bluetooth", "other"] as const;
export const callOutputSchema = z.enum(CALL_OUTPUTS);
export type CallOutput = z.infer<typeof callOutputSchema>;

/**
 * The hum a call plays under the voice from the moment its speakers open
 * until it ends. Many USB speakers, sound adapters and headsets switch their
 * amplifier off in quiet stretches and take a quarter to half a second to
 * switch it on again, so the first word of each reply was lost on them.
 * The hum keeps the device on. At 30 Hz and 60 dB below full scale it sits
 * under what small speakers reproduce and under hearing; on a USB device
 * that lost every word's start, it kept every word with no hum heard. A
 * hiss 80 dB down did not keep that device on.
 *
 * Keep it under about 50 dB below full scale: louder, the microphone's echo
 * canceller treats it as the voice talking during the call's first seconds
 * and drops the person's first words. At 40 dB down it broke up a sentence
 * spoken right after the call went live; at 60 dB down that sentence stayed
 * whole.
 */
export const WAKE_HUM_HZ = 30;
/** -60 dBFS peak as a linear gain. */
export const WAKE_HUM_GAIN = 0.001;

/**
 * The longest text a call turn's push carries in one field. Core cuts a
 * longer first mate's answer to it, since a push past it would fail its
 * schema and never reach the device.
 */
export const CALL_TURN_TEXT_MAX = 20_000;

/** One run of the captain's words in a call's turn: a provider item, or pieces that came without one. */
export const callTurnWordSchema = z.strictObject({
  id: z.string().max(200),
  text: z.string().max(CALL_TURN_TEXT_MAX),
  /** False while the provider may still change them. */
  settled: z.boolean(),
  /** A request or press took them. */
  sent: z.boolean(),
});
export type CallTurnWord = z.infer<typeof callTurnWordSchema>;

/**
 * One exchange of a call as core holds it (docs/live-voice.md, "Turns"): the
 * captain's words, the requests that took them as the first mate received
 * them, the voice's presses, its words and the first mate's answer, under
 * one key for the turn's whole life. Each change sends the whole turn again,
 * and a device replaces the turn of that key.
 */
export const callTurnSchema = z.strictObject({
  key: z.string().max(200),
  words: z.array(callTurnWordSchema).max(1_000),
  requests: z
    .array(
      z.strictObject({
        /** The voice's work call. */
        id: z.string().max(200),
        /** The message it opened, once one did. */
        ask: z.string().max(200).optional(),
        text: z.string().max(CALL_TURN_TEXT_MAX),
        /** It has no answer yet. */
        open: z.boolean(),
      }),
    )
    .max(200),
  presses: z.array(z.strictObject({ id: z.string().max(200), move: z.string().max(200) })).max(200),
  /** The app's own speech detector hears the captain now. */
  hearing: z.boolean(),
  /** A request of this turn has no answer yet. */
  working: z.boolean(),
  /** The voice's words in this turn, under the reply its audio names. */
  voice: z
    .strictObject({
      reply: z.string().max(200),
      text: z.string().max(CALL_TURN_TEXT_MAX),
      /** Played out, or cut where the captain talked over it. */
      ended: z.enum(["done", "cut"]).optional(),
    })
    .optional(),
  /** The first mate's answer. */
  answer: z.string().max(CALL_TURN_TEXT_MAX).optional(),
  /** Why it takes no more words; absent while it does. A closed turn still takes its answer. */
  closed: z.enum(["answered", "quiet", "typed", "ended"]).optional(),
});
export type CallTurn = z.infer<typeof callTurnSchema>;

/**
 * A move the voice made on the card stack, which the window runs as its
 * command and answers on `inf:call:moved` (docs/live-voice.md, "Moving
 * through the cards"). `card` is the title words Go to a card looks for.
 * Only a window whose connection lists `call-voice-moves` hears one.
 */
export const callMoveSchema = z.strictObject({
  kind: z.literal("move"),
  callId: z.string(),
  moveId: z.string().min(1).max(128),
  move: z.enum(VOICE_MOVES),
  value: voiceViewSchema.optional(),
  card: z.string().max(200).optional(),
});

/**
 * A browser hand-off the voice pressed after the captain's yes: the window
 * opens the task's browser view as the button's click would. Only a window
 * whose connection lists `call-voice-held-presses` hears one.
 */
export const callBrowserSchema = z.strictObject({
  kind: z.literal("browser"),
  callId: z.string(),
  browser: shellBrowserSchema,
});

/**
 * What a call says to the one window or phone that started it, unnumbered
 * and never kept (docs/live-voice.md, "Audio"): its state, a piece of the
 * voice's speech, the cut when the captain talks over it, and the words
 * heard and said, for a caption. A listener whose connection lists
 * `call-turns` also hears each turn as it changes and the reply each piece
 * of audio belongs to.
 */
export const callLiveSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("state"),
    callId: z.string(),
    state: callStateSchema,
    ended: callEndSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("audio"),
    callId: z.string(),
    pcm: z.string(),
    /** The reply it belongs to, as its turn's `voice.reply` names it (`call-turns`). */
    reply: z.string().max(200).optional(),
  }),
  z.strictObject({ kind: z.literal("cut"), callId: z.string() }),
  z.strictObject({
    kind: z.literal("words"),
    callId: z.string(),
    who: z.enum(["captain", "first-mate"]),
    text: z.string().max(4000),
  }),
  z.strictObject({
    kind: z.literal("working"),
    callId: z.string(),
    /** Requests the call started that have no result yet. */
    open: z.number().int().nonnegative(),
  }),
  callMoveSchema,
  /**
   * The button a call's voice got ready on the card in front, which waits for
   * the captain's yes to its read-back (docs/live-voice.md, "Buttons held for
   * the click"): the window lights it, and `cardId` null puts the light out.
   * Only a window whose connection lists `call-voice-held-presses` hears one.
   */
  z.strictObject({
    kind: z.literal("armed"),
    callId: z.string(),
    cardId: z.string().min(1).max(128).nullable(),
    actionId: z.string().min(1).max(128).optional(),
  }),
  callBrowserSchema,
  /** A turn of the call as it now stands (`call-turns`). */
  z.strictObject({ kind: z.literal("turn"), callId: z.string(), turn: callTurnSchema }),
]);
export type CallLive = z.infer<typeof callLiveSchema>;

/**
 * Where a card a voice move brought to the front stood before it: put aside,
 * or held back by this window's project focus. Absent for a card already on
 * the stack.
 */
export const VOICE_MOVE_PLACES = ["aside", "held-back"] as const;
export type VoiceMovePlace = (typeof VOICE_MOVE_PLACES)[number];

/**
 * What a window's run of a voice move came to: it ran, with the card in
 * front once it had and where that card came from, or the window refused it
 * in its own words.
 */
export const callMovedSchema = z.discriminatedUnion("ran", [
  z.strictObject({
    ran: z.literal(true),
    cardId: z.string().min(1).max(128).nullable(),
    from: z.enum(VOICE_MOVE_PLACES).optional(),
    view: voiceViewSchema.optional(),
    column: voiceViewSchema.optional(),
  }),
  z.strictObject({ ran: z.literal(false), refusal: z.string().min(1).max(300) }),
]);
export type CallMoved = z.infer<typeof callMovedSchema>;

/**
 * Joins a piece of the captain's heard words to those before it. Grok sends
 * them a whole utterance at a time, Gemini in pieces that carry their own
 * spaces, some ending part way through a word: only after a finished
 * sentence is a space ours to add.
 */
export function joinHeard(before: string, next: string): string {
  return /[.!?…]$/.test(before) && !/^\s/.test(next) ? `${before} ${next}` : before + next;
}
