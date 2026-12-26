import type { MessageName } from "./i18n/messages.generated";

/**
 * What a crewmate's program on a Mac is stopped for opening
 * (docs/macos-privacy.md, "A crewmate's program and the microphone"): the
 * permission a person gave Infinitary for its own use, which macOS passes to
 * every program the app starts. This is the one list the watch, the notice
 * and the wake read; an entry here is all another device needs, beside its
 * catalog lines. The key is what a computer sends its home, and `service` is
 * macOS's own name for the permission.
 */
export const CAPTURE_DEVICES = {
  microphone: {
    service: "kTCCServiceMicrophone",
    // i18n-exempt: served to the crewmate in a wake, never shown to a person
    words: "microphone",
    stopped: "feedMicrophoneStopped",
    stoppedAny: "feedMicrophoneStoppedAny",
  },
} as const satisfies Record<
  string,
  { service: string; words: string; stopped: MessageName; stoppedAny: MessageName }
>;

export type CaptureDevice = keyof typeof CAPTURE_DEVICES;

/** A device this build knows; a newer computer may name one it does not. */
export function isCaptureDevice(device: string): device is CaptureDevice {
  return Object.hasOwn(CAPTURE_DEVICES, device);
}

/** The device behind one of macOS's permissions, or undefined for any other permission. */
export function captureDeviceOf(service: string): CaptureDevice | undefined {
  return (Object.keys(CAPTURE_DEVICES) as CaptureDevice[]).find(
    (device) => CAPTURE_DEVICES[device].service === service,
  );
}
