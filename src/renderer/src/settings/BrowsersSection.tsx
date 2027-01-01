import {
  BROWSER_LINK_MS,
  type BrowserInvite,
  type BrowsersView,
  type BrowserView,
} from "@shared/browsers";
import type { DeviceFirewall } from "@shared/devices";
import { formatDate, formatDateTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  TAILSCALE_CONSOLE_ACCESS_URL,
  TAILSCALE_CONSOLE_DNS_URL,
  TAILSCALE_DOWNLOAD_URL,
  type TailscaleStatus,
} from "@shared/tailscale";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, focusWithRing, WorkingMark } from "../design";
import { thisDesktop } from "../design/core/desktop";
import { useHereAs } from "../devices/useFirstMatePlace";
import { AnyDeviceSwitch, type AnyDeviceSwitchProps } from "./AnyDeviceSwitch";
import { notifyWords, useNotificationsHere } from "./notificationsHere";
import { pendingWhile } from "./PressedButton";
import { rowStep } from "./panelsWords";
import { SECTION_GAP, SectionLabel, SettingError } from "./settingRows";
import { allSaid, rowAt } from "./settingSave";
import { useSettingSave } from "./useSettingSave";
import { STEP_BUTTON, WebAddressPanel } from "./WebAddressPanel";
import {
  NO_PRESSES,
  signedIn,
  type WebAddressFacts,
  type WebAddressPresses,
  webAddressDoes,
  webAddressStep,
} from "./webAddress";

/** Read when a press or an effect asks, so the section also draws where no window runs, as Settings' own tests render it. */
const browsersApi = () => window.infinitary.devices.browsers;
const openPage = (url: string) => void window.infinitary.app.openExternal(url);

/**
 * Settings -> Devices' browsers (docs/browser-door.md): each browser paired
 * at this home's browser door with Remove, and Control from a web browser,
 * whose panel leads to a web address for the first mate one step at a time. A
 * home without the browser door refuses the list, and then nothing is drawn.
 *
 * While an address that names the door's port shows, its panel holds the line
 * about the home's firewall there, and `onLinkAtPort` says so, so the tab says
 * it in one place. An address at the built-in Tailscale device names no port here,
 * so no firewall on this computer stands in its way. `onOpenToAnyone` says the
 * address any device can open now, which the tab's Over the internet row names.
 */
export function BrowsersSection({
  fromAView,
  firewall,
  onLinkAtPort,
  onOpenToAnyone,
  tailscale: device,
  deviceName,
}: {
  fromAView: boolean;
  /** The home's firewall that may keep browsers on other devices out. */
  firewall: DeviceFirewall | undefined;
  onLinkAtPort: (open: boolean) => void;
  onOpenToAnyone: (address: string | null) => void;
  /** The home's built-in Tailscale; null until it is read. */
  tailscale: TailscaleStatus | null;
  /** The name the home's built-in Tailscale device takes (`tailscaleHostname`); null until it is read. */
  deviceName: string | null;
}) {
  const here = useHereAs();
  const {
    value: view,
    saved,
    error: notMade,
    apply,
    refresh,
    send,
  } = useSettingSave<BrowsersView>(() => browsersApi().list());
  // The panel is open while it holds a link. Until there is an address the link shows nowhere: it
  // keeps the door open and the Tailscale app read, and it is what a browser on this computer opens.
  const [invite, setInvite] = useState<BrowserInvite | null>(null);
  const [presses, setPresses] = useState<WebAddressPresses>(NO_PRESSES);
  const [heldAt, setHeldAt] = useState<string | null>(null);
  // The link a new one is on its way for, and the name that was ready as it was asked for.
  const [renewal, setRenewal] = useState<{ of: BrowserInvite; readyName: string | null } | null>(
    null,
  );
  const [pageOpened, setPageOpened] = useState(false);
  // The address the open link was last made again for, once for each the home moves to.
  const [movedTo, setMovedTo] = useState<string | null>(null);
  // Cancel before signing in ended leaves built-in Tailscale as it was found.
  const turnedOn = useRef(false);
  const [expired, setExpired] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [certifying, setCertifying] = useState(false);
  const [turning, setTurning] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const list = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // The list is one Tab stop: the row focus last rested on, or else the first.
  const [stopAt, setStopAt] = useState<string | null>(null);
  // Where focus goes once a removed row leaves the list: the next row, or the button.
  const after = useRef<{ gone: string; next: string | null } | null>(null);

  useEffect(() => {
    const stop = browsersApi().onBrowsers(apply);
    void refresh();
    return stop;
  }, [apply, refresh]);

  useEffect(() => {
    if (!invite) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [invite]);

  // Try again after a refusal is under way from its press, as Get my address is.
  const tailscale =
    certifying && view?.tailscale.state === "failed"
      ? { state: "fetching" as const, name: view.tailscale.name }
      : view?.tailscale;
  const facts: WebAddressFacts | null =
    invite && tailscale ? { tailscale, device, invite, heldAt, now } : null;
  const step = facts && webAddressStep(facts, presses);

  // A link is used once: a browser that paired while it was open ends it.
  const pairedCount = saved?.browsers.length ?? 0;
  const pairedAtOpen = useRef(0);
  useEffect(() => {
    if (invite && pairedCount > pairedAtOpen.current) setInvite(null);
  }, [invite, pairedCount]);

  const atPort = step?.at === "address" && new URL(step.link).port !== "";
  // Before the paint, so the line never shows in both places.
  useLayoutEffect(() => onLinkAtPort(atPort), [atPort, onLinkAtPort]);

  const openToAnyone = (view?.anyDevice?.state === "open" && view.address) || null;
  useLayoutEffect(() => onOpenToAnyone(openToAnyone), [openToAnyone, onOpenToAnyone]);

  // A link is made again when the name turns ready, or another becomes the one to use, when letting
  // any device open the address changes that address, and when it runs out while someone is still
  // on the way to an address. The new one opens before the old one stops: with no browser paired
  // and no link open the home drops its Tailscale reading, and the next link would again carry no
  // address.
  const readyName = view?.tailscale.state === "ready" ? view.tailscale.name : null;
  const linkName = invite?.tailscale ? new URL(invite.tailscale).hostname : null;
  const ranOut =
    invite !== null &&
    (invite.here !== undefined || invite.tailscale !== undefined) &&
    now >= invite.expiresAt;
  const address = view?.address ?? null;
  const moved =
    address !== null &&
    address !== movedTo &&
    invite?.tailscale !== undefined &&
    new URL(invite.tailscale).origin !== address;
  const addressRanOut = ranOut && readyName !== null && linkName === readyName;
  const renewing = invite !== null && renewal?.of === invite ? renewal : null;
  const renews =
    invite !== null &&
    !renewing &&
    !addressRanOut &&
    // Once for each name that turns ready: where another program holds the door's port at the
    // Tailscale address, no new link has one there either.
    ((readyName !== null && linkName !== readyName && heldAt !== readyName) || moved || ranOut);
  if (renews) {
    setRenewal({ of: invite, readyName });
    setMovedTo(address);
  }
  // Only the panel closing takes a new link back. With no link open before it, as beside a held
  // port, the home says the address is still being made until the new link has the door open.
  useEffect(() => {
    if (!renewing) return;
    let replaces = true;
    void makeLink().then(
      (made) => {
        // The panel closed while the new link was made, so that link must open nothing.
        if (!replaces) return stopLink(made.handle);
        setNow(Date.now());
        setHeldAt(made.tailscale ? null : renewing.readyName);
        setInvite(made);
        stopLink(renewing.of.handle);
      },
      () => {
        if (!replaces) return;
        setInvite(null);
        setProblem(m.devicesBrowserMakeFailed());
      },
    );
    return () => {
      replaces = false;
    };
  }, [renewing]);
  useEffect(() => {
    if (!addressRanOut) return;
    setInvite(null);
    setExpired(true);
  }, [addressRanOut]);

  const certificate = (name: string) => {
    setCertifying(true);
    // A computer that did not ask, or was asked too early, leaves the step to press again.
    const unasked = () => setPresses((pressed) => ({ ...pressed, agreed: null }));
    void browsersApi()
      .tailscaleCertificate()
      .then(
        (read) => {
          apply(read);
          if (read.tailscale.state === "ask") unasked();
        },
        () => {
          unasked();
          setProblem(m.devicesBrowserStepRefused({ name }));
        },
      )
      .finally(() => setCertifying(false));
  };
  const does = facts && webAddressDoes(facts, presses);
  const doing = does && ("open" in does ? does.open : does.certificateFor);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each page or name, read by its address.
  useEffect(() => {
    if (!does) return;
    if ("certificateFor" in does) return certificate(does.certificateFor);
    openPage(does.open);
    setPresses((pressed) => ({ ...pressed, signIn: "opened" }));
  }, [doing]);

  const ids = view?.browsers.map((browser) => browser.id) ?? [];
  const stop = stopAt !== null && ids.includes(stopAt) ? stopAt : (ids[0] ?? null);
  const focusRow = (id: string) => {
    const button = list.current?.querySelector<HTMLElement>(
      `[data-browser-row="${CSS.escape(id)}"] button`,
    );
    if (button) focusWithRing(button);
  };
  // The button is off while the panel is open, so focus goes to the panel's own.
  const restsAt = () =>
    add.current && !add.current.disabled
      ? add.current
      : panel.current?.querySelector<HTMLElement>(STEP_BUTTON);
  const idsKey = ids.join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the list changes, read by its ids.
  useEffect(() => {
    const moving = after.current;
    if (!moving || ids.includes(moving.gone)) return;
    after.current = null;
    if (moving.next && ids.includes(moving.next)) {
      setStopAt(moving.next);
      focusRow(moving.next);
      return;
    }
    const target = restsAt();
    if (target) focusWithRing(target);
  }, [idsKey]);

  if (!view) return null;

  const make = async () => {
    setBusy(true);
    setProblem(null);
    setExpired(false);
    try {
      pairedAtOpen.current = pairedCount;
      const made = await makeLink();
      setNow(Date.now());
      setPresses(NO_PRESSES);
      setPageOpened(false);
      setHeldAt(null);
      setMovedTo(null);
      turnedOn.current = false;
      setInvite(made);
    } catch {
      setProblem(m.devicesBrowserMakeFailed());
    } finally {
      setBusy(false);
    }
  };
  const turnTailscale = (on: boolean) => {
    void window.infinitary.devices.setTailscale(on).catch(() => {
      if (!on) return;
      setPresses(NO_PRESSES);
      setProblem(here(m.devicesBrowserStepStopped()));
    });
  };
  const close = () => {
    if (invite) stopLink(invite.handle);
    setInvite(null);
    if (turnedOn.current && !signedIn(device, presses)) turnTailscale(false);
  };
  const openPermission = (otherwise: string) => {
    setPageOpened(true);
    // A first mate's computer on an older version names no page, and its settings hold the same switch.
    void browsersApi()
      .tailscalePermission()
      .then(
        ({ page }) => openPage(page),
        () => openPage(otherwise),
      );
  };
  const turnAnyDevice = (on: boolean) => {
    if (view.tailscale.state !== "ready") return;
    setTurning(true);
    setProblem(null);
    setPageOpened(false);
    void browsersApi()
      .anyDevice({ on, name: view.tailscale.name })
      .then(apply, () => setProblem(m.devicesBrowserAnyDeviceNotChanged()))
      .finally(() => setTurning(false));
  };
  const anyDevice: AnyDeviceSwitchProps | null = view.anyDevice
    ? {
        state: view.anyDevice.state,
        turning,
        onTurn: turnAnyDevice,
        pageOpened,
        onAllow: () => openPermission(TAILSCALE_CONSOLE_ACCESS_URL),
        onLeave: restsAt,
      }
    : null;
  // Beside a held port: a new link shows whether the program in the way has quit.
  const again = () => {
    if (invite) setRenewal({ of: invite, readyName });
  };
  const go = () => {
    setProblem(null);
    switch (step?.at) {
      case "sign-in":
        setPresses({ signIn: "asked", agreed: deviceName });
        if (!device?.enabled) {
          turnedOn.current = true;
          turnTailscale(true);
        }
        return;
      case "signing-in":
        if (device?.authUrl) openPage(device.authUrl);
        return;
      case "unreachable":
      case "stopped":
        // A page that opened before belongs to the sign-in that stopped.
        if (presses.signIn === "opened") setPresses({ ...presses, signIn: "asked" });
        return turnTailscale(true);
      case "unavailable":
        return openPage(TAILSCALE_DOWNLOAD_URL);
      case "allow":
        return openPermission(TAILSCALE_CONSOLE_DNS_URL);
      case "agree":
        return setPresses({ ...presses, agreed: step.name.split(".")[0] ?? null });
      case "refused":
        return certificate(step.name);
      case "held":
        return again();
    }
  };
  const remove = (id: string) => {
    const at = ids.indexOf(id);
    const moving = { gone: id, next: ids[at + 1] ?? null };
    after.current = moving;
    setProblem(null);
    void send(
      () =>
        browsersApi()
          .remove(id)
          .catch(() => {
            throw new Error(m.devicesBrowserRemoveFailed());
          }),
      (read) => ({ ...read, browsers: read.browsers.filter((browser) => browser.id !== id) }),
      rowAt("", id),
    ).then((made) => {
      if (!made && after.current === moving) after.current = null;
    });
  };
  return (
    <div data-browsers="" style={{ marginBottom: SECTION_GAP }}>
      <SectionLabel>{m.devicesBrowsersLabel()}</SectionLabel>
      <div className="fm-devices-say">{here(m.devicesBrowsersSay())}</div>
      {!view.allowed ? (
        <div className="fm-devices-say" role="status" data-browsers-not-allowed="">
          {m.devicesBrowserNotAllowed()}
        </div>
      ) : (
        <>
          {invite && step && (
            <div ref={panel}>
              <WebAddressPanel
                step={step}
                now={now}
                device={deviceName}
                here={fromAView ? null : { link: invite.here ?? null }}
                account={
                  step.at === "address" && device?.dnsName === new URL(step.link).hostname
                    ? device.account
                    : undefined
                }
                firewall={firewall}
                anyDevice={anyDevice}
                pageOpened={pageOpened}
                renewing={renewing !== null}
                onGo={go}
                onOpenHere={openPage}
                onAgain={again}
                onStop={close}
                onLeave={() => add.current}
              />
            </div>
          )}
          {expired && (
            <div className="fm-devices-panel" data-panel-state="expired" role="status">
              <div style={{ flex: 1, color: "var(--fg-1)" }}>{m.devicesBrowserExpired()}</div>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void make()}>
                {m.settingsDevicesMakeNewOne()}
              </Button>
            </div>
          )}
          <div className="fm-devices-box" data-browsers-list="" ref={list}>
            {view.browsers.length === 0 && !invite && (
              <div className="fm-devices-row fm-devices-none" data-browsers-none="">
                {m.devicesBrowsersNone()}
              </div>
            )}
            {view.browsers.map((browser) => (
              <div className="fm-devices-row" key={browser.id} data-browser-row={browser.id}>
                <span className="fm-devices-dot" data-tone={browser.connected ? "ok" : undefined} />
                <span className="fm-devices-text">
                  <span className="fm-devices-name">{browser.name}</span>
                  <span className="fm-devices-detail">
                    {browser.connected
                      ? browser.tailscaleCaller
                        ? m.devicesBrowserConnectedTailscale({ name: browser.tailscaleCaller })
                        : m.devicesBrowserConnected()
                      : m.devicesBrowserPaired({
                          date: formatDate(browser.pairedAt, { dateStyle: "medium" }),
                        })}
                  </span>
                  <NotificationsLine browser={browser} />
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={m.devicesBrowserRemoveLabel({ browser: browser.name })}
                  tabIndex={browser.id === stop ? 0 : -1}
                  onFocus={() => setStopAt(browser.id)}
                  onKeyDown={(event) => {
                    const next = rowStep(event.key, ids, browser.id);
                    if (next === null) return;
                    event.preventDefault();
                    setStopAt(next);
                    focusRow(next);
                  }}
                  onClick={() => remove(browser.id)}
                >
                  {m.devicesBrowserRemove()}
                </Button>
              </div>
            ))}
            {thisDesktop().inBrowser && <NotificationsHereLine view={view} />}
            {view.browsers.length > 0 && (
              <div
                className="fm-browser-tailscale fm-devices-panel-say"
                data-browser-home-screen=""
              >
                {m.devicesBrowserNotifyHomeScreen()}
              </div>
            )}
            {/* On with no address in the panel, it still stands where it can be turned off. */}
            {anyDevice && anyDevice.state !== "off" && step?.at !== "address" && (
              <AnyDeviceSwitch {...anyDevice} />
            )}
            <div className="fm-devices-foot">
              <button
                type="button"
                ref={add}
                className="fm-connect-chip"
                data-device-add="browser"
                aria-expanded={invite !== null}
                disabled={busy || invite !== null}
                onClick={() => void make()}
              >
                <span>{m.devicesBrowserAdd()}</span>
              </button>
              {busy && <WorkingMark />}
            </div>
          </div>
        </>
      )}
      <SettingError error={allSaid(problem, notMade)} surface="devices" />
    </div>
  );
}

/**
 * A new one-use link, its ten minutes counted here from when it was asked for:
 * a window on another computer has a clock of its own, and against that one a
 * new link could read as run out already.
 */
const makeLink = async (): Promise<BrowserInvite> => {
  const asked = Date.now();
  return { ...(await browsersApi().invite()), expiresAt: asked + BROWSER_LINK_MS };
};

const stopLink = (handle: string) =>
  void browsersApi()
    .stop(handle)
    .catch(() => undefined);

/** Whether cards notify a browser, and when one last showed there: an iPhone can stop showing them and say nothing. */
function NotificationsLine({ browser }: { browser: BrowserView }) {
  const { notifications } = browser;
  if (!notifications) return null;
  const { on, shownAt } = notifications;
  return (
    <span className="fm-devices-detail" data-browser-notifications={on ? "on" : "off"}>
      {!on
        ? m.devicesBrowserNotifyOff()
        : shownAt === undefined
          ? m.devicesBrowserNotifyOn()
          : m.devicesBrowserNotifyShown({
              when: formatDateTime(shownAt, { dateStyle: "medium", timeStyle: "short" }),
            })}
    </span>
  );
}

/**
 * What the browser this window runs in still needs before cards notify it:
 * the press that has it ask the person, or, once they refused it there, the
 * browser's own settings. Nothing once they are on, which its row says.
 */
function NotificationsHereLine({ view }: { view: BrowsersView }) {
  const { here, busy, turnOn } = useNotificationsHere(view);
  if (here !== "ask" && here !== "failed" && here !== "blocked") return null;
  const { say, press } = notifyWords(here);
  if (!press)
    return (
      <div className="fm-browser-tailscale fm-devices-panel-say" data-browser-notify={here}>
        {say}
      </div>
    );
  return (
    <div className="fm-browser-tailscale" data-browser-notify={here}>
      <div className="fm-devices-panel-say" data-tone={here === "failed" ? "warn" : undefined}>
        {say}
      </div>
      <div className="fm-devices-panel-foot">
        <Button variant="secondary" size="sm" {...pendingWhile(busy)} onClick={turnOn}>
          {press}
        </Button>
      </div>
    </div>
  );
}
