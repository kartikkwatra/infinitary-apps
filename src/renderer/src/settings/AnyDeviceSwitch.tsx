import type { BrowserAnyDevice } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import { useRef } from "react";
import { Button, Switch } from "../design";
import { type LeavesFocusTo, useLeavesFocusTo } from "../design/focus";

export type AnyDeviceSwitchProps = {
  state: BrowserAnyDevice["state"];
  /** The press is with the first mate's computer. */
  turning: boolean;
  onTurn: (on: boolean) => void;
  /** Whether Tailscale's page that allows it opened once already. */
  pageOpened: boolean;
  onAllow: () => void;
  /** Where focus goes when the switch leaves with it inside, as turning it off outside the panel does. */
  onLeave: LeavesFocusTo;
};

/**
 * The switch that lets any device open the web address (docs/browser-door.md,
 * "Any device"). What it opens and to whom stands beside it at every state, so
 * it is read before the press and stays true after it.
 */
export function AnyDeviceSwitch(props: AnyDeviceSwitchProps) {
  const { state, turning, onTurn, pageOpened, onAllow, onLeave } = props;
  const row = useRef<HTMLDivElement>(null);
  useLeavesFocusTo(row, onLeave);
  const now = stateWords(state);
  return (
    <div className="fm-any-device" data-any-device={state} ref={row}>
      <div className="fm-any-device-head">
        <span className="fm-any-device-title">{m.devicesBrowserAnyDevice()}</span>
        <Switch
          checked={state !== "off"}
          pending={turning}
          onChange={onTurn}
          aria-label={m.devicesBrowserAnyDevice()}
        />
      </div>
      <div className="fm-devices-panel-say">{m.devicesBrowserAnyDeviceSay()}</div>
      {/* One element for every state, so a screen reader hears each as it comes. */}
      <div
        className="fm-devices-panel-say"
        role="status"
        data-any-device-now=""
        data-tone={state === "failed" ? "warn" : undefined}
      >
        {now}
      </div>
      {state === "allow" && (
        <div className="fm-devices-panel-foot">
          <Button variant="secondary" size="sm" onClick={onAllow}>
            {pageOpened ? m.devicesBrowserOpenPageAgain() : m.devicesBrowserOpenTailscale()}
          </Button>
        </div>
      )}
    </div>
  );
}

function stateWords(state: BrowserAnyDevice["state"]): string | null {
  switch (state) {
    case "off":
      return null;
    case "waiting":
      return m.devicesBrowserAnyDeviceWaiting();
    case "opening":
      return m.devicesBrowserAnyDeviceOpening();
    case "open":
      return m.devicesBrowserAnyDeviceOpen();
    case "allow":
      return m.devicesBrowserAnyDeviceAllow();
    case "failed":
      return m.devicesBrowserAnyDeviceFailed();
  }
}
