import {
  LIVE_VOICE_LOCKS,
  type LiveVoiceCatalog,
  type LiveVoiceLock,
  type LiveVoiceView,
} from "@shared/liveVoice";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

/**
 * Formal verification, bounded check. The rule, from the contract change
 * (`src/shared/contract-changes/live-voice-openai-key.md`): a view from before
 * it can read every Live voice answer. It is never given the OpenAI key's
 * state or a refused OpenAI key, which it cannot read, and everything else
 * reaches it as sent; a view that knows the change gets the whole answer.
 *
 * Every state of the key with every state of OpenAI's row goes over a real
 * connection, so what the older app then draws is not shown here.
 */

const NAMES = [
  { model: "gpt-live-1.2", name: "GPT-Live 1.2", moves: "talks" },
  { model: "gpt-realtime-2.1", name: "GPT-Realtime-2.1", moves: "full" },
] as const;
const openAi = (now: Row): LiveVoiceCatalog => ({
  source: "openai",
  voices: [...NAMES],
  ...now,
});
/** Google's own refused key, which an older view does read. */
const GEMINI: LiveVoiceCatalog = {
  source: "gemini",
  state: "locked",
  reason: "key-rejected",
  voices: [],
};
const view = (row: LiveVoiceCatalog): LiveVoiceView => ({
  pick: null,
  state: "none",
  models: [],
  geminiKey: "rejected",
  approvals: {},
  approvalVersion: 1,
  sources: [GEMINI, row],
});

type Row = { state: "ready" } | { state: "locked"; reason: LiveVoiceLock };
const ROWS: Row[] = [
  { state: "ready" },
  ...LIVE_VOICE_LOCKS.map((reason) => ({ state: "locked", reason }) as const),
];
const KEYS = [undefined, "none", "kept", "rejected", "unavailable"] as const;

it("gives an older view every answer as it can read it, and a current view the whole one", async () => {
  let answer = view(openAi({ state: "ready" }));
  const at = await home({ dispatch: (async () => answer) as CoreDispatch });
  const grant = await at.join();
  const before = ["live-voice-sources", "live-voice-catalog", "live-voice-gemini-list"];
  const older = await connectClient(grant, { changes: before });
  const current = await connectClient(grant, { changes: [...before, "live-voice-openai-key"] });
  const reads = async (channel: "inf:settings:live-voice" | "inf:live-voice:key:remove") => {
    for (const row of ROWS)
      for (const openAiKey of KEYS) {
        answer = { ...view(openAi(row)), ...(openAiKey ? { openAiKey } : {}) };
        const refused = row.state === "locked" && row.reason === "key-rejected";
        expect(await older.invoke(channel, [])).toEqual(
          view(openAi(refused ? { state: "locked", reason: "no-account" } : row)),
        );
        expect(await current.invoke(channel, [])).toEqual(answer);
      }
  };
  try {
    await reads("inf:settings:live-voice");
    await reads("inf:live-voice:key:remove");
    // The two other answers an older view asks for, and the two only a current one does.
    answer = {
      ...view(openAi({ state: "locked", reason: "key-rejected" })),
      openAiKey: "rejected",
    };
    const known = view(openAi({ state: "locked", reason: "no-account" }));
    expect(await older.invoke("inf:settings:live-voice:set", [{ pick: null }])).toEqual(known);
    expect(await older.invoke("inf:live-voice:key:set", ["made-up-key"])).toEqual(known);
    expect(await current.invoke("inf:live-voice:openai-key:set", ["made-up-key"])).toEqual(answer);
    expect(await current.invoke("inf:live-voice:openai-key:remove", [])).toEqual(answer);
  } finally {
    await older.close();
    await current.close();
  }
});
