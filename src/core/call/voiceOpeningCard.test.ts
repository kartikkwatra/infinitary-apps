import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NovaEvent } from "../pi/bedrockVoice";
import { CALL_SETUP } from "../prompts/liveVoiceCall";
import { GeminiVoiceStandIn } from "./geminiVoiceStandIn";
import { openGptLiveVoice } from "./gptLiveVoice";
import { openNovaVoice } from "./novaVoice";
import {
  type Carry,
  GROK_REALTIME,
  OPENAI_REALTIME,
  openGeminiVoice,
  openRealtimeVoice,
  openSocket,
  type VoiceEvents,
  type VoiceSession,
  XAI_REALTIME,
} from "./voiceSession";
import { VoiceStandIn } from "./voiceStandIn";

/**
 * INF-16009: told as a call opened that the card in front "changed", GPT-Live
 * answered "Show me the next important card" with "Here it is" and the card
 * already in front, and started no work. The captain's ask on that fix: keep
 * the voices consistent unless something rules it out. Every voice hears the
 * card a call opens on in the same words, in its instructions or as a note,
 * and each later card as a change. Each adapter runs against a stand-in, so
 * this shows what the app sends, never what a real voice does with it.
 */

const OPENING =
  "The card the captain had in front as the call began; nothing has been shown on this call yet, and any other card needs looking up";
const OPENING_NOTE = `[${OPENING}. Do not reply to this note.]`;
const CHANGED_NOTE =
  "[The card in front of the captain changed; this replaces any earlier one. Do not reply to this note.]";
const CARD_NOW = "The card in front of the captain right now (it replaces any earlier one):";

/** The card notes a call's replay gave the voices, as `cardNoteOf` writes them. */
const DARK_MODE_CARD =
  'Title: "Pick a dark mode look for Settings". Two looks are ready. Warm dark uses brown-grey panels and amber accents; it reads softer at night. Cool dark uses blue-grey panels and the usual blue accent; it matches the rest of the app. Buttons: Warm dark "Warm dark"; Cool dark "Cool dark".';
const RELEASE_NOTES_CARD =
  'Title: "Release notes for 0.9 are ready". The notes list 14 changes, led by the faster board and the new keyboard map. No buttons.';

const quiet = () => {};
const events: VoiceEvents = {
  audio: quiet,
  cut: quiet,
  heard: quiet,
  said: quiet,
  work: quiet,
  usage: quiet,
  closed: quiet,
};

let session: VoiceSession | undefined;
afterEach(() => {
  session?.close();
  session = undefined;
});

describe("voices on OpenAI's and xAI's stand-in", () => {
  let standIn: VoiceStandIn;
  let url: string;
  beforeEach(async () => {
    standIn = new VoiceStandIn();
    url = await standIn.start();
  });
  afterEach(async () => {
    session?.close();
    session = undefined;
    await standIn.stop();
  });

  const instructionsSent = () =>
    standIn.received
      .filter((message) => message.type === "session.update")
      .map((message) => String((message.session as { instructions?: unknown }).instructions));

  it.each([
    ["Grok Voice at xAI", XAI_REALTIME],
    ["Grok Voice through OpenRouter", GROK_REALTIME],
    ["GPT-Realtime", OPENAI_REALTIME],
  ])(
    "%s has the card a call opens on in its instructions as one already in front, and a later card as the card now",
    async (_voice, dialect) => {
      session = await openRealtimeVoice({
        socket: openSocket(url, {}),
        dialect,
        setup: CALL_SETUP,
        events,
      });
      session.setCard(DARK_MODE_CARD);
      session.setCard(RELEASE_NOTES_CARD);
      await vi.waitFor(() => expect(instructionsSent()).toHaveLength(3));
      expect(instructionsSent().slice(1)).toEqual([
        `${CALL_SETUP.instructions}\n\n${OPENING}:\n${DARK_MODE_CARD}`,
        `${CALL_SETUP.instructions}\n\n${CARD_NOW}\n${RELEASE_NOTES_CARD}`,
      ]);
    },
  );

  describe("GPT-Live", () => {
    const notes = () =>
      standIn.received
        .filter((message) => message.type === "session.thinking.append")
        .map((message) => message.content);
    const open = async () =>
      openGptLiveVoice({
        socket: openSocket(`${standIn.openAi}/live/sessions`, {}),
        model: "gpt-live-1.1",
        setup: CALL_SETUP,
        events,
      });

    it("tells the card a call opens on as one already in front, and a later card as a change", async () => {
      session = await open();
      session.setCard(DARK_MODE_CARD);
      session.setCard(RELEASE_NOTES_CARD);
      await vi.waitFor(() => expect(notes()).toHaveLength(2), { timeout: 4_000 });
      expect(notes()).toEqual([
        `${OPENING_NOTE} ${DARK_MODE_CARD}`,
        `${CHANGED_NOTE} ${RELEASE_NOTES_CARD}`,
      ]);
    });

    it("tells a card that comes after a call opened on none as a change", async () => {
      session = await open();
      session.setCard(undefined);
      session.setCard(DARK_MODE_CARD);
      await vi.waitFor(() => expect(notes()).toHaveLength(1), { timeout: 4_000 });
      expect(notes()).toEqual([`${CHANGED_NOTE} ${DARK_MODE_CARD}`]);
    });
  });
});

describe("Gemini Live", () => {
  let standIn: GeminiVoiceStandIn;
  let url: string;
  beforeEach(async () => {
    standIn = new GeminiVoiceStandIn();
    url = await standIn.start();
  });
  afterEach(async () => {
    session?.close();
    session = undefined;
    await standIn.stop();
  });

  const open = (carry?: Carry) =>
    openGeminiVoice({
      url,
      model: "gemini-live-1",
      token: "one-session-token",
      setup: CALL_SETUP,
      events,
      ...(carry ? { carry } : {}),
    });

  it("tells the card a call opens on as one already in front, and a later card as a change", async () => {
    session = await open();
    session.setCard(DARK_MODE_CARD);
    session.setCard(RELEASE_NOTES_CARD);
    await vi.waitFor(() => expect(standIn.sessions[0]?.notes).toHaveLength(2));
    expect(standIn.sessions[0]?.notes).toEqual([
      `${OPENING_NOTE} ${DARK_MODE_CARD}`,
      `${CHANGED_NOTE} ${RELEASE_NOTES_CARD}`,
    ]);
  });

  // A session opened partway through the call has the card it opened on in its instructions.
  it("tells a session opened partway through the call its next card as a change", async () => {
    session = await open({ said: [], card: DARK_MODE_CARD });
    session.setCard(RELEASE_NOTES_CARD);
    await vi.waitFor(() => expect(standIn.sessions[0]?.notes).toHaveLength(1));
    expect(standIn.sessions[0]?.notes).toEqual([`${CHANGED_NOTE} ${RELEASE_NOTES_CARD}`]);
  });
});

describe("Nova Sonic", () => {
  it("tells the card a call opens on as one already in front, and a later card as a change", async () => {
    const sent: NovaEvent[] = [];
    session = await openNovaVoice({
      setup: CALL_SETUP,
      events,
      // Amazon's side stays open, saying nothing, until the app ends the stream.
      connect: async (stream) => {
        let ended = false;
        let wake = () => {};
        void (async () => {
          for await (const event of stream) sent.push(event);
          ended = true;
          wake();
        })();
        return (async function* () {
          // The stream says nothing: it only ends once the sent events have.
          yield* [];
          while (!ended)
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
        })();
      },
    });
    // The stream's first words are the call's instructions; the notes follow.
    const notes = () =>
      sent
        .flatMap((event) =>
          "textInput" in event ? [String((event.textInput as { content?: unknown }).content)] : [],
        )
        .slice(1);
    session.setCard(DARK_MODE_CARD);
    session.setCard(RELEASE_NOTES_CARD);
    await vi.waitFor(() => expect(notes()).toHaveLength(2));
    expect(notes()).toEqual([
      `${OPENING_NOTE} ${DARK_MODE_CARD}`,
      `${CHANGED_NOTE} ${RELEASE_NOTES_CARD}`,
    ]);
  });
});
