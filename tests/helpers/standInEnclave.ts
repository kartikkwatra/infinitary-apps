import { randomBytes } from "node:crypto";
import type { DarwinConfirmed } from "../../src/main/host/darwinFreshAuthentication";
import type { SecureEnclaveApi } from "../../src/main/host/darwinSecureEnclave";

/**
 * A Mac's Secure Enclave and the person in front of it: what it seals opens by
 * its handle with the context the person confirmed, whichever build asks.
 */
export function standInEnclave() {
  const held = new Map<string, Buffer>();
  const state = { confirms: true, seals: true, replaced: false };
  const asked: { reason: string; touchIdOnly: boolean }[] = [];
  const person = Symbol("confirmed");
  let opened = 0;
  const api: SecureEnclaveApi = {
    seal: async (bytes) => {
      if (!state.seals) return undefined;
      const handle = randomBytes(16);
      held.set(handle.toString("hex"), Buffer.from(bytes));
      return { handle, sealed: randomBytes(16) };
    },
    open: async ({ handle }, context) => {
      opened += 1;
      const bytes = state.replaced ? undefined : held.get(handle.toString("hex"));
      return context === person && bytes ? Buffer.from(bytes) : undefined;
    },
  };
  const confirmed: DarwinConfirmed = async (options, reason, use) => {
    asked.push({ reason, touchIdOnly: options.touchIdOnly === true });
    return state.confirms ? use(person) : undefined;
  };
  return { api, confirmed, state, asked, opened: () => opened };
}
