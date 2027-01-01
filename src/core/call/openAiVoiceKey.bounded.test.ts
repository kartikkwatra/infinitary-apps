import { LIVE_VOICE_APPROVAL_VERSION } from "@shared/liveVoice";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openOpenAiVoiceSocket } from "../pi/openAiVoiceSocket";
import { CALL_SETUP } from "../prompts/liveVoiceCall";
import type { SecretBroker } from "../secrets/brokers";
import { type AppDatabase, openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { LiveVoiceModels, NoVoice } from "./liveVoiceModels";
import { openAiVoiceKey } from "./openAiVoiceKey";
import type { VoiceEvents } from "./voiceSession";
import { OPENAI_UNKNOWN_KEY, VoiceStandIn } from "./voiceStandIn";

/**
 * Formal verification, bounded check. The rule, from the ask that a key alone
 * makes OpenAI's voices pickable and that "OpenAI connections already saved
 * keep unlocking the voices" (docs/live-voice/openai-key.md, "Beside a
 * connection"): OpenAI's voices can be picked exactly while a key OpenAI
 * takes is kept for Live voice or a connection with a key is on; a call opens
 * with the kept key, or with the connection's when there is none or OpenAI
 * refuses it, even when that call is the first to find out; and no other key
 * ever opens one.
 *
 * Every order of up to four events below runs on the real list, key owner and
 * session opening. Secrets is an in-memory stand-in that runs the real
 * broker, and OpenAI a local server. What each order should come to is worked
 * out by `expectedOf`, written from the rule, never from the code under test.
 */

const EVENTS = [
  "keepTaken", // the person keeps a new key OpenAI takes
  "keepRefused", // the person keeps a key OpenAI refuses
  "remove", // the person removes the key
  "connection", // a saved connection goes on, or off again
  "revoke", // OpenAI stops taking the kept key, and nobody asks it
  "forget", // Secrets loses the entry, and nobody asks for it
  "restart", // the home starts again, with what it saved
  "ask", // Settings asks how OpenAI's voices stand
  "call", // a call opens and ends
] as const;
type Event = (typeof EVENTS)[number];

const BOUND = 4;
const CONNECTION_KEY = "sk-made-up-connection";

function* orders(length: number): Generator<Event[]> {
  if (length === 0) yield [];
  else for (const order of orders(length - 1)) for (const event of EVENTS) yield [...order, event];
}

type Expected = { state: "none" | "kept" | "rejected"; opensWith: string | undefined };
function expectedOf(order: readonly Event[]): Expected {
  let key: { value: string; taken: boolean } | undefined;
  let connected = false;
  for (const [step, event] of order.entries()) {
    if (event === "keepTaken") key = { value: `sk-made-up-taken-${step}`, taken: true };
    else if (event === "keepRefused") key = { value: `sk-made-up-refused-${step}`, taken: false };
    else if (event === "remove" || event === "forget") key = undefined;
    else if (event === "connection") connected = !connected;
    else if (event === "revoke" && key) key = { ...key, taken: false };
  }
  return {
    state: !key ? "none" : key.taken ? "kept" : "rejected",
    opensWith: key?.taken ? key.value : connected ? CONNECTION_KEY : undefined,
  };
}

let openAi: VoiceStandIn;
let db: AppDatabase;
beforeAll(async () => {
  openAi = new VoiceStandIn();
  await openAi.start();
  db = openInMemoryDatabase();
});
afterAll(async () => {
  await openAi.stop();
  db.close();
});

const SILENT: VoiceEvents = {
  audio: () => {},
  cut: () => {},
  heard: () => {},
  said: () => {},
  work: () => {},
  usage: () => {},
  closed: () => {},
};

/** The home after `order`. */
async function after(order: readonly Event[]) {
  const settings = new SettingsStore(db);
  settings.setLiveVoiceOpenAiKey(undefined);
  settings.setLiveVoice({
    ...settings.getLiveVoice(),
    pick: { source: "openai", model: "gpt-realtime-2.1" },
    approvals: { openai: LIVE_VOICE_APPROVAL_VERSION },
  });
  const entries = new Map<string, Buffer>();
  const taken = new Set([CONNECTION_KEY]);
  openAi.takesKey = taken;
  let connected = false;
  const started = () => homeOver(settings, entries, taken, () => connected);
  let voices = started();
  for (const [step, event] of order.entries()) {
    if (event === "keepTaken") {
      taken.add(`sk-made-up-taken-${step}`);
      await voices.setOpenAiKey(`sk-made-up-taken-${step}`);
    } else if (event === "keepRefused") await voices.setOpenAiKey(`sk-made-up-refused-${step}`);
    else if (event === "remove") await voices.removeOpenAiKey();
    else if (event === "connection") connected = !connected;
    else if (event === "revoke") {
      taken.clear();
      taken.add(CONNECTION_KEY);
    } else if (event === "forget") entries.clear();
    else if (event === "restart") voices = started();
    else if (event === "ask") await voices.refresh();
    else await opensWith(voices);
  }
  return voices;
}

/** One start of the home over what it saved: its settings and its Secrets entries. */
function homeOver(
  settings: SettingsStore,
  entries: Map<string, Buffer>,
  taken: ReadonlySet<string>,
  connected: () => boolean,
): LiveVoiceModels {
  let broker: SecretBroker | undefined;
  const key = openAiVoiceKey({
    settings,
    standIn: openAi.openAi,
    fetch: async (_address, request) => {
      const sent = new Headers(request?.headers).get("authorization")?.replace("Bearer ", "");
      return taken.has(sent ?? "")
        ? Response.json({ object: "list", data: [] })
        : Response.json(OPENAI_UNKNOWN_KEY.body, { status: OPENAI_UNKNOWN_KEY.status });
    },
    secrets: {
      shown: () => true,
      keepHidden: async ({ value }) => {
        const ref = `openai-key-${entries.size}-${value.toString("utf8")}`;
        entries.set(ref, value);
        return ref;
      },
      forgetHidden: async (ref) => entries.delete(ref),
      registerBroker: (registered) => {
        broker = registered;
      },
      use: async ({ input }) => {
        const prepared = await broker?.prepare(input);
        const value = entries.get(prepared?.facts.secrets.key ?? "");
        if (!prepared || !value) return { state: "unavailable", why: "gone" };
        return { state: "completed", result: await prepared.run({ key: value }) };
      },
    },
  });
  return new LiveVoiceModels({
    settings,
    keys: {
      has: () => false,
      available: () => true,
      set: async () => {},
      remove: async () => {},
      models: async () => ({ ok: false, why: "no-key" }),
      token: async () => ({ ok: false, why: "no-key" }),
    },
    grokAccounts: () => [],
    bindGrok: () => Promise.reject(new Error("no Grok account here")),
    bedrock: {
      accounts: () => [],
      place: async () => undefined,
      connect: () => () => Promise.reject(new Error("no Bedrock account here")),
    },
    openAi: {
      key,
      accounts: () => (connected() ? ["openai"] : []),
      socket: (_account, voice) =>
        openOpenAiVoiceSocket({
          voice,
          key: CONNECTION_KEY,
          headers: [],
          standIn: openAi.openAi,
        }),
    },
    openRouter: { accounts: () => [], key: async () => undefined },
    geminiUrl: "http://127.0.0.1:9",
    recordUsage: () => {},
  });
}

/** The key the next call opens with, or none when no call opens. */
async function opensWith(voices: LiveVoiceModels): Promise<string | undefined> {
  const before = openAi.headers.length;
  try {
    const { session } = await voices.open(CALL_SETUP, SILENT);
    session.close();
  } catch (error) {
    if (!(error instanceof NoVoice)) throw error;
  }
  const opened = openAi.headers.slice(before);
  expect(opened.length).toBeLessThanOrEqual(1);
  return opened[0] && String(opened[0].authorization).replace("Bearer ", "");
}

it(`opens OpenAI's voices with the right key after every order of up to ${BOUND} events`, async () => {
  let run = 0;
  for (let length = 0; length <= BOUND; length += 1)
    for (const order of orders(length)) {
      const voices = await after(order);
      const expected = expectedOf(order);
      const opened = await opensWith(voices);
      const met = voices.view();
      await voices.refresh();
      expect(
        {
          opensWith: opened,
          // What the call itself found out, before Settings asks.
          kept: met.openAiKey === "kept",
          pickable: met.models.map((model) => model.name),
          state: voices.view().openAiKey,
        },
        order.join(", "),
      ).toEqual({
        opensWith: expected.opensWith,
        kept: expected.state === "kept",
        pickable: expected.opensWith ? ["GPT-Live 1.2", "GPT-Realtime-2.1"] : [],
        state: expected.state,
      });
      run += 1;
    }
  // 1 + 9 + 81 + 729 + 6,561 orders.
  expect(run).toBe(7_381);
}, 120_000);
