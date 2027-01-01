import type { BrowserInvite, BrowserTailscale } from "@shared/browsers";
import type { TailscaleStatus } from "@shared/tailscale";

/**
 * Control from a web browser, one step at a time (docs/browser-door.md, "The
 * steps to an address"): what the panel shows now, and what it does with no
 * press. The panel (`WebAddressPanel`) draws a step's words and button, and
 * `BrowsersSection` asks the first mate's computer for what a press wants.
 */
export type WebAddressStep =
  /** Nothing on the first mate's computer gives it an address yet. */
  | { at: "sign-in" }
  /** Built-in Tailscale starts, before it says whether anyone has to sign in. */
  | { at: "starting" }
  /** Tailscale's sign-in page is on its way. */
  | { at: "opening" }
  /** It opened, and the person signs in there. */
  | { at: "signing-in" }
  | { at: "unreachable" }
  | { at: "stopped" }
  /** This build carries no Tailscale of its own, and no Tailscale app answers. */
  | { at: "unavailable" }
  /** The person's Tailscale network gives no secure addresses until they allow it once. */
  | { at: "allow" }
  /** The address is known, and making it puts its name in public lists. */
  | { at: "agree"; name: string }
  | { at: "making" }
  | { at: "refused"; name: string }
  /** Another program holds the port the Tailscale app's address needs. */
  | { at: "held" }
  | { at: "address"; link: string; expiresAt: number };

/** What the first mate's computer last said. */
export type WebAddressFacts = {
  tailscale: BrowserTailscale;
  /** Its built-in Tailscale device; null until it is read. */
  device: Pick<TailscaleStatus, "enabled" | "available" | "state" | "authUrl" | "error"> | null;
  /** The one-use link this panel holds, its end on this window's own clock. */
  invite: Pick<BrowserInvite, "here" | "tailscale" | "expiresAt">;
  /** The name a link made since that name was ready still carries no address at. */
  heldAt: string | null;
  now: number;
};

/** What the person pressed since the panel opened. */
export type WebAddressPresses = {
  /** Sign in to Tailscale: `asked` until its page opened. */
  signIn: "no" | "asked" | "opened";
  /** The device name they went on with beside the line that anyone can find it. */
  agreed: string | null;
};

export const NO_PRESSES: WebAddressPresses = { signIn: "no", agreed: null };

/**
 * Whether the name Tailscale gave is the device name the person was told.
 * Tailscale adds a number where the network already has a device by that name.
 */
export function isDeviceName(name: string, device: string): boolean {
  const first = name.split(".")[0] ?? "";
  return (
    first === device ||
    (first.startsWith(`${device}-`) && /^\d+$/.test(first.slice(device.length + 1)))
  );
}

export function webAddressStep(facts: WebAddressFacts, presses: WebAddressPresses): WebAddressStep {
  const { tailscale, invite } = facts;
  switch (tailscale.state) {
    case "ready": {
      const link = invite.tailscale;
      if (link && new URL(link).hostname === tailscale.name && facts.now < invite.expiresAt)
        return { at: "address", link, expiresAt: invite.expiresAt };
      return { at: facts.heldAt === tailscale.name ? "held" : "making" };
    }
    case "fetching":
      return { at: "making" };
    case "failed":
      return { at: "refused", name: tailscale.name };
    case "ask":
      return presses.agreed !== null && isDeviceName(tailscale.name, presses.agreed)
        ? { at: "making" }
        : { at: "agree", name: tailscale.name };
    case "no-certificates":
      return { at: "allow" };
    case "none":
      return withoutAName(facts, presses);
  }
}

/**
 * Whether signing in ended. Tailscale starts again after it, before it runs,
 * so starting once its page opened is past the sign-in, and before that is not.
 */
export function signedIn(
  device: WebAddressFacts["device"],
  { signIn }: Pick<WebAddressPresses, "signIn">,
): boolean {
  return device?.state === "running" || (device?.state === "starting" && signIn === "opened");
}

/** With no name yet, the built-in device says how far signing in is. */
function withoutAName(
  { device, invite }: WebAddressFacts,
  presses: WebAddressPresses,
): WebAddressStep {
  const { signIn } = presses;
  // Only the Tailscale app's address needs the door's port, which another program holds where a
  // link is served nowhere. Built-in Tailscale's takes no port on the first mate's computer.
  const noBuiltIn = { at: invite.here || invite.tailscale ? "unavailable" : "held" } as const;
  if (!device?.enabled) {
    if (device && !device.available) return noBuiltIn;
    // Turned off again somewhere after its page opened, it starts from the press once more.
    return { at: signIn === "asked" ? "starting" : "sign-in" };
  }
  // Off while turned on: Tailscale stopped by itself.
  if (device.state === "error" || device.state === "off")
    return device.available ? { at: "stopped" } : noBuiltIn;
  // Its name follows a moment after it runs.
  if (signedIn(device, presses)) return { at: "making" };
  if (device.state === "starting") return { at: "starting" };
  if (device.authUrl) return { at: SIGN_IN[signIn] };
  if (device.error) return { at: "unreachable" };
  return { at: signIn === "asked" ? "opening" : "starting" };
}

const SIGN_IN = { no: "sign-in", asked: "opening", opened: "signing-in" } as const;

/**
 * What the panel does with no press now: opens the sign-in page the person
 * asked for, or asks for the certificate of the name they agreed to.
 */
export function webAddressDoes(
  { tailscale, device }: WebAddressFacts,
  presses: WebAddressPresses,
): { open: string } | { certificateFor: string } | null {
  if (tailscale.state === "ask")
    return presses.agreed !== null && isDeviceName(tailscale.name, presses.agreed)
      ? { certificateFor: tailscale.name }
      : null;
  if (
    tailscale.state === "none" &&
    presses.signIn === "asked" &&
    device?.enabled &&
    device.state === "needs-login" &&
    device.authUrl
  )
    return { open: device.authUrl };
  return null;
}
