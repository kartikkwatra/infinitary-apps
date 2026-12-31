import type { DeviceFirewall } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { useLayoutEffect, useRef } from "react";
import { Button, focusWithRing } from "../design";
import { type LeavesFocusTo, useLeavesFocusTo } from "../design/focus";
import { useHereAs } from "../devices/useFirstMatePlace";
import { AnyDeviceSwitch, type AnyDeviceSwitchProps } from "./AnyDeviceSwitch";
import { FirewallLine, useCopied } from "./DevicesLinks";
import { linkTimeLeft } from "./devicesWords";
import { PhoneCode } from "./PhoneCode";
import { SectionLabel, SettingError } from "./settingRows";
import type { WebAddressStep } from "./webAddress";

export type WebAddressPanelProps = {
  step: WebAddressStep;
  now: number;
  /** The device name an address made after signing in starts with; null while the computer's name is unread. */
  device: string | null;
  /**
   * A browser on the first mate's own computer, with no link while another program holds the
   * door's port there; null in a window on another computer, whose localhost is not it.
   */
  here: { link: string | null } | null;
  /** The first mate's computer's Tailscale account, which a device that cannot open the address signs in with. */
  account: string | undefined;
  /** The home's firewall that may keep browsers on other devices out, where the address names its port. */
  firewall: DeviceFirewall | undefined;
  /** The switch that lets any device open the address; null where the first mate's computer offers none. */
  anyDevice: AnyDeviceSwitchProps | null;
  /** Whether a step's page opened once already. */
  pageOpened: boolean;
  /** Whether a new link is on its way, which Try again beside a held port waits for. */
  renewing: boolean;
  /** The step's one press. */
  onGo: () => void;
  onOpenHere: (link: string) => void;
  /** Try again for a browser on the first mate's own computer. */
  onAgain: () => void;
  /** Cancel, and Stop it once there is an address. */
  onStop: () => void;
  /** Where focus goes when the panel closes with it inside. */
  onLeave: LeavesFocusTo;
};

/** The panel's button that goes on: a step's one press, or Copy beside an address. */
export const STEP_BUTTON = "[data-web-address-go] button";

/**
 * Control from a web browser's panel (docs/browser-door.md, "The steps to an
 * address"): one thing to do or to wait for at a time, then the address with
 * its code. Time left and Stop it stand only beside an address, since before
 * one nothing has started.
 */
export function WebAddressPanel(props: WebAddressPanelProps) {
  const { step, renewing, onGo, onStop, onLeave } = props;
  const here = useHereAs();
  const panel = useRef<HTMLDivElement>(null);
  // Read while the old step is still drawn: the press that moves the panel on is on a button that
  // step takes away, and the keyboard would be left nowhere.
  const heldFocus = useRef(true);
  if (panel.current) heldFocus.current = panel.current.contains(document.activeElement);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the step changes; the panel opens on a press, so its first step takes focus too.
  useLayoutEffect(() => {
    if (!heldFocus.current || !panel.current) return;
    const next = panel.current.querySelector<HTMLElement>(STEP_BUTTON);
    // Never Cancel: a second Enter would end what the first one started.
    if (next) focusWithRing(next, { preventScroll: false });
    else panel.current.focus({ preventScroll: true });
  }, [step.at]);

  useLeavesFocusTo(panel, onLeave);

  const says = stepWords(props);
  return (
    <div
      ref={panel}
      tabIndex={-1}
      className="fm-devices-panel"
      data-panel-state="open"
      data-browser-panel={step.at}
    >
      <SectionLabel>{m.devicesBrowserPanelLabel()}</SectionLabel>
      {/* One element for every step, so a screen reader hears each as it comes. */}
      <div
        className="fm-devices-panel-say"
        role="status"
        data-tone={says.warn ? "warn" : undefined}
        data-browser-port-held={step.at === "held" ? "" : undefined}
      >
        {here(says.say)}
      </div>
      {says.name && (
        <div className="fm-devices-panel-say" data-browser-public-name="">
          {here(says.name)}
        </div>
      )}
      {step.at === "address" ? (
        <Address {...props} step={step} />
      ) : (
        <div className="fm-devices-panel-foot">
          {says.go && (
            <span data-web-address-go="">
              {/* Off, never disabled: a disabled button drops the keyboard the next step takes up. */}
              <Button size="sm" off={renewing && step.at === "held"} onClick={onGo}>
                {says.go}
              </Button>
            </span>
          )}
          <Button variant="ghost" size="sm" onClick={onStop}>
            {m.settingsDevicesCancel()}
          </Button>
        </div>
      )}
      {/* The held step says itself what is in the way. */}
      {props.here && (props.here.link || step.at !== "held") && (
        <OnThisComputer {...props} link={props.here.link} />
      )}
    </div>
  );
}

type StepWords = {
  say: string;
  /** What a press puts in public lists, said beside that press. */
  name?: string;
  go?: string;
  warn?: boolean;
};

function stepWords({ step, device, pageOpened }: WebAddressPanelProps): StepWords {
  const again = m.devicesBrowserTryAgain();
  switch (step.at) {
    case "sign-in":
      return {
        say: m.devicesBrowserStepSignIn(),
        go: m.settingsDevicesTailscaleSignIn(),
        ...(device ? { name: m.devicesBrowserPublicStart({ name: device }) } : {}),
      };
    case "starting":
      return { say: m.settingsDevicesTailscaleStarting() };
    case "opening":
      return { say: m.devicesBrowserStepOpening() };
    case "signing-in":
      return { say: m.devicesBrowserStepSigningIn(), go: m.devicesBrowserOpenPageAgain() };
    case "unreachable":
      return { say: m.settingsDevicesTailscaleSignInUnreachable(), go: again, warn: true };
    case "stopped":
      return { say: m.devicesBrowserStepStopped(), go: again, warn: true };
    case "unavailable":
      return { say: m.devicesBrowserStepUnavailable(), go: m.devicesBrowserGetTailscale() };
    case "allow":
      return {
        say: m.devicesBrowserStepAllow(),
        go: pageOpened ? m.devicesBrowserOpenPageAgain() : m.devicesBrowserOpenTailscale(),
      };
    case "agree":
      return {
        say: m.devicesBrowserStepAgree({ name: step.name }),
        name: m.devicesBrowserPublicName(),
        go: m.devicesBrowserGetAddress(),
      };
    case "making":
      return { say: m.devicesBrowserStepMaking() };
    case "refused":
      return { say: m.devicesBrowserStepRefused({ name: step.name }), go: again, warn: true };
    case "held":
      return { say: m.devicesBrowserPortHeld(), go: again, warn: true };
    case "address":
      return { say: m.devicesBrowserStepAddress() };
  }
}

/** The address: its code to scan, the link itself, and how long it works. */
function Address({
  step,
  now,
  account,
  firewall,
  anyDevice,
  onStop,
}: WebAddressPanelProps & { step: Extract<WebAddressStep, { at: "address" }> }) {
  const here = useHereAs();
  const [copied, copy] = useCopied();
  return (
    <>
      <PhoneCode link={step.link} label={here(m.devicesBrowserCodeLabel())} />
      {new URL(step.link).port !== "" && <FirewallLine browsers={firewall} />}
      <div className="fm-devices-panel-line" data-browser-copy-line="" data-web-address-go="">
        <code className="fm-devices-link" data-browser-link="">
          {step.link}
        </code>
        <Button size="sm" onClick={() => void copy(step.link)}>
          {copied === "copied" ? m.settingsDevicesCopied() : m.devicesBrowserCopy()}
        </Button>
      </div>
      {copied === "failed" && <SettingError error={m.settingsDevicesCopyLinkFailed()} />}
      {/* Open to any device, it needs no app, and the switch says how long the first time takes. */}
      {anyDevice?.state !== "open" && (
        <div className="fm-devices-panel-say" data-browser-not-opening="">
          {account ? m.devicesBrowserNotOpeningAs({ account }) : here(m.devicesBrowserNotOpening())}
        </div>
      )}
      <div className="fm-devices-panel-foot">
        <span className="fm-devices-count" data-web-address-left="">
          {m.settingsDevicesWorksOnce({ left: linkTimeLeft(step.expiresAt, now) })}
        </span>
        <Button variant="ghost" size="sm" onClick={onStop}>
          {m.settingsDevicesStopIt()}
        </Button>
      </div>
      {anyDevice && <AnyDeviceSwitch {...anyDevice} />}
    </>
  );
}

/**
 * A browser on the first mate's own computer, which needs no address. Its
 * link is opened or copied and never shown, so nobody types localhost into a phone.
 */
function OnThisComputer({
  link,
  renewing,
  onOpenHere,
  onAgain,
}: Pick<WebAddressPanelProps, "renewing" | "onOpenHere" | "onAgain"> & { link: string | null }) {
  const [copied, copy] = useCopied();
  return (
    <div className="fm-browser-here" data-browser-here="">
      <span className="fm-devices-panel-say">
        {link ? m.devicesBrowserHere() : m.devicesBrowserHereHeld()}
      </span>
      {/* One button, so the keyboard stays on it as Try again turns into Open. */}
      <Button
        variant="secondary"
        size="sm"
        off={!link && renewing}
        onClick={() => (link ? onOpenHere(link) : onAgain())}
      >
        {link ? m.devicesBrowserOpen() : m.devicesBrowserTryAgain()}
      </Button>
      {link && (
        <Button variant="ghost" size="sm" onClick={() => void copy(link)}>
          {copied === "copied" ? m.settingsDevicesCopied() : m.devicesBrowserCopy()}
        </Button>
      )}
      {copied === "failed" && <SettingError error={m.settingsDevicesCopyLinkFailed()} />}
    </div>
  );
}
