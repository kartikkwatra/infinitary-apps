import {
  type AbilityChoice,
  type DeviceAbility,
  GRANT_BOTH,
  grantOf,
  grantOnly,
} from "@shared/deviceAbilities";
import {
  type DeviceAddresses,
  type DeviceRemoveWhen,
  type DeviceView,
  deviceRunsWork,
  isPhone,
  wordedDeviceLabel,
} from "@shared/devices";
import { switches } from "@shared/firstMates";
import * as m from "@shared/i18n/messages.generated";
import { NEARBY_OFF, NEARBY_RENEW_MS, type NearbyMacsView } from "@shared/nearbyMacs";
import type { ComputerDirected } from "@shared/placement";
import {
  allowedRemoteKinds,
  type RemoteKind,
  remoteLimited,
  someRemoteAllowed,
} from "@shared/remoteAccess";
import {
  addressParts,
  parseRemoteLoginAddress,
  type RemoteLoginConfirmQuestion,
  type RemoteLoginLeaveQuestion,
  type RemoteLoginPasswordQuestion,
  type RemoteLoginRefusedAnswer,
  type RemoteLoginUpdateOptions,
  remoteLoginRefusalLines,
} from "@shared/remoteLogin";
import type { DeviceSignIns } from "@shared/signIns";
import type { DeviceTailscale, TailscaleStatus } from "@shared/tailscale";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import "../accounts/connectChips.css";
import { useShellStore } from "../app/store";
import { isView, updateThereWords } from "../devices/viewWords";
import { ControllingTab } from "./ControllingTab";
import { canOf } from "./DevicesLinks";
import { canEditAddress, DevicesTabView } from "./DevicesTabView";
import { FirstMatesSection } from "./FirstMatesSection";
import "./devices.css";
import { useDevicesSave } from "./devicesSave";
import {
  type Busy,
  type CarryAsk,
  joinedNoticeClears,
  type LinkPanel,
  type PackageLineShown,
  type PhoneStep,
  type ReachRefusal,
  reachRefusalAfter,
  reachRefusalOf,
  useAddTry,
  usePanel,
  useSetups,
} from "./devicesState";
import type { DevicePanelMake } from "./devicesWords";
import { SECTION_GAP } from "./settingRows";
import { useManagedPolicyRead } from "./useManagedPolicy";

export { DevicesTabView } from "./DevicesTabView";

/**
 * Settings -> Devices (design skill components/devices/DevicesTab and
 * AddAMac, docs/devices.md): Your devices - this Mac, then each Mac or user
 * added, with when each was last seen, whether a Mac controls this
 * Firstmate now, and what each computer that runs work runs, its sign-ins
 * and its tasks, each with Remove - the link or command that adds one, and
 * where devices find this Mac.
 *
 * A link or a command exists only after the captain's own click, here or on
 * Firstmate's card, and lives in its panel alone: it is held in this
 * window's memory, never saved, so a restart forgets it and the panel is
 * simply gone. A card's button lands here with what to do on arrival
 * (`pendingDeviceArrival`).
 *
 * A Mac added by its address stands in the list while this Mac reaches it
 * and sets it up over Remote Login, and a computer whose Firstmate is
 * updating, or that this Mac is telling where it is now, says so on its row
 * (design skill `components/devices/AddAMac`). Each step is a feed line the
 * core says; the rows follow those steps, in this window's memory alone.
 *
 * A computer out of reach since this Mac's address changed says so, with
 * the way back: a new command for one added by a command (design skill
 * `components/devices/DevicesTab`, "Bringing a computer back").
 *
 * A computer added by its address is reached over this Mac's own SSH, which
 * follows this Mac wherever it listens: its row says where that connection
 * stands - connected using SSH only once its work said hello, connecting
 * while the connection is being made (also right after an operation held it
 * or its work's folder moved), reconnecting while this Mac tries again by
 * itself after a drop, when its work starts or that it
 * could not start, and, when only a person can mend it, why, with Try
 * again - and Change address reaches it somewhere else (design skill
 * `components/devices/DevicesTab`, "Reached over your SSH").
 *
 * A computer connected on another version of Firstmate says so, with
 * Update, which brings it to this Mac's version, or makes the command that
 * does for one too old to update from here.
 *
 * Its parts each have their own file: the words and a row's lines
 * (`devicesWords.ts`), the stores and the props every part reads
 * (`devicesState.ts`), the tab drawn from those props (`DevicesTabView.tsx`),
 * adding a computer (`DevicesAdd.tsx`), a device's row and its questions
 * (`DeviceRow.tsx`), the link panel and the ways (`DevicesLinks.tsx`), and
 * Macs nearby (`../devices/NearbyList.tsx`).
 */

/** The list before it is read: one value, so nothing keyed on the list runs again meanwhile. */
const NO_DEVICES: DeviceView[] = [];

/** One computer's built-in Tailscale: its pushes counted, whether it works, and the status shown. */
type TailscaleRow = {
  pushes: { readonly current: number };
  setTurning: (on: boolean) => void;
  keep: (status: TailscaleStatus) => void;
};

/** The keys a person scrolls a page with, which end the page following a card's add. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/**
 * The tab: the first mate's devices, and on a computer that controls it,
 * which computer and Leave above them (`ControllingTab`, docs/view.md,
 * "Settings on a view"). A first mate there too old to answer its devices
 * to a view says so in their place.
 */
export function DevicesTab() {
  const { policy, failed } = useManagedPolicyRead();
  const remoteOff = policy != null && !someRemoteAllowed(policy.effective);
  // The kinds a list leaves open, named above the devices; none while nothing limits them.
  const remoteAllows =
    policy && remoteLimited(policy.effective) ? allowedRemoteKinds(policy.effective) : undefined;
  const thisMac = useShellStore((s) => s.thisMac);
  // Several first mates kept: Your first mates leads, with Leave on the shown row.
  const several = useShellStore((s) => switches(s.firstMates));
  if (remoteOff) return <HomeDevicesTab remoteOff />;
  if (!isView(thisMac)) {
    return (
      <>
        {/* Another first mate is reached as its window, a kind the list may leave out. */}
        {policy && (!remoteAllows || remoteAllows.includes("computer-windows")) && (
          <FirstMatesSection />
        )}
        <HomeDevicesTab
          policyPending={!policy}
          policyFailed={failed}
          {...(remoteAllows ? { remoteAllows } : {})}
        />
      </>
    );
  }
  return (
    <>
      {several && <FirstMatesSection />}
      <ControllingTab mac={thisMac} rowHidden={several} />
      {!several && <FirstMatesSection addOnly />}
      <div style={{ marginTop: SECTION_GAP }}>
        {thisMac.devicesNeedUpdateThere ? (
          <div className="fm-devices-say" data-devices-wait="">
            {updateThereWords(thisMac)}
          </div>
        ) : (
          <HomeDevicesTab />
        )}
      </div>
    </>
  );
}

/**
 * What an add by its address carries beyond the address: each the captain's own answer.
 * `abilities` is + A computer's form's choice, given only by the form's own Add it and the
 * questions that add asks after; every other add grants both.
 */
type AddWith = { leave?: boolean; confirm?: string; password?: string; abilities?: AbilityChoice };

/** What an add sends of a choice: only one that turned a switch off, so an older home still adds. */
function abilitiesToSend(choice: AbilityChoice | undefined): { abilities?: AbilityChoice } {
  return choice && grantOnly(choice) ? { abilities: choice } : {};
}

/** An expired link's one part left on, which its Make a new one makes again. */
function linkCan(link: string): { can?: DeviceAbility } {
  const can = canOf(link);
  return can ? { can } : {};
}

function HomeDevicesTab({
  remoteOff = false,
  policyPending = false,
  policyFailed = false,
  remoteAllows,
}: {
  remoteOff?: boolean;
  policyPending?: boolean;
  policyFailed?: boolean;
  remoteAllows?: readonly RemoteKind[];
}) {
  const thisMac = useShellStore((s) => s.thisMac);
  const fromView = isView(thisMac);
  const [joinedUbuntuUpdate, setJoinedUbuntuUpdate] = useState(false);
  const [homeTakesPackagePassword, setHomeTakesPackagePassword] = useState(false);
  useEffect(() => {
    if (!fromView) return;
    let live = true;
    void window.infinitary.app
      .healthcheck()
      .then((home) => {
        if (!live) return;
        setJoinedUbuntuUpdate(home.changes?.includes("joined-ubuntu-update") ?? false);
        setHomeTakesPackagePassword(home.changes?.includes("package-install-order") ?? false);
      })
      .catch(() => {});
    return () => {
      live = false;
      setJoinedUbuntuUpdate(false);
      setHomeTakesPackagePassword(false);
    };
  }, [fromView]);
  const canUpdateByPackageAddress = !fromView || joinedUbuntuUpdate;
  // An older home's update options are strict: it is never sent `connection`.
  const canSendPackagePassword = !fromView || homeTakesPackagePassword;
  const {
    value,
    saved,
    apply: applyDevices,
    refresh: readDevices,
    edits,
  } = useDevicesSave(fromView ? thisMac.deviceId : undefined);
  const devices = value ?? NO_DEVICES;
  const devicesNow = useRef(devices);
  devicesNow.current = devices;
  const [signIns, setSignIns] = useState<DeviceSignIns[]>([]);
  const [addresses, setAddresses] = useState<DeviceAddresses | null>(null);
  const [tailscale, setTailscale] = useState<TailscaleStatus | null>(null);
  const [tailscaleBusy, setTailscaleBusy] = useState(false);
  const [deviceTailscales, setDeviceTailscales] = useState<Record<string, DeviceTailscale>>({});
  const [deviceTailscaleBusy, setDeviceTailscaleBusy] = useState<Record<string, boolean>>({});
  const deviceTailscalePushes = useRef(0);
  // A list read applies only when no device list was pushed while it was out: that push is newer.
  const devicesPushes = useRef(0);
  const tailscalePushes = useRef(0);
  const homeTailscale = useRef<TailscaleRow>({
    pushes: tailscalePushes,
    setTurning: setTailscaleBusy,
    keep: setTailscale,
  }).current;
  const deviceTailscale = (deviceId: string): TailscaleRow => ({
    pushes: deviceTailscalePushes,
    setTurning: (on) => setDeviceTailscaleBusy((prev) => ({ ...prev, [deviceId]: on })),
    keep: (status) =>
      setDeviceTailscales((prev) => ({ ...prev, [deviceId]: { deviceId, status } })),
  });
  const [removing, setRemoving] = useState<string | null>(null);
  // A card's button that arrived to turn a switch off: its question opens on that row.
  const [abilityAsk, setAbilityAsk] = useState<{ deviceId: string; ability: DeviceAbility } | null>(
    null,
  );
  const [carrying, setCarrying] = useState<CarryAsk | null>(null);
  const [changing, setChanging] = useState<string | null>(null);
  const [askingAddress, setAskingAddress] = useState(false);
  const [packageUpdate, showPackageUpdate] = useState<DeviceView | null>(null);
  // Async card lookups and list pushes need the owner before React renders it.
  const packageUpdateOwner = useRef<DeviceView | null>(null);
  const setPackageUpdate = useCallback((worker: DeviceView | null) => {
    packageUpdateOwner.current = worker;
    showPackageUpdate(worker);
  }, []);
  /** The address in By its address, kept across a refusal so it is not retyped. */
  const [addressDraft, setAddressDraft] = useState("");
  /** The port beside it, empty for SSH's own; kept the same way. */
  const [portDraft, setPortDraft] = useState("");
  const keepTyped = useCallback((address: string) => {
    const parts = addressParts(address);
    setAddressDraft(parts.address);
    setPortDraft(parts.port);
  }, []);
  const [addressRefusal, setAddressRefusal] = useState<readonly string[] | null>(null);
  /** A card's Add it, by its address: the page brings its row, then its result, into view. */
  const [reveal, setReveal] = useState<string | null>(null);
  /** Macs nearby with Remote Login on, looked for while By its address is open. */
  const [nearby, setNearby] = useState<NearbyMacsView>(NEARBY_OFF);
  /** How many pushes of Macs nearby this tab has heard, so an ask's older answer never covers a newer push. */
  const nearbyPushes = useRef(0);
  const [leaving, setLeaving] = useState<RemoteLoginLeaveQuestion | null>(null);
  /** The check line, shown before anything is sent. */
  const [confirming, setConfirming] = useState<RemoteLoginConfirmQuestion | null>(null);
  /** That user's password, asked once; the field itself keeps what is typed. */
  const [passwording, setPasswording] = useState<RemoteLoginPasswordQuestion | null>(null);
  // The worker update's own questions, apart from an add's or another update's,
  // so neither flow's answer overwrites or cancels the other's.
  const [workerConfirming, setWorkerConfirming] = useState<RemoteLoginConfirmQuestion | null>(null);
  const [workerPasswording, setWorkerPasswording] = useState<RemoteLoginPasswordQuestion | null>(
    null,
  );
  // Its own address form too: open, field, port, refusal and try count, so an
  // add or another update never cancels, overwrites or outdates it.
  const [workerAsking, setWorkerAsking] = useState(false);
  const [workerDraft, setWorkerDraft] = useState("");
  const [workerPort, setWorkerPort] = useState("");
  const [workerRefusal, setWorkerRefusal] = useState<readonly string[] | null>(null);
  const [workerLine, setWorkerLine] = useState<PackageLineShown | null>(null);
  const workerTry = useRef(0);
  const keepWorkerTyped = useCallback((address: string) => {
    const parts = addressParts(address);
    setWorkerDraft(parts.address);
    setWorkerPort(parts.port);
  }, []);
  const [busy, setBusy] = useState<Busy>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The "could not reach" refusal in `problem`, with what it was about: that line goes when the computer answers again. */
  const [problemAbout, setProblemAbout] = useState<ReachRefusal | null>(null);
  /** Each row press only the home can judge, while it does: its act and the device's id. */
  const [working, setWorking] = useState<readonly string[]>([]);
  const during = useCallback(async (press: string, run: () => Promise<void>) => {
    setProblem(null);
    setWorking((all) => [...all, press]);
    try {
      await run();
    } finally {
      setWorking((all) => all.filter((_, at) => at !== all.indexOf(press)));
    }
  }, []);
  const [now, setNow] = useState(() => Date.now());
  const [directions, setDirections] = useState<ComputerDirected[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each tick reads again, so a line that held only for a quarter hour goes.
  useEffect(() => {
    void window.infinitary.devices.directions().then(setDirections, () => undefined);
  }, [now]);
  const { panel, show, clear } = usePanel();
  // The joined note says "no sign-ins yet" until that Mac has one, even if the
  // sign-in event was missed while this tab was closed.
  useEffect(() => {
    if (joinedNoticeClears(panel, signIns)) clear();
  }, [panel, signIns, clear]);
  const { adding, updating: clicked, following, moving, updateCopy } = useSetups();
  // An update this Mac started by itself reads in its row as one clicked here does.
  const updating = following.length > 0 ? [...clicked, ...following] : clicked;
  useEffect(() => useSetups.getState().follow(), []);
  const arrival = useShellStore((s) => s.pendingDeviceArrival);
  const [selected, setSelected] = useState<string | null>(null);
  const cancelAddress = useCallback(() => {
    // A Cancel during a try ignores that try's result, so it does not reopen the aside.
    useAddTry.getState().ignore();
    setAskingAddress(false);
    setAddressRefusal(null);
    setConfirming(null);
    setPasswording(null);
  }, []);
  /** Ends the worker's update flow alone; an add's questions are its own to cancel. */
  const cancelWorkerUpdate = useCallback(() => {
    workerTry.current += 1;
    setWorkerAsking(false);
    setWorkerRefusal(null);
    setWorkerLine(null);
    setWorkerConfirming(null);
    setWorkerPasswording(null);
    setPackageUpdate(null);
  }, [setPackageUpdate]);

  // A row only pressed away keeps its questions and its place until the home says it is gone.
  useEffect(() => {
    if (!saved) return;
    const hasDevice = (id: string | null) => saved.some((device) => device.id === id);
    if (packageUpdateOwner.current && !hasDevice(packageUpdateOwner.current.id))
      cancelWorkerUpdate();
    setSelected((id) => (hasDevice(id) ? id : null));
    setRemoving((id) => (hasDevice(id) ? id : null));
    setChanging((id) =>
      saved.some((device) => device.id === id && canEditAddress(device)) ? id : null,
    );
  }, [saved, cancelWorkerUpdate]);

  useEffect(() => {
    if (!problemAbout || !saved) return;
    if (!reachRefusalAfter(problemAbout, saved)) return;
    setProblem((line) => (line === problemAbout.line ? null : line));
    setProblemAbout(null);
  }, [problemAbout, saved]);

  /** A refusal of an update or an address change, answered as data so a reach refusal is told from the rest. */
  const refused = useCallback(
    (deviceId: string, answer: RemoteLoginRefusedAnswer, address?: string) => {
      setProblem(answer.lines.join("\n"));
      setProblemAbout(reachRefusalOf(answer, deviceId, Date.now(), address));
    },
    [],
  );

  // A refused read leaves this computer's row out of the list, so it stands alone until one answers.
  const [listUnread, setListUnread] = useState(false);
  const refresh = useCallback(() => {
    void readDevices(true).then(
      () => setListUnread(false),
      () => setListUnread(true),
    );
  }, [readDevices]);

  useEffect(() => {
    refresh();
    void window.infinitary.devices.addresses().then(setAddresses, () => undefined);
    const initialTailscalePushes = tailscalePushes.current;
    void window.infinitary.devices.tailscale().then(
      (status) => {
        if (tailscalePushes.current === initialTailscalePushes) setTailscale(status);
      },
      () => undefined,
    );
    const initialDeviceTailscalePushes = deviceTailscalePushes.current;
    void window.infinitary.devices.tailscaleDevices?.().then(
      (list) => {
        if (deviceTailscalePushes.current === initialDeviceTailscalePushes) {
          setDeviceTailscales(Object.fromEntries(list.map((entry) => [entry.deviceId, entry])));
        }
      },
      () => undefined,
    );
    void window.infinitary.devices.signIns().then(setSignIns, () => undefined);
    const offDevices = window.infinitary.devices.onDevices((next) => {
      devicesPushes.current += 1;
      applyDevices(next);
    });
    // This Mac's network moves while the tab is open, and the row follows.
    const offAddresses = window.infinitary.devices.onAddresses(setAddresses);
    const offTailscale = window.infinitary.devices.onTailscale((status) => {
      tailscalePushes.current += 1;
      setTailscale(status);
    });
    const offDeviceTailscales = window.infinitary.devices.onTailscaleDevices?.((list) => {
      deviceTailscalePushes.current += 1;
      setDeviceTailscales(Object.fromEntries(list.map((entry) => [entry.deviceId, entry])));
    });
    const offSignIns = window.infinitary.devices.onSignIns(setSignIns);
    const offNearby = window.infinitary.devices.onNearby((view) => {
      nearbyPushes.current += 1;
      setNearby(view);
    });
    return () => {
      offDevices();
      offAddresses();
      offTailscale();
      offDeviceTailscales?.();
      offSignIns();
      offNearby();
    };
  }, [refresh, applyDevices]);

  // Macs nearby (docs/devices.md, "Macs nearby"): looked for while By its
  // address is open, asked again inside the core's minute, and stopped
  // once it closes. Only once the home said it adds a computer by its
  // address: never while that is unread, nor on a Windows home.
  const addsByAddress = addresses !== null && addresses.addsByAddress !== false;
  useEffect(() => {
    if (!askingAddress || !addsByAddress) return;
    let open = true;
    const ask = () => {
      const pushes = nearbyPushes.current;
      void window.infinitary.devices.nearby(true).then(
        (view) => {
          // Every change is pushed in order, so once a push arrives after asking, the pushes carry this answer or newer.
          if (open && nearbyPushes.current === pushes) setNearby(view);
        },
        () => undefined,
      );
    };
    ask();
    const renew = setInterval(ask, NEARBY_RENEW_MS);
    return () => {
      open = false;
      clearInterval(renew);
      setNearby(NEARBY_OFF);
      void window.infinitary.devices.nearby(false).catch(() => undefined);
    };
  }, [askingAddress, addsByAddress]);

  // The countdown ticks while a link is open; the seen times each minute.
  useEffect(() => {
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), panel?.state === "open" ? 1000 : 60_000);
    return () => clearInterval(tick);
  }, [panel]);

  // What the add form allows the computer it adds (docs/devices.md, "Choosing what it can do").
  // Only the form's own buttons pass it, so a card's or a row's link or add never takes up a
  // choice left from an earlier form; an add by its address keeps it for the questions it asks.
  const [addAbilities, setAddAbilities] = useState<AbilityChoice>(GRANT_BOTH);
  const addAbilitiesNow = useRef(addAbilities);
  addAbilitiesNow.current = addAbilities;
  const addGrants = useRef(new Map<string, AbilityChoice | undefined>());

  const make = useCallback(
    async (what: DevicePanelMake, copy = false, abilities?: AbilityChoice) => {
      setProblem(null);
      setBusy("link");
      try {
        // One link or command in the panel at a time: a new one closes the one it replaces.
        const open = usePanel.getState().panel;
        if (open?.state === "open") await window.infinitary.devices.stop(open.invite.id);
        const invite = await window.infinitary.devices.invite(
          what === "phone"
            ? { kind: "mac", phone: true }
            : what === "link"
              ? { kind: "mac", ...abilitiesToSend(abilities) }
              : what === "command"
                ? { kind: "mac", command: "another-mac", ...abilitiesToSend(abilities) }
                : { kind: "work", command: "another-user" },
        );
        if (copy) {
          try {
            await navigator.clipboard.writeText(invite.command?.text ?? invite.link);
          } catch {
            // The panel still holds it, so the person can copy it there.
          }
        }
        show(invite, what, copy);
      } catch (caught) {
        setProblem(caught instanceof Error ? caught.message : m.settingsDevicesMakeFailed());
      } finally {
        setBusy(null);
      }
    },
    [show],
  );

  // The phone panel's steps (components/devices/PhoneView): joining makes
  // the link; going back to getting the app stops the link it showed, so a
  // later join starts a fresh clock.
  const phoneStep = useCallback(
    async (step: PhoneStep) => {
      if (step === "join") return make("phone");
      const open = usePanel.getState().panel;
      usePanel.getState().showApp();
      if (open?.state === "open")
        await window.infinitary.devices.stop(open.invite.id).catch(() => {});
    },
    [make],
  );

  // Off the list, or waiting for it to be back, is this list's own to draw; bringing its work
  // here first is the home's, which says each step on the row.
  const remove = useCallback(
    async (
      deviceId: string,
      when?: DeviceRemoveWhen,
      device = devicesNow.current.find((entry) => entry.id === deviceId),
    ) => {
      setProblem(null);
      setRemoving(null);
      try {
        if (device && !deviceRunsWork(device.kind)) await edits.drop(deviceId);
        else if (when === "when-back") await edits.removeWhenBack(deviceId);
        else
          await during(`remove:${deviceId}`, async () => {
            await window.infinitary.devices.remove(deviceId, when).finally(refresh);
          });
      } catch (caught) {
        setProblem(caught instanceof Error ? caught.message : m.settingsDevicesRemoveFailed());
      }
    },
    [edits, during, refresh],
  );

  // Carry its tasks on (docs/devices.md, "Joined again"): the tasks that
  // stayed, if any, are said with why; the rows follow the rest.
  const carry = useCallback(
    async (from: string, to: string) => {
      setCarrying(null);
      await during(`carry:${from}`, async () => {
        try {
          const answer = await window.infinitary.devices.carryOn(from, to);
          if (answer.stayed.length > 0) setProblem(answer.stayed.join("\n"));
        } catch (caught) {
          setProblem(caught instanceof Error ? caught.message : m.settingsDevicesCarryFailed());
        }
      });
      refresh();
    },
    [during, refresh],
  );

  // Adding a Mac by its address: the row follows each step from the press
  // on. A refusal keeps the address in the field and says its two lines in
  // that aside. Try again is the captain's own click. A Mac whose user runs
  // another Firstmate's work asks once; `leave` is the yes. A Mac that did
  // not let the captain's key in asks for that user's password, which goes
  // on this one call and is kept nowhere here. The answer is kept with the
  // try (`useAddTry`), so it lands in this tab even when it opened again.
  const addAt = useCallback(async (typed: string, with_: AddWith = {}) => {
    const { leave, confirm, password, abilities } = with_;
    const address = parseRemoteLoginAddress(typed) ?? typed;
    addGrants.current.set(address, abilities);
    setProblem(null);
    setChanging(null);
    setLeaving(null);
    setConfirming(null);
    setPasswording(null);
    const setups = useSetups.getState();
    // Another press for an add under way waits for that add's answer: the
    // home is never asked twice, so it never says it is under way already.
    if (setups.adding.some((mac) => mac.address === address)) return;
    const mine = useAddTry.getState().start(address);
    setAddressRefusal(null);
    // The row says what is under way at once: checking the key that computer
    // answers with; reaching it with a key once the captain said this is the
    // computer, the call that carries `confirm`; or letting Firstmate's own
    // key in, the call that carries the password.
    setups.addFrom(address, password ? "letting-in" : confirm ? "reaching" : "checking");
    try {
      const answer = await window.infinitary.devices.add(address, {
        ...(leave ? { leave: true as const } : {}),
        ...(confirm ? { confirm } : {}),
        ...(password ? { password } : {}),
        ...abilitiesToSend(abilities),
      });
      useAddTry.getState().settle(mine, { address, answer });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : m.settingsDevicesAddFailed();
      const lines = remoteLoginRefusalLines(message);
      useAddTry.getState().settle(mine, {
        address,
        lines: lines.length > 0 ? lines : [m.settingsDevicesAddFailed()],
      });
    } finally {
      useSetups.getState().addDone(address);
    }
  }, []);

  // A question an add by its address asks carries that add's own choice on.
  const sameAdd = useCallback(
    (typed: string): AddWith => ({
      abilities: addGrants.current.get(parseRemoteLoginAddress(typed) ?? typed),
    }),
    [],
  );

  // An add's answer, shown where it was pressed: before the next paint, so
  // the aside never shows the add ended with nothing in its place.
  const outcome = useAddTry((s) => s.outcome);
  useLayoutEffect(() => {
    if (!outcome) return;
    useAddTry.getState().shown();
    const { address } = outcome;
    if ("lines" in outcome) {
      keepTyped(address);
      setAddressRefusal(outcome.lines);
      setAskingAddress(true);
      return;
    }
    const { answer } = outcome;
    if ("asks" in answer && answer.asks === "confirm") {
      keepTyped(address);
      setAskingAddress(false);
      setConfirming(answer);
      return;
    }
    if ("asks" in answer && answer.asks === "password") {
      keepTyped(address);
      setAskingAddress(false);
      setPasswording(answer);
      return;
    }
    if ("asks" in answer) {
      setAskingAddress(false);
      setLeaving(answer);
      return;
    }
    setAskingAddress(false);
    setAddressDraft("");
    setPortDraft("");
    setAddressRefusal(null);
  }, [outcome, keepTyped]);

  // After a card's Add it, the page scrolls to its row while it is under
  // way, then to the question or refusal it ended with.
  const revealUnderWay = reveal !== null && adding.some((mac) => mac.address === reveal);
  useEffect(() => {
    if (!reveal) return;
    const underWay = revealUnderWay;
    const target = document.querySelector<HTMLElement>(
      underWay
        ? `[data-device-adding="${CSS.escape(reveal)}"]`
        : "[data-device-confirm-question], [data-device-password-question], [data-device-leave-question], [data-device-address-question]",
    );
    // The row sits mid-window, clear of anything along the window's edge.
    const bring = () => target?.scrollIntoView({ block: underWay ? "center" : "nearest" });
    bring();
    if (!underWay) {
      if (!outcome) setReveal(null);
      return;
    }
    // The tab may still be drawing what it read, such as this computer's
    // address above the row, which moves the row on after it was brought in.
    // The person's own scrolling ends that.
    const tab = document.querySelector("[data-devices]");
    if (!tab) return;
    const watch = new ResizeObserver(bring);
    watch.observe(tab);
    const stop = () => watch.disconnect();
    const stopOnKey = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) stop();
    };
    window.addEventListener("wheel", stop, { passive: true });
    window.addEventListener("touchmove", stop, { passive: true });
    window.addEventListener("keydown", stopOnKey);
    return () => {
      stop();
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchmove", stop);
      window.removeEventListener("keydown", stopOnKey);
    };
  }, [reveal, revealUnderWay, outcome]);

  const update = useCallback(
    async (deviceId: string, options: RemoteLoginUpdateOptions = {}, worker?: DeviceView) => {
      setProblem(null);
      // Only the worker's package flow carries an address or a worker; an
      // ordinary update keeps its question in the aside.
      const workerFlow = options.address !== undefined || worker !== undefined;
      if (workerFlow) {
        setWorkerPasswording(null);
        setWorkerConfirming(null);
      } else setPasswording((asked) => (asked?.deviceId === deviceId ? null : asked));
      if (options.address) setWorkerAsking(false);
      const setups = useSetups.getState();
      if (setups.updating.includes(deviceId)) return;
      const mine = workerFlow ? ++workerTry.current : undefined;
      if (worker) {
        setSelected(deviceId);
        setPackageUpdate(worker);
        setLeaving(null);
        setWorkerAsking(false);
      }
      setups.updateFrom(deviceId);
      try {
        const answer = await window.infinitary.devices.update(deviceId, options);
        if (mine !== undefined && mine !== workerTry.current) return;
        if ("refused" in answer) {
          // An install or restart that may already have run keeps its warning,
          // with no form to try again.
          if (options.address && !answer.uncertain) {
            keepWorkerTyped(options.address);
            setWorkerRefusal(answer.lines);
            setWorkerAsking(true);
          } else {
            if (workerFlow) setPackageUpdate(null);
            refused(deviceId, answer);
          }
          return;
        }
        if ("asks" in answer && answer.asks === "package-address" && worker) {
          setLeaving(null);
          setWorkerConfirming(null);
          setWorkerPasswording(null);
          setWorkerRefusal(answer.lines?.length ? answer.lines : null);
          setWorkerLine(
            answer.line
              ? { line: answer.line, ...(answer.lineUbuntu ? { ubuntu: true } : {}) }
              : null,
          );
          keepWorkerTyped(answer.address ?? "");
          setPackageUpdate(worker);
          setWorkerAsking(true);
          return;
        }
        if ("asks" in answer && answer.asks === "confirm") {
          if (worker) {
            setPackageUpdate(worker);
            setWorkerAsking(false);
          }
          if (workerFlow) {
            keepWorkerTyped(answer.address);
            setWorkerConfirming(answer);
          } else {
            keepTyped(answer.address);
            setConfirming(answer);
          }
          return;
        }
        if ("asks" in answer && answer.asks === "password") {
          if (worker) {
            setPackageUpdate(worker);
            setWorkerAsking(false);
          }
          if (workerFlow) setWorkerPasswording(answer);
          else setPasswording(answer);
          return;
        }
        if (options.address || worker) setPackageUpdate(null);
      } catch (caught) {
        if (mine !== undefined && mine !== workerTry.current) return;
        const words = caught instanceof Error ? caught.message : m.settingsDevicesUpdateFailed();
        if (options.address) {
          keepWorkerTyped(options.address);
          setWorkerRefusal([words]);
          setWorkerAsking(true);
        } else {
          if (worker) setPackageUpdate(null);
          setProblem(words);
        }
      } finally {
        useSetups.getState().updateDone(deviceId);
      }
    },
    [keepTyped, keepWorkerTyped, refused, setPackageUpdate],
  );

  // Try again: this Mac's own SSH connection to it, tried once now.
  const tryAgain = useCallback(
    (deviceId: string) =>
      during(`try:${deviceId}`, async () => {
        try {
          await window.infinitary.devices.tryAgain(deviceId);
        } catch (caught) {
          setProblem(caught instanceof Error ? caught.message : m.settingsDevicesTryAgainFailed());
        }
      }),
    [during],
  );
  /**
   * + A computer: its address form, empty, with the caret in the field
   * (captain's pick on INF-4926). During an add by its address the form
   * holds that address instead and waits for that add's answer.
   */
  const openAddressForm = useCallback(() => {
    const underWay = useAddTry.getState().adopt();
    setAddressRefusal(null);
    setLeaving(null);
    setConfirming(null);
    setPasswording(null);
    cancelWorkerUpdate();
    if (underWay) keepTyped(underWay);
    else {
      setAddressDraft("");
      setPortDraft("");
      setAddAbilities(GRANT_BOTH);
    }
    setAskingAddress(true);
  }, [cancelWorkerUpdate, keepTyped]);

  // Fix it: the Mac's window checks its work again, and its row says what it found.
  const fixWork = useCallback(
    (deviceId: string) =>
      during(`fix:${deviceId}`, async () => {
        try {
          await window.infinitary.devices.fixWork(deviceId);
        } catch (caught) {
          setProblem(caught instanceof Error ? caught.message : m.settingsDevicesTryAgainFailed());
        }
      }),
    [during],
  );

  // Update app: the app open there gets this computer's version, and its row says each step.
  const updateApp = useCallback(
    (deviceId: string) =>
      during(`app:${deviceId}`, async () => {
        try {
          await window.infinitary.devices.updateApp(deviceId);
        } catch (caught) {
          setProblem(caught instanceof Error ? caught.message : m.settingsDevicesTryAgainFailed());
        }
      }),
    [during],
  );

  // Restart Infinitary (docs/devices.md, "Restarting"): its row reads restarting from the core's
  // list while it runs; a refusal's two lines stand where any other refusal here does.
  const restart = useCallback(
    async (deviceId: string) => {
      const device = devicesNow.current.find((entry) => entry.id === deviceId);
      await during(`restart:${deviceId}`, async () => {
        try {
          const answer = await window.infinitary.devices.restart(deviceId);
          if ("refused" in answer) setProblem(answer.lines.join(" "));
        } catch (caught) {
          setProblem(
            caught instanceof Error
              ? caught.message
              : m.devicesRestartFailed({ device: device ? wordedDeviceLabel(device) : deviceId }),
          );
        }
      });
      refresh();
    },
    [during, refresh],
  );

  // Update later: the update waiting on its crew's work goes, and the list says so once it has.
  const updateLater = useCallback(
    async (deviceId: string) => {
      await during(`later:${deviceId}`, async () => {
        try {
          await window.infinitary.devices.updateLater(deviceId);
        } catch (caught) {
          setProblem(caught instanceof Error ? caught.message : m.devicesUpdateLaterFailed());
        }
      });
      refresh();
    },
    [during, refresh],
  );

  const changeAddress = useCallback(
    async (deviceId: string, address: string) => {
      setProblem(null);
      setChanging(null);
      const setups = useSetups.getState();
      if (setups.moving.some((each) => each.deviceId === deviceId)) return;
      setups.moveFrom({ deviceId, address });
      try {
        const answer = await window.infinitary.devices.changeAddress(deviceId, address);
        if ("refused" in answer) refused(deviceId, answer, address);
      } catch (caught) {
        setProblem(
          caught instanceof Error ? caught.message : m.settingsDevicesChangeAddressFailed(),
        );
      } finally {
        useSetups.getState().moveDone(deviceId);
      }
    },
    [refused],
  );

  const keep = useCallback(
    async (deviceId: string) => {
      setProblem(null);
      try {
        await edits.keep(deviceId);
      } catch (caught) {
        setProblem(caught instanceof Error ? caught.message : m.settingsDevicesKeepFailed());
      }
    },
    [edits],
  );

  // Built-in Tailscale is the asked computer's own to turn: its row works until that computer
  // answers, and a status pushed meanwhile is newer than the answer.
  const askTailscale = useCallback(
    async (ask: () => Promise<TailscaleStatus>, row: TailscaleRow) => {
      const before = row.pushes.current;
      setProblem(null);
      row.setTurning(true);
      try {
        const status = await ask();
        if (row.pushes.current === before) row.keep(status);
      } catch (caught) {
        setProblem(caught instanceof Error ? caught.message : m.settingsSaveFailed());
      } finally {
        row.setTurning(false);
      }
    },
    [],
  );

  const beginUpdate = useCallback(
    (device: DeviceView) => {
      // Another user here already runs this computer’s installed app.
      const runsThisApp = device.onThisMac === true && device.user !== undefined;
      if (device.otherVersion?.updateBy === "command")
        void make(runsThisApp ? "user-command" : "command");
      else if (
        canUpdateByPackageAddress &&
        device.system === "linux" &&
        !device.remoteLogin &&
        !runsThisApp
      )
        void update(
          device.id,
          { packageFallback: true, ...(canSendPackagePassword ? { connection: true } : {}) },
          device,
        );
      else void update(device.id);
    },
    [canSendPackagePassword, canUpdateByPackageAddress, make, update],
  );

  // A card's button lands here with what to do: make a link or a command,
  // add a Mac at an address, update Firstmate on one, or remove a device.
  // The click was the captain's own; this only carries it out - but a
  // computer out of reach asks how first.
  useEffect(() => {
    if (policyPending || !arrival || packageUpdate || packageUpdateOwner.current) return;
    let active = true;
    // Consume only this arrival, and only when its action can run.
    const takeArrival = () => {
      const shell = useShellStore.getState();
      if (!active || packageUpdateOwner.current || shell.pendingDeviceArrival !== arrival)
        return false;
      shell.clearPendingDeviceArrival();
      return true;
    };
    if (remoteOff) {
      if (takeArrival()) setProblem(m.settingsPolicyRemoteOff());
      return;
    }
    if ("tailscale" in arrival) {
      if (takeArrival())
        void askTailscale(
          () => window.infinitary.devices.setTailscale(arrival.tailscale),
          homeTailscale,
        );
      return;
    }
    if ("make" in arrival && arrival.make !== "phone") {
      if (takeArrival()) void make(arrival.make);
      return;
    }
    if ("add" in arrival) {
      if (!takeArrival()) return;
      setReveal(parseRemoteLoginAddress(arrival.add) ?? arrival.add);
      void addAt(arrival.add);
      return;
    }
    if ("addressForm" in arrival) {
      if (!takeArrival()) return;
      openAddressForm();
      // The first mate's card asked for a computer that only takes work or only controls.
      if (arrival.can) setAddAbilities(grantOf(arrival.can));
      return;
    }
    if ("ability" in arrival) {
      if (!takeArrival()) return;
      const { deviceId, ability, on } = arrival.ability;
      setSelected(deviceId);
      // Turning on asks nothing; turning off opens the row's question, and only its click turns it.
      if (on)
        edits
          .setAbility(deviceId, ability, true)
          .catch((caught: unknown) =>
            setProblem(caught instanceof Error ? caught.message : m.settingsSaveFailed()),
          );
      else setAbilityAsk({ deviceId, ability });
      return;
    }
    if ("update" in arrival) {
      void window.infinitary.devices.list().then(
        (listed) => {
          if (!takeArrival()) return;
          setSelected(arrival.update);
          const worker = listed.find((device) => device.id === arrival.update);
          if (worker) beginUpdate(worker);
          else void update(arrival.update);
        },
        () => {
          if (!takeArrival()) return;
          setSelected(arrival.update);
          void update(arrival.update);
        },
      );
    } else if ("make" in arrival) {
      // The phone card follows + A phone's rule: a first phone gets the app
      // before its link exists.
      void window.infinitary.devices.list().then(
        (listed) => {
          if (takeArrival()) void phoneStep(listed.some(isPhone) ? "join" : "app");
        },
        () => {
          if (takeArrival()) void phoneStep("app");
        },
      );
    } else {
      const gone = arrival.remove;
      const pushes = devicesPushes.current;
      void window.infinitary.devices.list().then(
        (listed) => {
          if (!takeArrival()) return;
          if (devicesPushes.current === pushes) applyDevices(listed);
          const device = listed.find((entry) => entry.id === gone);
          setSelected(device?.id ?? null);
          if (device && deviceRunsWork(device.kind) && !device.inReach) setRemoving(device.id);
          else void remove(gone, undefined, device);
        },
        () => {
          takeArrival();
        },
      );
    }
    return () => {
      active = false;
    };
  }, [
    arrival,
    remoteOff,
    policyPending,
    make,
    phoneStep,
    remove,
    addAt,
    openAddressForm,
    beginUpdate,
    update,
    edits,
    askTailscale,
    homeTailscale,
    applyDevices,
    packageUpdate,
  ]);

  // A computer a card or a panel named (`settingsItem`): its row is chosen,
  // and every control there stays the captain's own.
  const itemArrival = useShellStore((s) =>
    s.settingsItem?.section === "devices" ? s.settingsItem.item : null,
  );
  useEffect(() => {
    if (itemArrival === null || devices.length === 0) return;
    useShellStore.getState().clearSettingsItem();
    if (devices.some((device) => device.id === itemArrival)) setSelected(itemArrival);
  }, [itemArrival, devices]);

  const stop = async () => {
    const open = usePanel.getState().panel;
    clear();
    if (open?.state === "open")
      await window.infinitary.devices.stop(open.invite.id).catch(() => {});
  };

  // A link past its thirty minutes reads as expired, whether or not the tab
  // was open when it ran out.
  const shown: LinkPanel | null =
    panel?.state === "open" && panel.invite.expiresAt <= now
      ? { state: "expired", make: panel.make, ...linkCan(panel.invite.link) }
      : panel;

  return (
    <DevicesTabView
      remoteOff={remoteOff || policyPending}
      {...(remoteAllows ? { remoteAllows } : {})}
      policyPending={policyPending}
      policyFailed={policyFailed}
      selection={selected}
      onSelect={setSelected}
      devices={devices}
      directions={directions}
      signIns={signIns}
      addresses={addresses}
      panel={shown}
      now={now}
      removing={removing}
      abilityAsk={abilityAsk}
      onAbilityAsked={() => setAbilityAsk(null)}
      carrying={carrying}
      changing={changing}
      moving={moving}
      askingAddress={askingAddress}
      packageUpdate={packageUpdate ?? undefined}
      nearby={nearby}
      confirming={confirming}
      passwording={passwording}
      workerConfirming={workerConfirming}
      workerPasswording={workerPasswording}
      workerAskingAddress={workerAsking}
      workerAddressDraft={workerDraft}
      workerPortDraft={workerPort}
      workerAddressRefusal={workerRefusal}
      workerLine={workerLine}
      onWorkerAddressDraft={setWorkerDraft}
      onWorkerPortDraft={setWorkerPort}
      onCancelWorkerUpdate={cancelWorkerUpdate}
      leaving={leaving}
      adding={adding}
      updating={updating}
      updateCopy={updateCopy}
      busy={busy}
      working={working}
      savedDevices={saved ?? NO_DEVICES}
      edits={edits}
      problem={problem}
      onAddMac={openAddressForm}
      addressDraft={addressDraft}
      portDraft={portDraft}
      addressRefusal={addressRefusal}
      onAddressDraft={setAddressDraft}
      onPortDraft={setPortDraft}
      onCancelAddress={cancelAddress}
      addAbilities={addAbilities}
      onAddAbilities={setAddAbilities}
      onAddAt={(address) => {
        if (packageUpdate) void update(packageUpdate.id, { address });
        else void addAt(address, { abilities: addAbilitiesNow.current });
      }}
      onConfirm={(question) => {
        // Each reply goes to the flow that asked it.
        if (packageUpdate && question === workerConfirming)
          void update(packageUpdate.id, { address: question.address, confirm: question.line });
        else void addAt(question.address, { confirm: question.line, ...sameAdd(question.address) });
      }}
      onCancelConfirm={() => {
        useAddTry.getState().ignore();
        setConfirming(null);
        setAskingAddress(true);
      }}
      onPassword={(question, password) => {
        if (packageUpdate && question === workerPasswording && question.connection)
          void update(
            packageUpdate.id,
            {
              password,
              packageFallback: true,
              connection: true,
            },
            packageUpdate,
          );
        else if (packageUpdate && question === workerPasswording)
          void update(packageUpdate.id, { password, address: question.address });
        else if (question.for === "update" && question.deviceId)
          void update(question.deviceId, { password });
        else void addAt(question.address, { password, ...sameAdd(question.address) });
      }}
      onCancelPassword={() => {
        useAddTry.getState().ignore();
        const updating = passwording?.for === "update";
        setPasswording(null);
        if (!updating && !packageUpdate) setAskingAddress(true);
      }}
      onLeaveAndAdd={(address) => void addAt(address, { leave: true, ...sameAdd(address) })}
      onCancelLeave={() => setLeaving(null)}
      onMake={(what, abilities) => void make(what, false, abilities)}
      onPhoneStep={(step) => void phoneStep(step)}
      onStop={() => void stop()}
      onDone={clear}
      onAskRemove={setRemoving}
      onUpdate={beginUpdate}
      onRemove={(id, when) => void remove(id, when)}
      onKeep={(id) => void keep(id)}
      onAskCarry={setCarrying}
      onCarry={(from, to) => void carry(from, to)}
      onTryAgain={(id) => void tryAgain(id)}
      onFixWork={(id) => void fixWork(id)}
      onUpdateApp={(id) => void updateApp(id)}
      onUpdateLater={(id) => void updateLater(id)}
      onRestart={(id) => void restart(id)}
      onAskChangeAddress={setChanging}
      onChangeAddress={(id, address) => void changeAddress(id, address)}
      onCopyWay={(what) => void make(what, true)}
      tailscale={tailscale}
      tailscaleBusy={tailscaleBusy}
      onToggleTailscale={(enabled) =>
        void askTailscale(() => window.infinitary.devices.setTailscale(enabled), homeTailscale)
      }
      onLogoutTailscale={() =>
        void askTailscale(() => window.infinitary.devices.logoutTailscale(), homeTailscale)
      }
      selfDeviceId={fromView ? thisMac.deviceId : undefined}
      thisComputerAlone={
        fromView && listUnread && !devices.some((device) => device.id === thisMac.deviceId)
      }
      deviceTailscales={deviceTailscales}
      deviceTailscaleBusy={deviceTailscaleBusy}
      onToggleDeviceTailscale={(deviceId, enabled) =>
        void askTailscale(
          () => window.infinitary.devices.setTailscale(enabled, deviceId),
          deviceTailscale(deviceId),
        )
      }
      onLogoutDeviceTailscale={(deviceId) =>
        void askTailscale(
          () => window.infinitary.devices.logoutTailscale(deviceId),
          deviceTailscale(deviceId),
        )
      }
      onOpenExternal={(url) => void window.infinitary.app.openExternal(url)}
    />
  );
}
