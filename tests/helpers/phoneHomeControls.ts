import type {
  PhoneCaretOutcome,
  PhoneChord,
  PhoneDisplayReport,
  PhoneKeyOutcome,
  PhoneKeyWitness,
  PhonePickerPreview,
  PhoneTouchOutcome,
} from "./phoneKeyboard";

/** The key each of the test home's key requests presses. */
export const phoneHomeKeys = {
  "key-tab": "tab",
  "key-return": "return",
  "key-down": "down",
  "key-escape": "escape",
} as const;
type PhoneHomeKey = (typeof phoneHomeKeys)[keyof typeof phoneHomeKeys];

/** What the runner that owns the simulator does for the test home: each control is absent where it cannot. */
export interface PhoneHomeControls {
  start(name?: string): Promise<void>;
  stop(): Promise<void>;
  damageRecord?(): Promise<void>;
  cardFileCopies?(): Promise<{ copies: string[]; sha256: Record<string, string> }>;
  appearance?(theme: "dark" | "light"): Promise<PhoneDisplayReport>;
  display?(appearance: "light" | "dark", large: boolean): Promise<PhoneDisplayReport>;
  keyboardBeforeLaunch?(): Promise<{ generation: number }>;
  keyboardReady?(chord: PhoneChord): Promise<PhoneKeyWitness>;
  touchOutcome?(since: number): Promise<PhoneTouchOutcome>;
  // INF-6074: whether the system's keyboard took back the caret a text field of the app took since `since`.
  caretOutcome?(since: number): Promise<PhoneCaretOutcome>;
  pickerPreview?(since: number): Promise<PhonePickerPreview>;
  // INF-4794: a push the stand-in relay hands the part's simulator, as Apple would deliver it.
  push?(payload: Record<string, unknown>): Promise<void>;
  // INF-5265: the phone's own network going (false) or coming back (true), through the app's stand-in path monitor.
  phonePath?(usable: boolean): Promise<void>;
  // One look by a face the simulator does not know, or a known face that stays until it looks away.
  biometry?(step: "enroll" | "face-in-view" | "face-unknown" | "face-away"): Promise<void>;
  // INF-4241 piece 8: the Duo's hinge, read or moved once (scripts/phone-hinge.ts); absent on a device with none.
  hinge?(to?: "open" | "closed"): Promise<{ hinge: "open" | "closed" | null }>;
  // INF-4539: the open Duo turned once, like a book or on its side (scripts/phone-hinge.ts); absent with no hinge.
  turn?(
    to: "book" | "side-left" | "side-right",
  ): Promise<{ turn: "book" | "side-left" | "side-right" }>;
  // INF-5183: one key pressed as an attached keyboard presses it, and where the simulator sent it
  // (scripts/phone-hinge.ts): on the open Duo, and on any device for a part marked `keys`; absent otherwise.
  key?(key: PhoneHomeKey): Promise<PhoneKeyOutcome & { key: PhoneHomeKey }>;
}

const FACES = {
  "POST biometry-enroll": "enroll",
  "POST face-in-view": "face-in-view",
  "POST face-unknown": "face-unknown",
  "POST face-away": "face-away",
} as const;

/** The simulator's Face ID, or undefined for a command that is not about it. */
export async function phoneFaceCommand(
  controls: PhoneHomeControls | undefined,
  command: string,
): Promise<{ ok: true } | undefined> {
  const step = FACES[command as keyof typeof FACES];
  if (!step) return undefined;
  if (!controls?.biometry) throw new Error("Only the owned simulator can change Face ID");
  await controls.biometry(step);
  return { ok: true };
}
