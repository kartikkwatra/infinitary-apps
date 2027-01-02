import type { DarwinCustodyApi } from "../../src/main/host/darwinSecretCustody";

/** The team, or the one build, an app is to macOS. */
type Caller = string;
export type Dialog = "allow" | "always-allow" | "deny";
// The OSStatus codes macOS answers: a silent read of an item another team's
// app made gave errSecAuthFailed on a scratch keychain (INF-7345's live probe).
const OK = 0;
const NOT_FOUND = -25300;
export const AUTH_FAILED = -25293;
export const USER_CANCELED = -128;
export const NO_INTERACTION = -25308;
// What the Keychain process answers behind a locked screen (darwinKeychain.scratch.test.ts).
export const SCREEN_LOCKED = -60008;

/**
 * The login keychain, unlocked, holding generic passwords that trust the team
 * that made them. Another team's silent read is refused; an interactive one
 * shows the access dialog, answered from `dialogs`: Allow hands the value once
 * and changes nothing, Always Allow also trusts the caller from then on.
 */
export function standInKeychain() {
  const items = new Map<string, { bytes: Buffer; trusts: Set<Caller> }>();
  const state = {
    caller: "old-team" as Caller,
    interaction: false,
    dialogs: [] as Dialog[],
    /** The keychain file itself is locked, as `SecKeychainGetStatus` says. */
    locked: false,
    /** Set, macOS refuses an item with this code and shows nothing. */
    undialogued: undefined as number | undefined,
  };
  const shown: string[] = [];
  const lookup = (service: string, account: string) => {
    const item = items.get(`${service}/${account}`);
    if (!item) return { status: NOT_FOUND };
    if (item.trusts.has(state.caller)) return { status: OK, bytes: Buffer.from(item.bytes) };
    if (!state.interaction) return { status: AUTH_FAILED };
    if (state.undialogued !== undefined) return { status: state.undialogued };
    shown.push(account);
    const answer = state.dialogs.shift() ?? "deny";
    if (answer === "deny") return { status: USER_CANCELED };
    if (answer === "always-allow") item.trusts.add(state.caller);
    return { status: OK, bytes: Buffer.from(item.bytes) };
  };
  const api: DarwinCustodyApi & { locked(): boolean } = {
    locked: () => state.locked,
    setUserInteractionAllowed: (allowed) => {
      state.interaction = allowed;
    },
    read: (service, account) => lookup(service, account),
    readOffThread: async (service, account) => lookup(service, account),
    write: (service, account, bytes) => {
      const key = `${service}/${account}`;
      const found = lookup(service, account);
      if (found.status === OK) {
        const item = items.get(key);
        if (item) item.bytes = Buffer.from(bytes);
        return OK;
      }
      if (found.status !== NOT_FOUND) return found.status;
      items.set(key, { bytes: Buffer.from(bytes), trusts: new Set([state.caller]) });
      return OK;
    },
    remove: () => OK,
    // The scratch probe shows macOS deletes an item that refuses this app's
    // read (darwinSecretCustody.scratch.test.ts).
    discard: (service, account) => (items.delete(`${service}/${account}`) ? OK : NOT_FOUND),
  };
  /** What is kept, and whether the program running now may read it. */
  const kept = (service: string, account: string) => {
    const item = items.get(`${service}/${account}`);
    return item && { value: item.bytes.toString("ascii"), trusted: item.trusts.has(state.caller) };
  };
  return { api, state, shown, kept };
}
