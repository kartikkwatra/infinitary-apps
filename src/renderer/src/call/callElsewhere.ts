import type { CallNow } from "@shared/liveVoice";
import { create } from "zustand";
import { followNewest } from "../plugins/reads/followNewest";
import {
  anyCallOn,
  dismissCallProblem,
  useAnyCallOn,
  useCallStore,
  useLastHeldCall,
} from "./callController";

/**
 * A call on another device of the captain's, which any window shows and may
 * end (docs/live-voice/a-call-on-another-device.md). `call` is the one the
 * first mate's computer holds, whichever device it is on.
 */
const useCallNow = create<Pick<CallNow, "call">>(() => ({ call: null }));

export type OtherCall = NonNullable<CallNow["call"]>;

const notHeldHere = (call: CallNow["call"], lastHeld: string | null): OtherCall | null =>
  call && call.callId !== lastHeld ? call : null;

/** The call on another device, or null while none is or a page of this program holds one. */
export function callElsewhere(): OtherCall | null {
  if (anyCallOn()) return null;
  return notHeldHere(useCallNow.getState().call, useLastHeldCall.getState().callId);
}

export function useCallElsewhere(): OtherCall | null {
  const here = useAnyCallOn();
  const lastHeld = useLastHeldCall((s) => s.callId);
  const call = useCallNow((s) => s.call);
  return here ? null : notHeldHere(call, lastHeld);
}

/**
 * Ends the call on another device; false when there is none. It shows as on
 * until the first mate's computer says it is over, so an end that never
 * arrived never looks like one that did.
 */
export function endOtherCall(): boolean {
  const call = callElsewhere();
  if (!call) return false;
  void window.infinitary.voice.callEnd(call.callId).catch(() => {});
  return true;
}

/** Follows the call the first mate's computer holds; started once per page. */
export function followCallNow(): () => void {
  const { voice } = window.infinitary;
  return followNewest(
    { channel: "inf:call:now", read: () => voice.callNow(), onPush: voice.onCallNow },
    ({ call }) => {
      useCallNow.setState({ call });
      // What kept a call from starting here is over.
      if (!call && useCallStore.getState().problem === "busy") dismissCallProblem();
    },
  );
}
