import type { CallEnd, CallLive, CallNow, CallStarted } from "@shared/liveVoice";
import { describe, expect, it } from "vitest";
import { type CallListener, Calls } from "./calls";
import type { OpenedVoice } from "./liveVoiceModels";
import type { VoiceEvents, VoiceSession } from "./voiceSession";

/**
 * Formal verification, bounded check. The rules, from the outside report that a
 * call left on at an unattended computer could be neither seen nor stopped from
 * another device:
 *
 * 1. After every event, what every window and phone was last told about calls is
 *    true: the one call that is on and the name of the device it is on, or that
 *    none is, with the last call that ended and why.
 * 2. Once an end is accepted, whichever device asked it, the device holding the
 *    call hears that end exactly once, the voice's session is closed and no more
 *    of that microphone's speech reaches it.
 *
 * Every order of up to `BOUND` of the events below runs on the real `Calls`, with
 * two devices that each hold one microphone and a provider that answers when the
 * order says so. What should be true is kept by the small model in `run`, written
 * from the rules and never read from the code under test.
 */

const DEVICES = { studio: "Studio", phone: "Mia's iPhone" } as const;
type Device = keyof typeof DEVICES;

type Step =
  | { kind: "press call"; on: Device }
  | { kind: "the voice answers" }
  | { kind: "the voice refuses" }
  | { kind: "the provider closes" }
  /** End as any device sends it: the id of the call it was last told is on, which may be over. */
  | { kind: "press end" }
  | { kind: "a late end of the call before" }
  | { kind: "goes away"; on: Device }
  | { kind: "speech"; on: Device };

const STEPS: readonly Step[] = [
  { kind: "press call", on: "studio" },
  { kind: "press call", on: "phone" },
  { kind: "the voice answers" },
  { kind: "the voice refuses" },
  { kind: "the provider closes" },
  { kind: "press end" },
  { kind: "a late end of the call before" },
  { kind: "goes away", on: "studio" },
  { kind: "goes away", on: "phone" },
  { kind: "speech", on: "studio" },
  { kind: "speech", on: "phone" },
];
const BOUND = 6;

type Voice = {
  events: VoiceEvents;
  settle: { resolve(voice: OpenedVoice): void; reject(error: Error): void } | null;
  answered: boolean;
  closed: boolean;
  spoken: number;
};

/** The call as the rules say it stands. */
type Model = { id: string; on: Device; voice: Voice; opened: boolean };

/** Lets every answer already on its way land: nothing here waits on a timer or the network. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await null;
}

function openVoice(voice: Voice): OpenedVoice {
  const session: VoiceSession = {
    sendAudio: () => {
      voice.spoken += 1;
    },
    setCard: () => {},
    sendResult: () => {},
    tellEarlier: () => {},
    close: () => {
      voice.closed = true;
    },
  };
  return { session, model: { provider: "xai", id: "grok-voice-latest" } };
}

/** Runs the steps, checking both rules after each; answers what can happen next. */
async function run(steps: readonly Step[]): Promise<Step[]> {
  const voices: Voice[] = [];
  const told: CallNow[] = [];
  const calls = new Calls({
    voices: {
      open: (_setup, events) =>
        new Promise((resolve, reject) => {
          voices.push({
            events,
            settle: { resolve, reject },
            answered: false,
            closed: false,
            spoken: 0,
          });
        }),
    },
    firstMate: { converse: async () => {}, spokenOnCall: () => {} },
    card: () => undefined,
    onEvent: () => () => {},
    recordUsage: () => {},
    deviceName: (device) => DEVICES[(device ?? "studio") as Device],
    tellViews: (now) => told.push(now),
  });
  const heard: Record<Device, CallLive[]> = { studio: [], phone: [] };
  const gone: Record<Device, (() => void)[]> = { studio: [], phone: [] };
  const listenerOf = (device: Device): CallListener => ({
    hear: (live) => heard[device].push(live),
    onGone: (listener) => gone[device].push(listener),
    // The first mate's own window names no device.
    device: device === "studio" ? undefined : device,
  });

  let on: Model | null = null;
  let last: { callId: string; reason: CallEnd } | undefined;
  /** Every call that ended, with the device that must have heard it once. */
  const over: (Model & { spokenAtEnd: number })[] = [];
  const refused: Promise<CallStarted>[] = [];
  const ends = (reason: CallEnd) => {
    if (!on) return;
    last = { callId: on.id, reason };
    over.push({ ...on, spokenAtEnd: on.voice.spoken });
    on = null;
  };

  for (const [at, step] of steps.entries()) {
    const context = steps
      .slice(0, at + 1)
      .map((one) => ("on" in one ? `${one.on} ${one.kind}` : one.kind))
      .join(", ");
    if (step.kind === "press call") {
      const answer = calls.start({}, listenerOf(step.on));
      if (on) refused.push(answer);
      else {
        const voice = voices.at(-1) as Voice;
        const named = heard[step.on].at(-1);
        on = { id: named?.kind === "state" ? named.callId : "", on: step.on, voice, opened: false };
      }
    } else if (step.kind === "the voice answers") {
      const voice = voices.findLast((one) => one.settle) as Voice;
      voice.settle?.resolve(openVoice(voice));
      voice.settle = null;
      voice.answered = true;
      if (on?.voice === voice) on.opened = true;
    } else if (step.kind === "the voice refuses") {
      const voice = voices.findLast((one) => one.settle) as Voice;
      voice.settle?.reject(new Error("refused"));
      voice.settle = null;
      if (on?.voice === voice) ends("failed");
    } else if (step.kind === "the provider closes") {
      on?.voice.events.closed("failed");
      ends("failed");
    } else if (step.kind === "press end") {
      calls.end(told.at(-1)?.call?.callId ?? "");
      ends("hung-up");
    } else if (step.kind === "a late end of the call before") {
      calls.end(over.at(-1)?.id ?? "");
    } else if (step.kind === "goes away") {
      for (const listener of gone[step.on].splice(0)) listener();
      if (on?.on === step.on) ends("listener-gone");
    } else {
      const mine = heard[step.on].findLast((live) => live.kind === "state");
      if (mine) calls.audio(mine.callId, "AAAA");
    }
    await settled();

    const expected: CallNow = {
      call: on ? { callId: on.id, device: DEVICES[on.on] } : null,
      ...(last ? { ended: last } : {}),
    };
    expect(told.at(-1) ?? { call: null }, `${context}: what every device was told`).toEqual(
      expected,
    );
    expect(calls.now, `${context}: what a device that asks is told`).toEqual(expected);
    for (const call of over) {
      const words = heard[call.on].filter(
        (live) => live.kind === "state" && live.callId === call.id && live.state === "ended",
      );
      expect(words.length, `${context}: ends its own device heard`).toBe(1);
      expect(call.voice.spoken, `${context}: speech after the end`).toBe(call.spokenAtEnd);
      // A voice that never answered has no session to close; one that answers late closes at once.
      if (call.voice.answered)
        expect(call.voice.closed, `${context}: its session closed`).toBe(true);
    }
  }
  for (const answer of refused) expect((await answer).started).toBe(false);
  return STEPS.filter((step) => {
    if (step.kind === "the voice answers" || step.kind === "the voice refuses")
      return voices.some((one) => one.settle);
    if (step.kind === "the provider closes") return on?.opened === true;
    if (step.kind === "press end") return on !== null;
    if (step.kind === "a late end of the call before") return over.length > 0;
    if (step.kind === "goes away") return gone[step.on].length > 0;
    if (step.kind === "speech") return heard[step.on].length > 0;
    return true;
  });
}

describe("the call every device is told of", () => {
  it(`is the one that is on, on its own device, and every accepted end reaches that device once, in every order of up to ${BOUND} events`, async () => {
    let orders = 0;
    let grown: Step[][] = [[]];
    while (grown.length > 0) {
      const longer: Step[][] = [];
      for (const steps of grown) {
        const next = await run(steps);
        orders++;
        if (steps.length < BOUND) for (const step of next) longer.push([...steps, step]);
      }
      grown = longer;
    }
    // Counted, so a change that stops most orders from being tried fails here.
    expect(orders).toBeGreaterThan(25_000);
  }, 60_000);
});
