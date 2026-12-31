import type { AccountView } from "@shared/accounts";
import { type CustomApiView, isCustomApiProvider } from "@shared/customApi";
import * as m from "@shared/i18n/messages.generated";
import { learnsCredits } from "@shared/quota";
import {
  computerOfItem,
  type DeviceSignInFlow,
  type DeviceSignIns,
  REMOTE_SIGN_IN_UPDATE_NOTE,
  signInPlace,
  wordedPlace,
} from "@shared/signIns";
import type React from "react";
import { useEffect, useState } from "react";
import { CONNECT_CHIP_NOTES } from "../accounts/ConnectChips";
import {
  ComputerCustomConnection,
  useHomeCustomDefinitions,
} from "../accounts/CustomApiConnections";
import { CustomApiDialog, CustomApiForm } from "../accounts/CustomApiForm";
import { deviceCustomClient } from "../accounts/customApiClient";
import { computerFlow, type SignInView } from "../accounts/signInFlow";
import { choicesForUseOn, type UseOnProject, useUseOnProjects } from "../accounts/UseOnPanel";
import "../accounts/customApi.css";
import { useShellStore } from "../app/store";
import { type StripTab, TabStrip } from "../design/core/TabStrip";
import { useFirstMatePlace } from "../devices/useFirstMatePlace";
import {
  type AccountActions,
  AccountGroup,
  ArrivalWait,
  LIST_BOX_STYLE,
  type RowExtras,
} from "./AccountGroup";
import { useReaderSheet } from "./AllowanceReaderSheet";
import { type AccountArrival, type ArrivalReach, HOME_GROUP } from "./accountArrival";
import { ACCOUNT_DRAWS, CUSTOM_DRAWS } from "./accountPresses";
import { awayNote, computerTabWhy, DEVICE_SIGN_INS_WORDS, groupRowView } from "./accountRows";
import { DeviceSignInWait, deviceSignInWaitLine } from "./DeviceSignInWait";
import { checkLineKey, checkModels, computerModelCheck, useModelChecks } from "./modelChecks";
import { rowAt, type SettingDraw } from "./settingSave";
import { onDevice, useDeviceSignInsSave } from "./useDeviceSignIns";

/**
 * Settings -> Intelligence, grouped by computer (design skill
 * `components/devices/SignInOnAMac`; docs/helper.md, "Its own sign-ins"):
 * beside this computer's own list, one group per computer that runs work on
 * a tab of its own, drawn by the same account group (`AccountGroup`), with its own sign-ins,
 * the allowance it read, and an "Add account" foot whose chips start the
 * sign-in there. The flow runs on that computer and is drawn here, under the
 * row or foot that started it; what the captain types goes to that computer
 * once and this window keeps it only while the box shows it.
 *
 * A computer that controls the first mate draws it the same way, for that
 * first mate's computers (docs/view.md, "Settings on a view").
 */

const LINE_STYLE = { fontSize: "var(--text-sm)", color: "var(--fg-2)" } as const;
const WAY_NOTE_STYLE = {
  fontFamily: "var(--font-ui)",
  fontSize: "var(--text-sm)",
  color: "var(--fg-3)",
} as const;

/** Under a computer's label while it is not in reach: out of reach, or connecting while its connection is being made. */
export function OutOfReachNote({ device }: { device: DeviceSignIns }) {
  const note = awayNote(device);
  if (note === null) return null;
  return (
    <div
      style={WAY_NOTE_STYLE}
      data-device-out-of-reach={device.reach === "connecting" ? "connecting" : ""}
    >
      {note}
    </div>
  );
}

/** Where a computer stands for a sign-in landed on its group: a home too old to carry one reads older. */
function reachOf(device: DeviceSignIns): ArrivalReach {
  if (!device.flows) return "older";
  if (device.reach === "in-reach") return "in-reach";
  return device.reach === "connecting" ? "connecting" : "away";
}

type DevicesSave = ReturnType<typeof useDeviceSignInsSave>;

/** One computer's edits of its own accounts, each drawn at its press over what that computer said. */
function computerEdits(deviceId: string, save: DevicesSave) {
  const { accounts } = window.infinitary;
  const edit = (
    write: () => Promise<unknown>,
    draw: SettingDraw<AccountView[]>,
    at: string,
    drawCustom: SettingDraw<CustomApiView[]> = (views) => views,
  ) =>
    save.send(
      write,
      onDevice(deviceId, (said) => ({
        ...said,
        accounts: draw(said.accounts),
        ...(said.custom ? { custom: drawCustom(said.custom) } : {}),
      })),
      at,
    );
  return {
    rename: (id: string, label: string) =>
      edit(
        () => accounts.rename(id, label, deviceId),
        ACCOUNT_DRAWS.rename(id, label),
        rowAt(id, "name"),
      ),
    setEnabled: (id: string, enabled: boolean) =>
      edit(
        () => accounts.setEnabled(id, enabled, deviceId),
        ACCOUNT_DRAWS.setEnabled(id, enabled),
        rowAt(id, "on"),
        CUSTOM_DRAWS.setEnabled(id, enabled),
      ),
    pin: (providerId: string, id: string, pinned: string | null) =>
      edit(
        () => accounts.pin(providerId, pinned, deviceId),
        ACCOUNT_DRAWS.pin(providerId, pinned),
        rowAt(id, "pin"),
      ),
    tryAgain: (id: string) =>
      edit(
        () => accounts.tryAgain(id, deviceId),
        ACCOUNT_DRAWS.tryAgain(id),
        rowAt(id, "try-again"),
      ),
    keepGoing: (id: string, on: boolean) =>
      edit(
        () => accounts.keepGoing(id, on, deviceId),
        ACCOUNT_DRAWS.keepGoing(id, on),
        rowAt(id, "keep-going"),
      ),
    savedResetsOff: (id: string) =>
      edit(
        () => accounts.setUseSavedResets(id, false, { deviceId }),
        ACCOUNT_DRAWS.setUseSavedResets(id, false),
        rowAt(id, "saved-resets"),
      ),
    remove: (id: string) =>
      edit(
        () => accounts.remove(id, deviceId),
        ACCOUNT_DRAWS.remove(id),
        rowAt(id, "remove"),
        CUSTOM_DRAWS.remove(id),
      ),
    // The two forms stay open until the computer saved, and say themselves why it did not.
    setUseOn: (id: string, projects: string[] | null) =>
      save.orSay(
        edit(
          () => accounts.setUseOn(id, projects, deviceId),
          ACCOUNT_DRAWS.setUseOn(id, projects),
          `use-on:${id}`,
        ),
        `use-on:${id}`,
      ),
    setReader: (id: string, command: string | null) =>
      save.orSay(
        edit(
          () => accounts.setAllowanceReader(id, command, deviceId),
          ACCOUNT_DRAWS.setReader(id, command),
          `reader:${id}`,
        ),
        `reader:${id}`,
      ),
  };
}

/** One computer's own accounts, carried to it through the home (`AccountActions`). */
function computerActions(
  device: DeviceSignIns,
  edits: ReturnType<typeof computerEdits>,
  flowOf: (flow: SignInView) => DeviceSignInFlow | undefined,
  useOnProjects: readonly (UseOnProject & { archived: boolean })[],
): AccountActions {
  const { deviceId } = device;
  const stop = (flow: SignInView) => {
    const own = flowOf(flow);
    return own && window.infinitary.auth.cancel(own.signInId).catch(() => {});
  };
  return {
    signIn: (account, options) =>
      window.infinitary.accounts.signIn(account.id, { ...options, deviceId }),
    add: (provider, type) => window.infinitary.accounts.add(provider.id, type, { deviceId }),
    answer: (flow, value) => {
      const own = flowOf(flow);
      if (!own?.prompt) return undefined;
      return window.infinitary.auth
        .replyPrompt(own.prompt.promptId, value, own.signInId)
        .catch(() => {});
    },
    cancel: stop,
    close: stop,
    newCode: (flow) =>
      flow.accountId
        ? window.infinitary.accounts.signIn(flow.accountId, { deviceId })
        : window.infinitary.accounts.add(flow.providerId, "oauth", { deviceId }),
    rename: (account, label) => edits.rename(account.id, label),
    setEnabled: (account, enabled) => edits.setEnabled(account.id, enabled),
    pin: (account) => edits.pin(account.providerId, account.id, account.pinned ? null : account.id),
    tryAgain: (account) => edits.tryAgain(account.id),
    keepGoing: (account) => edits.keepGoing(account.id, !account.keepGoingOnCredits),
    remove: (account) => edits.remove(account.id),
    savedReset: (account) => applySavedReset(deviceId, account.id),
    savedResets: (account) =>
      account.useSavedResets
        ? void edits.savedResetsOff(account.id)
        : turnOnAutoResets(deviceId, account.id),
    offerUseOn: (account) => ({
      projects: choicesForUseOn(useOnProjects, account.useOn),
      onSave: (projects) => edits.setUseOn(account.id, projects),
      ...(device.useOn ? {} : { off: m.settingsDevicesSignInsKeepGoingUpdate() }),
    }),
    checkReader: (command) => window.infinitary.accounts.checkAllowanceReader(command, deviceId),
    saveReader: (account, command) => edits.setReader(account.id, command),
  };
}

/**
 * The first mate's computer's own panel on the computer tabs, which
 * `SubscriptionsTab` draws: its tab's name, why its tab is marked, and its
 * panel, told whether the tabs' box draws the list's edge.
 */
export type HomeComputerTab = {
  label: string;
  why: string | null;
  panel: (tabbed: boolean) => React.ReactNode;
};

/**
 * Settings -> Intelligence's accounts, one computer at a time (INF-16373's
 * plan, computer tabs): one list box whose top edge is a tab strip, the first
 * mate's computer first, then each computer that runs work in Devices order.
 * With no computer that runs work there is no strip and the first mate's
 * computer's panel draws as it always did. Every panel stays mounted and the
 * others are hidden, so a sign-in step, a rename or a refusal open in one
 * survives a switch. A card's landing on a row or Add account foot, a saved
 * reset's use and a run-out card's saved resets show their computer's tab
 * first, in the same render, so the row they mark is drawn when its group
 * scrolls to it and puts focus there.
 */
export function ComputerAccountGroups({ home }: { home?: HomeComputerTab }) {
  const save = useDeviceSignInsSave();
  const groups = save.devices;
  const useOnProjects = useUseOnProjects();
  // The home's own connections, read only while a computer has a connection approved from one of them.
  const homeDefinitions = useHomeCustomDefinitions(
    groups.some((device) => device.signIns?.custom?.some((view) => view.home)),
  );
  const [customFor, setCustomFor] = useState<string | null>(null);
  const ids = [...(home ? [HOME_GROUP] : []), ...groups.map((device) => device.deviceId)];

  // A card's Use a saved reset lands here with that computer's account (`accountId@deviceId`).
  const pendingUse = useShellStore((s) => s.pendingUseSavedReset);
  useEffect(() => {
    const at = pendingUse?.lastIndexOf("@") ?? -1;
    if (!pendingUse || at <= 0) return;
    const deviceId = pendingUse.slice(at + 1);
    const device = groups.find((entry) => entry.deviceId === deviceId);
    if (!device) return;
    useShellStore.getState().clearPendingUseSavedReset();
    // One that cannot start (an older or unreachable computer) ends under the row, saying why.
    if (device.flows) applySavedReset(deviceId, pendingUse.slice(0, at));
  }, [pendingUse, groups]);

  // A run-out card's Use saved resets on their own lands here with that computer's account.
  const pendingAuto = useShellStore((s) => s.pendingUseSavedResets);
  useEffect(() => {
    const at = pendingAuto?.lastIndexOf("@") ?? -1;
    if (!pendingAuto || at <= 0) return;
    const deviceId = pendingAuto.slice(at + 1);
    const device = groups.find((entry) => entry.deviceId === deviceId);
    if (!device) return;
    useShellStore.getState().clearPendingUseSavedResets();
    if (device.reach === "in-reach" && device.autoSavedResets && device.flows)
      turnOnAutoResets(deviceId, pendingAuto.slice(0, at));
  }, [pendingAuto, groups]);

  // A card's sign-in for a computer that has not reported yet waits above its group, which takes it once it does.
  const arrival = useShellStore((s) => s.accountArrival);

  // The pick is kept in the shell store while Settings stays open.
  const [chosen, setChosen] = useState<string | null>(
    () => useShellStore.getState().subscriptionsComputer,
  );
  useEffect(() => {
    if (useShellStore.getState().subscriptionsComputer !== chosen)
      useShellStore.getState().setSubscriptionsComputer(chosen);
  }, [chosen]);
  // A host card naming a computer's tab (`computer:<device id>`), and an
  // account's allowance reader sheet, which opens under its row.
  const named = useShellStore((s) =>
    s.settingsItem?.section === "subscriptions" ? computerOfItem(s.settingsItem.item) : undefined,
  );
  useEffect(() => {
    if (named !== undefined && ids.includes(named)) useShellStore.getState().clearSettingsItem();
  });
  const reader = useReaderSheet((state) => state.open);
  // Chosen during render, not in an effect: a group's own effects scroll to
  // and focus the landed row, which a hidden panel cannot take.
  const landing = landingOf(
    {
      arrival,
      pendingUse,
      pendingAuto,
      named,
      reader: reader ? groupOfAccount(reader, groups, home !== undefined) : undefined,
    },
    ids,
  );
  const [landed, setLanded] = useState<unknown>(null);
  if ((landing?.token ?? null) !== landed) {
    setLanded(landing?.token ?? null);
    if (landing) setChosen(landing.group);
  }

  if (!home && groups.length === 0) return null;
  const tabbed = groups.length > 0;
  const shown = chosen !== null && ids.includes(chosen) ? chosen : (ids[0] ?? HOME_GROUP);
  const now = Date.now();
  const tabs: StripTab[] = [
    ...(home ? [tabOf(HOME_GROUP, home.label, home.why)] : []),
    ...groups.map((device) => {
      const label = wordedPlace(signInPlace(device)).label;
      const rows = (device.signIns?.accounts ?? []).map((account) =>
        groupRowView(
          account,
          device.signIns?.quota?.providers.find((row) => row.accountId === account.id),
          now,
          true,
        ),
      );
      return tabOf(device.deviceId, label, computerTabWhy(rows, awayNote(device)));
    }),
  ];
  const panel = (id: string) =>
    tabbed
      ? {
          id: panelIdOf(id),
          role: "tabpanel",
          "aria-labelledby": tabIdOf(id),
          hidden: id !== shown,
          className: "fm-computer-panel",
        }
      : {};
  return (
    <div data-computer-tabs={tabbed ? "" : undefined} style={tabbed ? LIST_BOX_STYLE : undefined}>
      {tabbed && (
        <TabStrip
          label={m.settingsSubscriptionsComputers()}
          tabs={tabs}
          chosen={shown}
          onChoose={setChosen}
          tabId={tabIdOf}
          panelId={panelIdOf}
          data="computer-tab"
        />
      )}
      {home && <div {...panel(HOME_GROUP)}>{home.panel(tabbed)}</div>}
      {groups.map((device) => (
        <div key={device.deviceId} {...panel(device.deviceId)}>
          <ComputerGroup
            device={device}
            save={save}
            now={now}
            arrival={arrival}
            useOnProjects={useOnProjects}
            homeDefinitions={homeDefinitions}
            customOpen={customFor === device.deviceId}
            onCustom={(open) => setCustomFor(open ? device.deviceId : null)}
          />
        </div>
      ))}
    </div>
  );
}

function tabOf(id: string, label: string, why: string | null): StripTab {
  return {
    id,
    label,
    ...(why === null
      ? {}
      : { marked: m.settingsSubscriptionsComputerMarked({ computer: label, why }) }),
  };
}

const tabIdOf = (id: string) => `computer-tab-${id}`;
const panelIdOf = (id: string) => `computer-panel-${id}`;

/**
 * The computer whose tab a landing shows: a card's sign-in by its group, or
 * a computer's saved reset's use by its key (`accountId@deviceId`; one with
 * no computer is the first mate's own). `token` is the request itself, so
 * the same request shows its tab once and a new one again. Null until the
 * computer it names is listed.
 */
function landingOf(
  pending: {
    arrival: AccountArrival | null;
    pendingUse: string | null;
    pendingAuto: string | null;
    named: string | undefined;
    reader: string | undefined;
  },
  ids: readonly string[],
): { token: unknown; group: string } | null {
  const listed = (group: string) => (ids.includes(group) ? group : null);
  if (pending.arrival) {
    const group = listed(pending.arrival.group);
    return group ? { token: pending.arrival, group } : null;
  }
  for (const key of [pending.pendingUse, pending.pendingAuto]) {
    if (!key) continue;
    const at = key.lastIndexOf("@");
    const group = listed(at > 0 ? key.slice(at + 1) : HOME_GROUP);
    if (group) return { token: key, group };
  }
  const named = pending.named && listed(pending.named);
  if (named) return { token: `computer:${named}`, group: named };
  const reader = pending.reader && listed(pending.reader);
  return reader ? { token: `reader:${pending.reader}`, group: reader } : null;
}

/** The group an account is listed in: a computer's by its own accounts, else the first mate's computer's. */
function groupOfAccount(
  accountId: string,
  groups: readonly DeviceSignIns[],
  home: boolean,
): string | undefined {
  const there = groups.find((device) =>
    device.signIns?.accounts.some((account) => account.id === accountId),
  );
  return there?.deviceId ?? (home ? HOME_GROUP : undefined);
}

/** One computer that runs work: its own line, its away or waiting note, and its group. */
function ComputerGroup({
  device,
  save,
  now,
  arrival,
  useOnProjects,
  homeDefinitions,
  customOpen,
  onCustom,
}: {
  device: DeviceSignIns;
  save: DevicesSave;
  now: number;
  arrival: AccountArrival | null;
  useOnProjects: readonly (UseOnProject & { archived: boolean })[];
  homeDefinitions: ReturnType<typeof useHomeCustomDefinitions>;
  customOpen: boolean;
  onCustom: (open: boolean) => void;
}) {
  const home = useFirstMatePlace();
  const place = wordedPlace(signInPlace(device));
  // A saved reset's use runs beside a sign-in there, each under its own account's row.
  const own = device.flows?.filter((entry) => entry.target === "account") ?? [];
  const drawn = own.flatMap((flow) => {
    const step = computerFlow(flow, now);
    return step ? [{ step, flow }] : [];
  });
  const flowOf = (step: SignInView) => drawn.find((entry) => entry.step.key === step.key)?.flow;
  const busy = own.find((entry) => !entry.ended);
  const accounts = device.signIns?.accounts ?? [];
  const providers = device.signIns?.providers ?? [];
  const placeWords = { who: place.who, on: place.where };
  const customClient = deviceCustomClient(device.deviceId);
  const edits = computerEdits(device.deviceId, save);
  const quotaRow = (account: AccountView) =>
    device.signIns?.quota?.providers.find((row) => row.accountId === account.id);
  const customAccount = (accountId: string | undefined) => {
    const account = device.signIns?.accounts?.find((entry) => entry.id === accountId);
    const row = account && quotaRow(account);
    return { ...(account ? { account } : {}), ...(row ? { quotaRow: row } : {}) };
  };
  const update = m.settingsDevicesSignInsKeepGoingUpdate();
  const custom = device.signIns?.custom ?? [];
  const listedAccounts = accounts.filter((account) => !isCustomApiProvider(account.providerId));
  const modelChecks = useModelChecks((state) => state.lines);
  // Check for new models runs there, on its own account, as this Mac's rows' does here.
  const extras = (account: AccountView): RowExtras => {
    const offer = computerModelCheck({ ...device, who: place.who }, account);
    const line = modelChecks[checkLineKey(account.id, device.deviceId)];
    return {
      ...(offer ? { onCheckModels: () => void checkModels(account, device.deviceId) } : {}),
      ...(offer && "off" in offer ? { checkModelsOff: offer.off } : {}),
      ...(line ? { modelCheck: line } : {}),
      ...(!device.learnedCredits && learnsCredits(account.providerId)
        ? { keepGoingOff: update }
        : {}),
    };
  };
  return (
    <section data-device-sign-ins={device.deviceId}>
      <div className="fm-computer-head">
        <div style={LINE_STYLE}>{DEVICE_SIGN_INS_WORDS.own(place.where)}</div>
        {device.signIns && <OutOfReachNote device={device} />}
      </div>
      {!device.signIns && (
        <DeviceSignInWait device={device} line={deviceSignInWaitLine(device, home.this)} />
      )}
      {!device.signIns && arrival?.group === device.deviceId && (
        <ArrivalWait
          reach={reachOf(device) === "in-reach" ? "connecting" : reachOf(device)}
          who={place.who}
          land
          onCancel={() => useShellStore.getState().clearAccountArrival()}
        />
      )}
      {device.signIns || drawn.length > 0 ? (
        <AccountGroup
          group={device.deviceId}
          accounts={accounts}
          providers={providers}
          quotaRow={quotaRow}
          flows={drawn.map((entry) => entry.step)}
          busyProviderId={busy ? busy.providerId : null}
          actions={computerActions(device, edits, flowOf, useOnProjects)}
          errors={save.errors}
          extras={extras}
          place={{ ...place, onThisMac: device.onThisMac }}
          reach={reachOf(device)}
          framed={false}
          off={{
            ...(device.flows ? {} : { signIn: REMOTE_SIGN_IN_UPDATE_NOTE }),
            ...(device.accountSettings ? {} : { settings: update }),
            ...(device.keepGoing ? {} : { keepGoing: update }),
            ...(device.savedReset && device.flows ? {} : { savedReset: update }),
            ...(device.autoSavedResets && device.flows ? {} : { autoResets: update }),
            ...(device.allowanceReader ? {} : { reader: update }),
          }}
          {...(device.signIns
            ? {
                foot: {
                  providers: device.reach === "in-reach" ? providers : [],
                  ...(device.flows ? {} : { signInOff: REMOTE_SIGN_IN_UPDATE_NOTE }),
                  place: "there" as const,
                  setup: { deviceId: device.deviceId },
                  ...(device.reach === "in-reach"
                    ? {
                        custom: device.customApi
                          ? { onOpen: () => onCustom(true) }
                          : { note: CONNECT_CHIP_NOTES.updateThere },
                      }
                    : {}),
                },
              }
            : {})}
        >
          {custom.map((view) => (
            <ComputerCustomConnection
              key={view.accountId}
              view={view}
              {...customAccount(view.accountId)}
              views={custom}
              {...(view.home && homeDefinitions.has(view.home.name)
                ? { homeDefinition: homeDefinitions.get(view.home.name) }
                : {})}
              client={customClient}
              place={placeWords}
              error={save.errors?.[view.accountId ?? ""]}
              onDisconnect={(accountId) => void edits.remove(accountId)}
              onSetEnabled={(accountId, enabled) => void edits.setEnabled(accountId, enabled)}
              useOn={{
                current: customAccount(view.accountId).account?.useOn,
                offer: {
                  projects: choicesForUseOn(
                    useOnProjects,
                    customAccount(view.accountId).account?.useOn,
                  ),
                  onSave: (projects) => edits.setUseOn(view.accountId ?? "", projects),
                  ...(device.useOn ? {} : { off: update }),
                },
              }}
              {...(device.accountSettings ? {} : { pauseOff: update })}
            />
          ))}
          {device.signIns && listedAccounts.length === 0 && custom.length === 0 && (
            <div
              className="fm-subs-row"
              data-device-no-sign-ins=""
              style={{
                display: "block",
                minHeight: 0,
                color: "var(--fg-3)",
                fontSize: "var(--text-sm)",
              }}
            >
              {DEVICE_SIGN_INS_WORDS.none}
            </div>
          )}
        </AccountGroup>
      ) : null}
      {device.signIns && !device.flows && <SignInNeedsUpdate />}
      {customOpen && (
        <CustomApiDialog
          label={m.settingsDevicesSignInsCustomApi({ where: place.where })}
          onClose={() => onCustom(false)}
        >
          <CustomApiForm client={customClient} place={placeWords} onClose={() => onCustom(false)} />
        </CustomApiDialog>
      )}
    </section>
  );
}

/** A newer view does not fall back to reconstructing steps from an older home. */
export function SignInNeedsUpdate() {
  return (
    <p style={{ ...LINE_STYLE, paddingInline: "var(--space-4)" }}>{REMOTE_SIGN_IN_UPDATE_NOTE}</p>
  );
}

/**
 * Uses one saved reset of that computer's own account there
 * (docs/codex-client.md). Codex there signs in on the row first when it
 * must; a refusal stays under the row as the flow's end, and the feed says
 * what it came to.
 */
function applySavedReset(deviceId: string, accountId: string): void {
  void window.infinitary.accounts
    .redeemSavedReset(accountId, { deviceId, signIn: true })
    .catch(() => {});
}

/**
 * Turns that computer's own account's Use saved resets on their own on there
 * (docs/quota.md). Codex there may sign in on the row first, so its flow's
 * steps show it working; a refusal stays under the row as the flow's end.
 */
function turnOnAutoResets(deviceId: string, accountId: string): void {
  void window.infinitary.accounts
    .setUseSavedResets(accountId, true, { deviceId, signIn: true })
    .catch(() => {});
}
