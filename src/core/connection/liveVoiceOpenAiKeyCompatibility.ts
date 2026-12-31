import type { LiveVoiceCatalog, LiveVoiceView } from "@shared/liveVoice";
import { contractChange, listsChange } from "./contractChanges";
import { LIVE_VOICE_VIEWS } from "./liveVoiceSourcesCompatibility";

/** The OpenAI key kept for Live voice (`live-voice-openai-key.md`). */
export const LIVE_VOICE_OPENAI_KEY_CHANGE = contractChange("live-voice-openai-key");

/** A view without the change words `key-rejected` as Google's refusal, whichever row it is on. */
function knownRow(entry: LiveVoiceCatalog): LiveVoiceCatalog {
  return entry.source === "openai" && entry.state === "locked" && entry.reason === "key-rejected"
    ? { ...entry, reason: "no-account" }
    : entry;
}

/** An answer as a view without the change reads it, strictly: no `openAiKey`, and no refused OpenAI key. */
export function liveVoiceOpenAiKeyFor(
  channel: string,
  value: unknown,
  changes: readonly string[] | null | undefined,
): unknown {
  if (
    !LIVE_VOICE_VIEWS.has(channel) ||
    listsChange(changes, LIVE_VOICE_OPENAI_KEY_CHANGE) ||
    !value ||
    typeof value !== "object"
  )
    return value;
  const { openAiKey: _openAiKey, sources, ...view } = value as LiveVoiceView;
  return { ...view, ...(sources ? { sources: sources.map(knownRow) } : {}) };
}
