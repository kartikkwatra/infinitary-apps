import { randomUUID } from "node:crypto";
import * as m from "@shared/i18n/messages.generated";
import type { WebSocket } from "ws";
import type { IntegrationKeys } from "../integrations/secrets";
import type { CustomApiResolver } from "../pi/customApiTransport";
import { OPENAI_API_URL, type OpenAiVoice, openOpenAiVoiceSocket } from "../pi/openAiVoiceSocket";
import { readBoundedBody } from "../quota/http";
import type { SecretBroker } from "../secrets/brokers";
import { canonical, sha256 } from "../secrets/custody";
import type { SettingsStore } from "../storage/settingsStore";
import {
  type KeyedOutcome,
  keepVoiceKey,
  removeVoiceKey,
  type VoiceKeySlot,
} from "./liveVoiceKeySlot";

/**
 * The OpenAI key a person gives Live voice (docs/live-voice/openai-key.md):
 * kept in Secrets as a hidden entry of the `live-voice` consumer and spent
 * only through this broker, on two requests to OpenAI's own address: whether
 * OpenAI takes the key, and the connection of each session a call opens. The
 * key never leaves the broker; a call holds only the open connection.
 */

export const OPENAI_VOICE_BROKER = "live-voice-openai";

const CHECK_MS = 15_000;
/** The largest answer read from OpenAI: a model list runs to tens of kilobytes. */
const MAX_REPLY_BYTES = 2 * 1024 * 1024;

type Ask =
  | { operation: "check" }
  /** `opened` takes the connection from inside the run: its first events come before the use has ended. */
  | { operation: "call"; voice: OpenAiVoice; opened(socket: Promise<WebSocket>): void };

export type OpenAiVoiceKeyDeps = {
  secrets: Pick<
    IntegrationKeys,
    "shown" | "keepHidden" | "forgetHidden" | "registerBroker" | "use"
  >;
  settings: Pick<SettingsStore, "getLiveVoiceOpenAiKey" | "setLiveVoiceOpenAiKey">;
  /** A stand-in voice's address, as `ws://…/v1`, which a packaged app never has. */
  standIn?: string | undefined;
  fetch?: typeof fetch;
  resolve?: CustomApiResolver;
  /** A kept secret given here, or its Replace, changed the key. */
  given?: () => void;
};

export type OpenAiVoiceKey = {
  has(): boolean;
  /** Whether this computer can keep a key at all. */
  available(): boolean;
  set(key: string): Promise<void>;
  /** Forgets the key and ends the calls open on it. */
  remove(): Promise<void>;
  /** Whether OpenAI takes the key. */
  check(): Promise<KeyedOutcome<true>>;
  socket(voice: OpenAiVoice): Promise<WebSocket>;
  slot: VoiceKeySlot;
};

export function openAiVoiceKey(deps: OpenAiVoiceKeyDeps): OpenAiVoiceKey {
  const pending = new Map<string, Ask>();
  const open = new Set<WebSocket>();
  deps.secrets.registerBroker(broker(deps, pending));
  const slot: VoiceKeySlot = {
    provider: "openai",
    label: () => m.settingsLiveVoiceOpenaiKeyLabel(),
    url: apiUrl(deps),
    kept: () => deps.settings.getLiveVoiceOpenAiKey(),
    save: (ref) => deps.settings.setLiveVoiceOpenAiKey(ref),
    takes: async (key) => (await check(deps, key)).ok,
    given: deps.given,
  };
  const use = async (ask: Ask): Promise<KeyedOutcome<true>> => {
    if (!deps.secrets.shown()) return { ok: false, why: "unavailable" };
    const ref = slot.kept();
    if (!ref) return { ok: false, why: "no-key" };
    const call = randomUUID();
    pending.set(call, ask);
    try {
      const used = await deps.secrets.use({
        id: call,
        reason: wordsOf(ask),
        broker: OPENAI_VOICE_BROKER,
        input: { operation: ask.operation, call },
      });
      if (used.state === "completed" && used.result) return used.result as KeyedOutcome<true>;
      // A build from before this key names no row for it, so its Secrets forgets the entry
      // and leaves the row; the row then asks for a key again rather than fail each call.
      if (used.why === "gone" && slot.kept() === ref) {
        slot.save(undefined);
        return { ok: false, why: "no-key" };
      }
      return { ok: false, why: "failed" };
    } finally {
      pending.delete(call);
    }
  };
  return {
    slot,
    has: () => deps.secrets.shown() && Boolean(slot.kept()),
    available: () => deps.secrets.shown(),
    set: (key) => keepVoiceKey(deps.secrets, slot, key),
    async remove() {
      await removeVoiceKey(deps.secrets, slot);
      for (const socket of open) socket.terminate();
    },
    check: () => use({ operation: "check" }),
    async socket(voice) {
      const ref = slot.kept();
      const socket = await new Promise<WebSocket>((opened, failed) => {
        use({ operation: "call", voice, opened }).then(
          // i18n-exempt: never shown; the call reads any other end as a voice it could not reach
          () => failed(new Error("the key could not be read")),
          failed,
        );
      });
      open.add(socket);
      socket.once("close", () => open.delete(socket));
      // Removed or replaced while the address was looked up: nothing may be sent on it.
      if (slot.kept() !== ref) socket.terminate();
      return socket;
    },
  };
}

const apiUrl = ({ standIn }: Pick<OpenAiVoiceKeyDeps, "standIn">) =>
  standIn?.replace(/^ws/, "http") ?? OPENAI_API_URL;

const wordsOf = (ask: Ask) =>
  ask.operation === "check"
    ? m.settingsLiveVoiceUseOpenaiCheck()
    : m.settingsLiveVoiceUseOpenaiCall();

/** How OpenAI's refusal of a key limited to some requests names what it lacks: its code or, with none, its words. */
const LIMITED_KEY = /missing[ _]scope/i;

/**
 * Asks for the model list, the one request that says whether OpenAI knows
 * the key and bills nothing. A key limited to calls may not read that list
 * and is refused with the same 401 as a wrong one, so its words tell them apart.
 */
async function check(deps: OpenAiVoiceKeyDeps, key: string): Promise<KeyedOutcome<true>> {
  let response: Response;
  let text: string;
  try {
    response = await (deps.fetch ?? fetch)(`${apiUrl(deps)}/models`, {
      // i18n-exempt: an HTTP header
      headers: { Authorization: `Bearer ${key}` },
      redirect: "error",
      signal: AbortSignal.timeout(CHECK_MS),
    });
    text = new TextDecoder().decode(await readBoundedBody(response, MAX_REPLY_BYTES, undefined));
  } catch {
    return { ok: false, why: "unreachable" };
  }
  if (response.ok) return { ok: true, value: true };
  if (response.status === 401 || response.status === 403) {
    if (LIMITED_KEY.test(text)) return { ok: true, value: true };
    return { ok: false, why: response.status === 401 ? "rejected" : "failed" };
  }
  return { ok: false, why: response.status === 429 ? "limited" : "failed" };
}

/** One keyed request to OpenAI, its key applied inside Secrets; the journal keeps only its digest. */
function broker(deps: OpenAiVoiceKeyDeps, pending: ReadonlyMap<string, Ask>): SecretBroker {
  return {
    id: OPENAI_VOICE_BROKER,
    signIn: true,
    async prepare(input) {
      const asked = input && typeof input === "object" && !Array.isArray(input) ? input : undefined;
      const call = asked?.call;
      const ask = typeof call === "string" ? pending.get(call) : undefined;
      if (!ask || asked?.operation !== ask.operation) return undefined;
      const ref = deps.settings.getLiveVoiceOpenAiKey();
      if (!ref) return undefined;
      return {
        facts: {
          broker: OPENAI_VOICE_BROKER,
          label: m.settingsLiveVoiceHeading(),
          destination: new URL(apiUrl(deps)).origin,
          operation: wordsOf(ask),
          inputDigest: sha256(canonical({ operation: ask.operation })),
          read: true,
          result: m.settingsLiveVoiceUseOpenaiResult(),
          secrets: { key: ref },
        },
        async run({ key }) {
          // i18n-exempt: never shown; a failed run ends the use, and Settings or the call says why.
          if (!key) throw new Error("Credential unavailable.");
          const value = key.toString("utf8");
          if (ask.operation === "check") return check(deps, value);
          const socket = openOpenAiVoiceSocket({
            voice: ask.voice,
            key: value,
            headers: [],
            resolve: deps.resolve,
            standIn: deps.standIn,
          });
          ask.opened(socket);
          return socket.then(
            () => ({ ok: true, value: true }),
            () => ({ ok: false, why: "unreachable" }),
          );
        },
      };
    },
  };
}
