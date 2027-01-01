import { join } from "node:path";
import {
  GPT_LIVE_MODEL,
  LIVE_VOICE_APPROVAL_VERSION,
  type LiveVoicePick,
  type LiveVoiceView,
} from "@shared/liveVoice";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  OPENAI_CONNECTION_KEY,
  seedOpenAiConnection,
} from "../../../tests/helpers/openAiConnection";
import { CustomApiAccountOwner } from "../pi/customApiAccounts";
import { OPENAI_API_URL } from "../pi/openAiVoiceSocket";
import { CALL_SETUP } from "../prompts/liveVoiceCall";
import { home, stopPlaces } from "../secrets/givePlacesTestKit";
import { openHomeCalls } from "./homeCalls";
import { openAiVoiceKey } from "./openAiVoiceKey";
import type { VoiceEvents } from "./voiceSession";
import { OPENAI_FAULT, OPENAI_NO_CREDIT, OPENAI_UNKNOWN_KEY, VoiceStandIn } from "./voiceStandIn";

/**
 * A person could not set up GPT-Live: its button opened the custom API form,
 * which asks for a chat model. The fix they were promised: a key alone makes
 * OpenAI's voices pickable, a saved connection keeps unlocking them, and the
 * key stays in Secrets and goes to OpenAI's own address only
 * (docs/live-voice/openai-key.md).
 *
 * The home's real list, test call and Secrets run here; OpenAI is a local
 * stand-in, so this never shows what a real voice says.
 */

const KEY = "sk-made-up-voice-key";
const REALTIME = "gpt-realtime-2.1";
const BOTH = ["GPT-Live 1.2", "GPT-Realtime-2.1"];

let openAi: VoiceStandIn;
let h: ReturnType<typeof home>;
let connections: CustomApiAccountOwner;
/** The saved connections with a key at OpenAI's own address. */
let connected: string[];
let voices: ReturnType<typeof openHomeCalls>["liveVoice"];

beforeEach(async () => {
  openAi = new VoiceStandIn();
  await openAi.start();
  h = home();
  connections = new CustomApiAccountOwner(undefined, undefined, openAi.openAi);
  connected = [];
  voices = openHomeCalls({
    build: {
      packaged: false,
      resourcesDir: h.root,
      appDir: h.root,
      userDataDir: h.root,
      version: "0.0.0-test",
    },
    settings: h.settings,
    keys: h.f.settings,
    vault: {
      list: () => [],
      connectedSync: () => false,
      openAiVoiceAccounts: () => connected,
      openAiVoiceSocket: (account, voice) => connections.openAiVoiceSocket(account, voice),
      openAiVoiceMiss: () => undefined,
      spendingLimits: { refused: async () => undefined },
    },
    bindAccount: () => Promise.reject(new Error("no other account in this test")),
    firstMate: () => {
      throw new Error("no first mate in this test");
    },
    card: () => undefined,
    onEvent: () => () => {},
    recordUsage: () => {},
    deviceName: () => undefined,
    tellViews: () => {},
    standIns: { liveVoiceOpenAiUrl: openAi.openAi },
  }).liveVoice;
});
afterEach(async () => {
  connections.close("openai");
  await openAi.stop();
  await stopPlaces();
});

const connect = () => {
  connections.attach(seedOpenAiConnection(join(h.root, "accounts"), "openai"), true);
  connected = ["openai"];
};
const row = (view: LiveVoiceView) => view.sources?.find((source) => source.source === "openai");
const names = (view: LiveVoiceView) => view.models.map((model) => model.name);
const choose = (model: string) =>
  voices.set({
    pick: { source: "openai", model } as LiveVoicePick,
    approve: LIVE_VOICE_APPROVAL_VERSION,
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
const signIns = () => openAi.headers.map((headers) => headers.authorization);

it.each([
  [GPT_LIVE_MODEL, "/v1/live/sessions"],
  [REALTIME, `/v1/realtime?model=${REALTIME}`],
])("makes %s pickable with the key alone", async (model, address) => {
  openAi.takesKey = KEY;
  expect(row(voices.view())).toMatchObject({ state: "locked", reason: "no-account" });

  const view = await voices.setOpenAiKey(` ${KEY}\n`);
  expect(view.openAiKey).toBe("kept");
  expect(names(view)).toEqual(BOTH);
  expect(openAi.keyChecks).toEqual([{ path: "/v1/models", signIn: `Bearer ${KEY}` }]);

  const picked = await choose(model);
  expect(picked).toMatchObject({ check: { outcome: "passed" }, state: "ready" });
  expect(h.settings.getLiveVoice().pick).toEqual({ source: "openai", model });
  expect(openAi.urls).toEqual([address]);
  expect(signIns()).toEqual([`Bearer ${KEY}`]);
});

it("keeps the key in Secrets alone, as one entry however often it is replaced", async () => {
  await voices.setOpenAiKey("sk-made-up-first-key");
  const view = await voices.setOpenAiKey(KEY);
  const entries = await h.copies();
  expect(entries.map((entry) => entry.ref)).toEqual([h.settings.getLiveVoiceOpenAiKey()]);
  expect(openAi.keyChecks.at(-1)?.signIn).toBe(`Bearer ${KEY}`);
  expect(h.saved() + JSON.stringify([view, entries])).not.toContain("sk-made-up");
});

it("locks the voices and says so when OpenAI refuses the key", async () => {
  openAi.takesKey = "sk-made-up-other-key";
  const view = await voices.setOpenAiKey(KEY);
  expect(view.openAiKey).toBe("rejected");
  expect(view.models).toEqual([]);
  expect(row(view)).toMatchObject({ state: "locked", reason: "key-rejected" });
  expect(openAi.urls).toEqual([]);
});

it("opens a saved connection's voices with no key, beside a refused one and after its removal", async () => {
  connect();
  openAi.takesKey = OPENAI_CONNECTION_KEY;
  expect(names(voices.view())).toEqual(BOTH);
  expect((await choose(REALTIME)).check).toEqual({ outcome: "passed" });

  const refused = await voices.setOpenAiKey(KEY);
  expect([refused.openAiKey, names(refused)]).toEqual(["rejected", BOTH]);
  expect(refused.pick).toEqual({ source: "openai", model: REALTIME });
  expect((await choose(GPT_LIVE_MODEL)).check).toEqual({ outcome: "passed" });

  expect(names(await voices.removeOpenAiKey())).toEqual(BOTH);
  expect(new Set(signIns())).toEqual(new Set([`Bearer ${OPENAI_CONNECTION_KEY}`]));
});

// The review of this change: "openOpenAi() never marks a refused key", so a call on a key OpenAI stopped taking failed
// each time beside a working connection, until Settings next asked.
it.each([GPT_LIVE_MODEL, REALTIME])(
  "opens a call to %s on the saved connection when OpenAI no longer takes the key, and says so",
  async (model) => {
    connect();
    openAi.takesKey = KEY;
    await voices.setOpenAiKey(KEY);
    expect((await choose(model)).check).toEqual({ outcome: "passed" });

    openAi.takesKey = OPENAI_CONNECTION_KEY;
    const { session, accountId } = await voices.open(CALL_SETUP, SILENT);
    session.close();
    expect(accountId).toBe("openai");
    expect(signIns().at(-1)).toBe(`Bearer ${OPENAI_CONNECTION_KEY}`);
    expect(voices.view()).toMatchObject({ openAiKey: "rejected", state: "ready" });
  },
);

// OpenAI refuses a key with a 401 on GPT-Live's address and with an error event on GPT-Realtime's.
it.each([GPT_LIVE_MODEL, REALTIME])(
  "reads a refused key as the key's fault, never as %s being unable to call",
  async (model) => {
    openAi.takesKey = KEY;
    await voices.setOpenAiKey(KEY);
    openAi.takesKey = "sk-made-up-other-key";
    const view = await choose(model);
    expect(view.check).toEqual({ outcome: "unreachable", reason: "sign-in" });
    expect(row(view)).toMatchObject({ state: "locked", reason: "key-rejected" });
    expect(h.settings.getLiveVoiceRefusals()).toEqual([]);
  },
);

// The review of this change: a new key with no credit reads ready, and its first pick marked GPT-Realtime as unable to
// call, as a passing fault at OpenAI did. docs/live-voice.md: only an answer about the model marks it. The bare types
// and codes are from OpenAI's error guide; a developer read `rate_limit_exceeded` beside that type from GPT-Realtime.
it.each([
  [GPT_LIVE_MODEL, "limited", OPENAI_NO_CREDIT],
  [REALTIME, "limited", OPENAI_NO_CREDIT],
  [REALTIME, "limited", { type: "insufficient_quota", code: "credit_balance_exhausted" }],
  [REALTIME, "limited", { type: "invalid_request_error", code: "rate_limit_exceeded" }],
  [GPT_LIVE_MODEL, "network", OPENAI_FAULT],
  [REALTIME, "network", OPENAI_FAULT],
  [REALTIME, "network", { type: "service_unavailable_error", code: "server_is_overloaded" }],
])("marks nothing about %s and reads %s when its setup meets %o", async (model, reason, error) => {
  openAi.takesKey = KEY;
  await voices.setOpenAiKey(KEY);
  openAi.setupError = error;
  const view = await choose(model);
  expect(view.check).toEqual({ outcome: "unreachable", reason });
  expect(view.openAiKey).toBe("kept");
  expect(names(view)).toEqual(BOTH);
  expect(h.settings.getLiveVoiceRefusals()).toEqual([]);
});

it("ends the call open on the key and locks the voices once it is removed", async () => {
  await voices.setOpenAiKey(KEY);
  await choose(REALTIME);
  const closed = vi.fn();
  await voices.open(CALL_SETUP, { ...SILENT, closed });
  const view = await voices.removeOpenAiKey();
  await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  expect(view.openAiKey).toBe("none");
  expect(row(view)).toMatchObject({ state: "locked", reason: "no-account" });
  expect(await h.copies()).toEqual([]);
});

it("asks for a key again when Secrets no longer holds the one it names", async () => {
  await voices.setOpenAiKey(KEY);
  await h.f.settings.forgetHidden(h.settings.getLiveVoiceOpenAiKey() ?? "");
  await voices.refresh();
  expect(voices.view().openAiKey).toBe("none");
  expect(h.settings.getLiveVoiceOpenAiKey()).toBeUndefined();
});

const answers = (status: number, body: unknown) => () =>
  Promise.resolve(Response.json(body, { status }));
/** The same 401 a wrong key gets, as OpenAI words it for a key limited to some requests (its community forum, "Restricted API key misses model.request scope"). */
const LIMITED = {
  error: {
    message:
      "You have insufficient permissions for this operation. Missing scopes: model.request. Check that you have the correct role in your organization (Reader, Writer, Owner) and project (Member, Owner), and if you're using a restricted API key, that it has the necessary scopes.",
    type: "invalid_request_error",
    param: null,
    code: "missing_scope",
  },
};

/** One key and its check, with OpenAI's answer given by hand. */
function checked(fetched: typeof fetch) {
  const { f, settings } = home();
  return openAiVoiceKey({
    secrets: f.settings,
    settings,
    fetch: fetched,
    resolve: async () => ["192.168.1.20"],
  });
}

it.each([
  ["its model list", answers(200, { object: "list", data: [] }), { ok: true, value: true }],
  ["that the key may not read models", answers(401, LIMITED), { ok: true, value: true }],
  [
    "that it does not know the key",
    answers(OPENAI_UNKNOWN_KEY.status, OPENAI_UNKNOWN_KEY.body),
    { ok: false, why: "rejected" },
  ],
  ["that it is overloaded", answers(503, {}), { ok: false, why: "failed" }],
  [
    "nothing",
    () => Promise.reject(new TypeError("fetch failed")),
    { ok: false, why: "unreachable" },
  ],
])(
  "reads the key as refused only when OpenAI says so: it answers %s",
  async (_what, answer, expected) => {
    const key = checked(answer);
    await key.set(KEY);
    expect(await key.check()).toEqual(expected);
  },
);

it("sends the key to OpenAI's own address alone, following no redirect and no other network", async () => {
  const asked = vi.fn<typeof fetch>(answers(200, {}));
  const key = checked(asked);
  await key.set(KEY);
  await key.check();
  expect(OPENAI_API_URL).toBe("https://api.openai.com/v1");
  expect(asked.mock.calls).toEqual([
    [
      "https://api.openai.com/v1/models",
      expect.objectContaining({
        headers: { Authorization: `Bearer ${KEY}` },
        redirect: "error",
      }),
    ],
  ]);
  await expect(key.socket({ protocol: "realtime", model: REALTIME })).rejects.toThrow();
});
