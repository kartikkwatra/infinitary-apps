import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { writePrivateFile } from "../secrets/custody";
import { AnyDeviceNotAllowed } from "../tailscale/tailscaleService";

const savedSchema = z.object({
  version: z.literal(1),
  name: z.string().min(1).max(253).nullable(),
});

/**
 * The person's switch that lets any device open this computer's web address
 * (docs/browser-door.md, "Any device"), kept in `userData/browsers`: off until
 * they turn it on, and on for the one name they turned it on for, so a
 * computer that takes another name is never opened there without them.
 */
export class AnyDeviceSwitch {
  private readonly file: string;
  private name: string | null = null;
  /** The person's press since the start, which the file read after it never undoes. */
  private pressed = false;
  private refusal: "allow" | "failed" | null = null;
  private written: Promise<void> = Promise.resolve();

  constructor(
    dir: string,
    /** Said once a saved switch was read as on: until then nothing is open. */
    turnedOn: () => void,
    /** Said when Tailscale's answer changes. */
    private readonly changed: () => void,
  ) {
    this.file = join(dir, "any-device.json");
    void readFile(this.file, "utf8")
      .then((text) => savedSchema.parse(JSON.parse(text)).name)
      // No file, or one that cannot be read: off.
      .catch(() => null)
      .then((name) => {
        if (this.pressed || name === null) return;
        this.name = name;
        turnedOn();
      });
  }

  isOn(name: string): boolean {
    return this.name === name;
  }

  /** `allow`: the network does not allow it, and only the person can. `failed`: Tailscale did not open it. */
  refused(): "allow" | "failed" | null {
    return this.refusal;
  }

  /** Turns it on for `name`, or off for every name with null, and answers once that is on disk. */
  set(name: string | null): Promise<void> {
    this.pressed = true;
    this.name = name;
    this.refusal = null;
    const write = () =>
      writePrivateFile(this.file, `${JSON.stringify({ version: 1, name } as const)}\n`);
    const saved = this.written.then(write, write);
    this.written = saved.catch(() => {});
    return saved;
  }

  /** Opens the way in, keeping why Tailscale refused for Settings to say until it opens or the switch turns. */
  async opening<T>(open: () => Promise<T>, signal: AbortSignal): Promise<T> {
    try {
      const opened = await open();
      if (!signal.aborted) this.said(null);
      return opened;
    } catch (error) {
      if (!signal.aborted) this.said(error instanceof AnyDeviceNotAllowed ? "allow" : "failed");
      throw error;
    }
  }

  private said(refusal: "allow" | "failed" | null): void {
    if (this.refusal === refusal) return;
    this.refusal = refusal;
    // An opening is not over yet as this runs; a refusal is all there is to say.
    if (refusal) this.changed();
  }
}
