import { z } from "zod";
import type { ActionLine } from "./actions";
import type { CallNow } from "./liveVoice";

/**
 * The catalog line that ends a call on the captain's ask
 * (docs/live-voice/a-call-on-another-device.md): the request every window's
 * End sends, so a call left on at a computer nobody is at ends from a
 * message sent anywhere.
 */
export const callLines = {
  "call-end": {
    area: "general",
    tier: "asked",
    change: "inf:call:end",
    current: "inf:call:now",
    value: z.strictObject({}),
    // i18n-exempt: served to the first mate, a model, never shown
    line: "End the voice call that is on, on whichever computer or phone, when asked: its microphone closes. The current value names the device, or says no call is on.",
    toRequest: (_v, current) => {
      const { call } = current as CallNow;
      // i18n-exempt: app_change refusal for the first mate, never shown
      if (!call) throw new Error("No call is on.");
      return [call.callId];
    },
    readValue: (current) => {
      const { call } = current as CallNow;
      return call ? { on: true, ...(call.device ? { device: call.device } : {}) } : { on: false };
    },
    // The value read after the end holds no call, so only the one before names the device.
    trailOf: ([callId], _result, before) => {
      const { call } = before as CallNow;
      return call && call.callId === callId ? { device: call.device } : null;
    },
    // i18n-exempt: a catalog action's Activity line without doneSaid stays English (docs/i18n.md, "Saved facts")
    done: (v) => (v.device ? `ended the call on ${String(v.device)}` : "ended the call"),
  },
} as const satisfies Record<string, ActionLine>;
