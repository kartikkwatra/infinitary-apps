import type { AccountView } from "@shared/accounts";
import { readerSheetAccount } from "@shared/allowanceReader";
import { budgetSheetAccount } from "@shared/budget";
import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import type { AuthNotice, AuthPromptView, ProviderView } from "@shared/providers";
import { catalogEntry, isOneActiveProvider } from "@shared/providers";
import type {
  PiModelRefView,
  QuotaProviderView,
  QuotaSnapshotView,
  RoutingSettings,
} from "@shared/quota";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CustomApiAccountsSection } from "../accounts/CustomApiConnections";
import {
  addWithAccountUseQuestion,
  answeredSignInPrompt,
  forgetSignInNotice,
  lastSignInNotice,
  pendingAccountUseQuestions,
  runAccountAdd,
  runningAdd,
  subscribeSignInFlight,
} from "../accounts/signInFlight";
import { codeRanOut, orderedAccounts, type SignInView } from "../accounts/signInFlow";
import { choicesForUseOn, useUseOnProjects } from "../accounts/UseOnPanel";
import { useCommandKeys } from "../app/keyHints";
import { usePrivateVersion, withStandIns } from "../app/PrivateText";
import { useShellStore } from "../app/store";
import { Button, Switch } from "../design";
import { type AccountActions, AccountGroup, LABEL_STYLE } from "./AccountGroup";
import { openReaderSheet, useReaderSheet } from "./AllowanceReaderSheet";
import { HOME_GROUP } from "./accountArrival";
import { ACCOUNT_DRAWS } from "./accountPresses";
import { clockOf, computerTabWhy, groupRowView, rowView } from "./accountRows";
import { openBudgetSheet } from "./BudgetSheet";
import { CostLimitRow } from "./CostLimitRow";
import { ComputerAccountGroups } from "./DeviceSignIns";
import { DECISIONS_ITEM } from "./decisionsLanding";
import { FIRSTMATE_SELECT_STYLE, FirstmateModelRow, SettingRow } from "./GeneralTab";
import { ImageGenerationSection } from "./ImageGenerationSection";
import { LIVE_VOICE_ITEM } from "./liveVoiceLanding";
import { ModelsSection } from "./ModelsSection";
import { checkModels, offersModelCheck, useModelChecks } from "./modelChecks";
import { DECISION_DRAWS, MODEL_DRAWS } from "./modelPresses";
import { PolicyLockedLine, PolicyLockedValue, useManagedPolicy } from "./policyLock";
import { SummaryPointRow } from "./SummaryPointRow";
import { ROW_GAP, SECTION_GAP, SettingError } from "./settingRows";
import { rowAt, type SettingDraw } from "./settingSave";
import { PERSONAL_RESOURCES_WORDS } from "./subscriptionsWords";
import { UsageConnectionRow } from "./UsageConnectionRow";
import { useSettingSave } from "./useSettingSave";
import { VideoGenerationSection } from "./VideoGenerationSection";
import { WebSearchSection } from "./WebSearchSection";
import "./subscriptions.css";
import { AccountSpendContext } from "../accounts/AccountSpend";
import { useFirstMatePlace } from "../devices/useFirstMatePlace";
import { useDeviceSignIns } from "./useDeviceSignIns";

/** The row rules live in `accountRows.ts`, which the phone runs too; this tab draws what they answer. */
export { rowView };

/**
 * The Subscriptions tab, Instruments direction (captain's pick from the
 * prototype review, 2026-09-05): ONE flat list of accounts, in catalog order
 * then age, where each row is a status dot, the provider, the account's
 * label and plan, every quota window as a micro-meter with the row's one
 * verdict at the end, and a kebab holding the actions. Providers not yet
 * connected are chips in the "Add account" foot, not empty cards. Sign-in is
 * the provider's own flow (a browser bounce or a short code); the user sees
 * providers and their subscriptions, labeled by them, and nothing of the
 * machinery underneath.
 *
 * The honesty rules the meters carry: a combined
 * bound is the effective minimum labeled by its LIMITING window and the
 * runway verdict comes from that scope; a stale row dims and says "as of 3h ago" where the verdict
 * would go and derives nothing; only `auth_required` says "sign in again",
 * and it keeps the one inline action; `not_measured` renders the sensor's
 * own detail verbatim; an unread window is "–", never 0. A Claude Keychain
 * VALUE refusal is `unavailable` with a `keychain_*` reason, the sensor's
 * detail, and a Retry - never a blank meter and never "sign in again". A
 * Claude row that is not signed in is first-run copy ("Sign in with Claude
 * on this Mac"), not an error and not a blank meter (CD-1=B).
 */

export { LABEL_STYLE };

/**
 * Intelligence tab board below the account list: Firstmate's own model (and
 * its account, beside it in the same row), then the
 * models disclosure, then the Web search list, then the Image generation
 * list when a Codex plan here or on a computer that runs work may make
 * pictures, then the Video generation list while a Grok subscription may make videos.
 */
export function IntelligenceBoard({
  firstmateModel,
  models,
  webSearch,
  imageGeneration,
  videoGeneration,
  additionalSettings,
}: {
  firstmateModel: React.ReactNode;
  models: React.ReactNode;
  webSearch?: React.ReactNode;
  imageGeneration?: React.ReactNode;
  videoGeneration?: React.ReactNode;
  additionalSettings?: React.ReactNode;
}) {
  return (
    <div
      data-intelligence-board
      style={{
        display: "flex",
        flexDirection: "column",
        gap: ROW_GAP,
        marginTop: SECTION_GAP,
      }}
    >
      <div data-intelligence-block="firstmate-model">{firstmateModel}</div>
      {models ? <div data-intelligence-block="models">{models}</div> : null}
      {webSearch ? <div data-intelligence-block="web-search">{webSearch}</div> : null}
      {/* The list draws its own block, hidden while no Codex plan may make pictures. */}
      {imageGeneration}
      {videoGeneration}
      {additionalSettings ? (
        <div
          data-intelligence-block="additional-settings"
          style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}
        >
          {additionalSettings}
        </div>
      ) : null}
    </div>
  );
}

export type FirstmateAccountChoice = { id: string; label: string; unavailable?: string };

/**
 * The accounts of the provider Firstmate answers with, in the list's order,
 * for the Firstmate account picker. One that cannot run Firstmate stays
 * listed with its row's own word for why - paused, sign in again, not
 * ready - and cannot be picked; anything else the app knows it refuses in
 * words. A choice needs two accounts that can answer (the captain, FI3-215),
 * so with fewer the picker offers nothing.
 */
export function firstmateAccountChoices(
  accounts: readonly AccountView[],
  providerId: string | undefined,
  quotaRowFor: (account: AccountView) => QuotaProviderView | undefined,
  now: number,
): FirstmateAccountChoice[] {
  if (!providerId) return [];
  const oneActive = isOneActiveProvider(providerId);
  const choices = accounts
    .filter((account) => account.providerId === providerId && (!oneActive || account.pinned))
    .map((account): FirstmateAccountChoice => {
      const view = rowView(account, quotaRowFor(account), now);
      const blocked =
        view.kind === "paused" ||
        view.kind === "auth" ||
        view.kind === "disconnected" ||
        account.detail !== undefined;
      return {
        id: account.id,
        label: account.label,
        ...(blocked ? { unavailable: view.dotLabel } : {}),
      };
    });
  return choices.filter((choice) => choice.unavailable === undefined).length < 2 ? [] : choices;
}

/**
 * Which account Firstmate itself answers on, the dropdown beside its model:
 * the seat's own pin, apart from the account crew work prefers (the row
 * menu's ✱). A pick moves Firstmate at its next idle moment, never
 * mid-answer.
 */
export function FirstmateAccountSelect({
  choices,
  chosen,
  onChoose,
}: {
  choices: readonly FirstmateAccountChoice[];
  chosen: string | null;
  onChoose: (accountId: string) => void;
}) {
  const current = choices.some((choice) => choice.id === chosen) ? (chosen as string) : "";
  usePrivateVersion();
  return (
    <select
      aria-label={m.settingsSubscriptionsFirstmateAccountLabel()}
      value={current}
      onChange={(event) => {
        if (event.target.value) onChoose(event.target.value);
      }}
      style={{ ...FIRSTMATE_SELECT_STYLE, maxWidth: "calc(var(--space-9) * 2)" }}
    >
      {current === "" ? (
        <option value="" disabled>
          {m.settingsSubscriptionsNotChosenYet()}
        </option>
      ) : null}
      {choices.map((choice) => (
        <option key={choice.id} value={choice.id} disabled={choice.unavailable !== undefined}>
          {withStandIns(
            choice.unavailable ? `${choice.label}${FACT_GAP}${choice.unavailable}` : choice.label,
          )}
        </option>
      ))}
    </select>
  );
}

/**
 * Asks the allowance sensor to read now, after a sign-in or an add ended,
 * rather than at its next tick. A refused reading changes nothing: the row
 * keeps what it last read, the attempt already said how it ended, and the
 * sensor's own tick reads again.
 */
function askSensorNow(apply: (snapshot: QuotaSnapshotView | null) => void): void {
  void window.infinitary.quota
    .refresh()
    .then(apply)
    .catch(() => {});
}

/** The two changes on the Models board only the home can judge, by their places in their writers. */
const RESET = rowAt("", "reset");
const KEY = rowAt("", "key");

/** No accounts read yet, as one value so the list's readers keep their identity. */
const NO_ACCOUNTS: AccountView[] = [];

/** Which plan accounts are on: the Web search list reads its rows again when this changes. */
function webSearchAccountsKey(accounts: readonly AccountView[]): string {
  return accounts
    .map((account) => `${account.providerId}:${account.id}:${account.enabled ? 1 : 0}`)
    .join(",");
}

/** Whether a setting's first read has answered: with its value, or with the error a failed read leaves. */
function answered(read: { value: unknown; error: string | null }): boolean {
  return read.value !== null || read.error !== null;
}

/** Live voice's and Decisions' reason to read again: an account, its switch or its sign-in changed. */
function liveVoiceAccountsKey(accounts: readonly AccountView[]): string {
  return accounts
    .map(
      (account) =>
        `${account.providerId}:${account.id}:${account.enabled ? 1 : 0}:${account.connected ? 1 : 0}`,
    )
    .join(",");
}

/** The Image generation list's reason to read again: an account, its switch or its plan changed. */
function imageAccountsKey(
  accounts: readonly AccountView[],
  snapshot: QuotaSnapshotView | null,
): string {
  const plans = (snapshot?.providers ?? []).map(
    (row) => `${row.accountId ?? ""}:${row.plan ?? ""}`,
  );
  return `${webSearchAccountsKey(accounts)};${plans.join(",")}`;
}

export function SubscriptionsTab() {
  const place = useFirstMatePlace();
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const accountsSave = useSettingSave(() => window.infinitary.accounts.list());
  const accounts = accountsSave.value ?? NO_ACCOUNTS;
  // The lists below read their rows again once an edit is saved, never at its press.
  const savedAccounts = accountsSave.saved ?? NO_ACCOUNTS;
  const [snapshot, setSnapshot] = useState<QuotaSnapshotView | null>(null);
  // A snapshot read applies only when no snapshot was pushed while it was out: that push is newer.
  const snapshotPushes = useRef(0);
  const slotSave = useSettingSave(() => window.infinitary.models.slots());
  const decisionSave = useSettingSave(() => window.infinitary.models.decisions());
  const { refresh: refreshAccounts } = accountsSave;
  const { refresh: refreshSlots } = slotSave;
  const personalSave = useSettingSave(() => window.infinitary.settings.getPersonalResources());
  // The organization's policy turns the switch off, read-only (docs/managed-policy.md).
  const policy = useManagedPolicy();
  const personalOff = policy?.effective.disablePersonalResources === true;
  // The channel reads the switch off under the policy, so its saved value is
  // read again at every policy that arrives, never only when personalOff
  // changes: a policy that lifts as the tab opens may never be drawn here.
  const refreshPersonal = personalSave.refresh;
  useEffect(() => {
    void policy;
    void refreshPersonal();
  }, [policy, refreshPersonal]);
  // A sign-in made with Settings open, here or from a locked row's Connect,
  // names its decision models at once rather than at the next poll.
  const decisionsAccountsKey = liveVoiceAccountsKey(savedAccounts);
  const refreshDecisions = decisionSave.refresh;
  useEffect(() => {
    void decisionsAccountsKey;
    void refreshDecisions();
  }, [decisionsAccountsKey, refreshDecisions]);
  const routingSave = useSettingSave(() => window.infinitary.settings.getRouting());
  const slots = slotSave.value;
  const decisions = decisionSave.value;
  const routing = routingSave.value;
  const { refresh: refreshRouting } = routingSave;
  // Firstmate's own seat: its account (beside the row menu's crew ✱) and the
  // model whose provider that account must belong to.
  const accountSave = useSettingSave(() => window.infinitary.settings.getFirstmateAccount());
  const flagshipAccountId = accountSave.value;
  const { refresh: refreshSeatAccount } = accountSave;
  const [seatModel, setSeatModel] = useState<PiModelRefView | null>(null);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [busyAccount, setBusyAccount] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<AuthPromptView | null>(null);
  const [notices, setNotices] = useState<Record<string, AuthNotice>>({});
  // A new account to rename at once, unless its sign-in named it.
  const [inviteRename, setInviteRename] = useState<string | null>(null);
  const [modelsOpen, setModelsOpen] = useState(true);
  const [modelsFocus, setModelsFocus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // How a sign-in ended when it did not end signed in: its words, or a code
  // that expired, beside the step it belongs to - the row signing in again,
  // or the "Add account" foot (INF-838). The person's own Cancel says nothing.
  const [signInEnded, setSignInEnded] = useState<{
    providerId: string;
    accountId?: string;
    expired: boolean;
    text: string;
  } | null>(null);
  const cancelled = useRef(false);
  const restart = useRef<{ provider: ProviderView; host: string | undefined } | null>(null);
  const [enterpriseHost, setEnterpriseHost] = useState<string | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const refreshInFlight = useRef(false);

  const refresh = useCallback(() => {
    void window.infinitary.auth
      .providers()
      .then(setProviders)
      .catch(() => {});
    void refreshAccounts();
    void refreshSeatAccount();
    void window.infinitary.settings
      .getFirstmateModel()
      .then(setSeatModel)
      .catch(() => {});
    // The shortlist follows the routing pool, which moves when an account
    // attaches or the live catalog refreshes.
    void refreshSlots();
    // The Decisions group polls with the rest: a native model's row can
    // turn to `key rejected` from a background classification, and the row
    // is the only place that state is shown.
    void refreshDecisions();
  }, [refreshAccounts, refreshSeatAccount, refreshSlots, refreshDecisions]);

  useEffect(() => {
    refresh();
    const pushes = snapshotPushes.current;
    void window.infinitary.quota.snapshot().then((read) => {
      if (snapshotPushes.current === pushes) setSnapshot(read);
    });
    // Opening the tab is the press that reads an allowance read only on a
    // press (Antigravity's usage report, docs/antigravity-client.md); an
    // older home has no such request, and the tab keeps its snapshot.
    void Promise.resolve()
      .then(() => window.infinitary.quota.opened())
      .then((next) => {
        if (next) setSnapshot(next);
      })
      .catch(() => {});
    void refreshRouting();
    void refreshPersonal();
    // Status dots poll while the tab is open.
    const interval = setInterval(refresh, 10_000);
    const offSnapshot = window.infinitary.quota.onSnapshot((incoming) => {
      snapshotPushes.current += 1;
      setSnapshot(incoming);
      // The same reading can discover a changed Claude login and row label.
      void refreshAccounts();
      void refreshSlots();
    });
    const offPrompt = window.infinitary.auth.onPrompt(setPrompt);
    const offNotice = window.infinitary.auth.onNotice((notice) => {
      setNotices((current) => ({ ...current, [notice.providerId]: notice }));
    });
    // A Firstmate model change takes an account of its provider with it.
    const offModels = window.infinitary.models.onChanged(refresh);
    return () => {
      clearInterval(interval);
      offSnapshot();
      offPrompt();
      offNotice();
      offModels();
    };
  }, [refresh, refreshRouting, refreshSlots, refreshPersonal, refreshAccounts]);

  const saveRouting = (next: RoutingSettings, control: string) => {
    void routingSave.save(
      () => window.infinitary.settings.setRouting(next),
      (now) => ({ ...now, ...next }),
      rowAt("", control),
    );
  };

  const clearAuthFlow = useCallback((providerId: string) => {
    setPrompt(null);
    setNotices((current) => {
      const next = { ...current };
      delete next[providerId];
      return next;
    });
  }, []);

  // Reads only a ref and setters, so it never changes.
  const ended = useCallback(
    (providerId: string, accountId: string | undefined, caught: unknown) => {
      if (cancelled.current) return;
      setSignInEnded({
        providerId,
        ...(accountId ? { accountId } : {}),
        expired: codeRanOut(lastSignInNotice(providerId), Date.now()),
        text: caught instanceof Error ? caught.message : String(caught),
      });
    },
    [],
  );
  const startAdd = (provider: ProviderView, type: "oauth" | "api_key", host?: string) => {
    setBusyProvider(provider.id);
    setSignInEnded(null);
    setEnterpriseHost(host);
    cancelled.current = false;
    void runAccountAdd(provider.id, () =>
      addWithAccountUseQuestion(() =>
        window.infinitary.accounts.add(
          provider.id,
          type,
          host ? { enterpriseHost: host } : undefined,
        ),
      ),
    )
      .then((added) => {
        // The sign-in finished in the browser: the window comes forward.
        void window.infinitary.app.controlWindow("front").catch(() => {});
        // Invite a rename right away ("Personal", "Work #2" are editable),
        // unless the sign-in named the account itself.
        if (!added.identity && !pendingAccountUseQuestions().has(added.id))
          setInviteRename(added.id);
      })
      .catch((caught) => ended(provider.id, undefined, caught))
      .finally(() => {
        setBusyProvider(null);
        clearAuthFlow(provider.id);
        refresh();
        // Same as signIn: ask the sensor now rather than wait for the tick,
        // so a sensed row leaves "reading…" once the first pass lands.
        askSensorNow(setSnapshot);
        const next = restart.current;
        restart.current = null;
        if (next) startAdd(next.provider, "oauth", next.host);
      });
  };
  const cancelSignIn = () => {
    cancelled.current = true;
    return window.infinitary.auth.cancel().catch(() => {});
  };

  // Leaving this tab used to drop the busy flag while the sign-in kept
  // running. Coming back joins that sign-in instead of starting another.
  useEffect(() => {
    let sawFlight = false;
    const apply = () => {
      const running = runningAdd();
      if (running) {
        sawFlight = true;
        setBusyProvider(running.providerId);
        const notice = running.notice;
        if (notice) {
          setNotices((current) => ({ ...current, [notice.providerId]: notice }));
        }
        if (running.prompt) setPrompt(running.prompt);
        return;
      }
      if (!sawFlight) return;
      sawFlight = false;
      setBusyProvider(null);
      setPrompt(null);
      setNotices({});
    };
    apply();
    return subscribeSignInFlight(apply);
  }, []);

  const signIn = useCallback(
    (account: AccountView, options?: { another: true }) => {
      setBusyAccount(account.id);
      setSignInEnded(null);
      cancelled.current = false;
      forgetSignInNotice(account.providerId);
      void window.infinitary.accounts
        .signIn(account.id, options)
        .then(() => {
          void window.infinitary.app.controlWindow("front").catch(() => {});
        })
        .catch((caught) => ended(account.providerId, account.id, caught))
        .finally(() => {
          setBusyAccount(null);
          clearAuthFlow(account.providerId);
          refresh();
          // The sensor's verdict on the old credential stands until it reads
          // the new one; ask now rather than at the next tick.
          askSensorNow(setSnapshot);
        });
    },
    [refresh, clearAuthFlow, ended],
  );

  /**
   * Uses one saved reset of this Mac's own account (docs/codex-client.md):
   * Codex signs in on the row first when it must, through the same link
   * and paste-back a sign-in shows; a refusal stays under the row, and the
   * feed says what it came to.
   */
  const applySavedReset = useCallback(
    (account: AccountView) => {
      setBusyAccount(account.id);
      setSignInEnded(null);
      cancelled.current = false;
      forgetSignInNotice(account.providerId);
      void window.infinitary.accounts
        .redeemSavedReset(account.id, { signIn: true })
        .catch((caught) => ended(account.providerId, account.id, caught))
        .finally(() => {
          setBusyAccount(null);
          clearAuthFlow(account.providerId);
          askSensorNow(setSnapshot);
        });
    },
    [clearAuthFlow, ended],
  );

  /** One edit of an account, then what follows from it: the providers, the models and Decisions. */
  const sendEdit = accountsSave.send;
  const editAccount = useCallback(
    (edit: () => Promise<unknown>, draw: SettingDraw<AccountView[]>, at: string) => {
      const made = sendEdit(edit, draw, at);
      void made.then(refresh);
      return made;
    },
    [sendEdit, refresh],
  );

  /**
   * Turns this Mac's own account's Use saved resets on their own on or off
   * (docs/quota.md). Turning it on lets Codex sign in on the row first when
   * it must, as a saved reset's use does; a refusal stays under the row.
   */
  const toggleAutoResets = useCallback(
    (account: AccountView) => {
      if (account.useSavedResets) {
        void editAccount(
          () => window.infinitary.accounts.setUseSavedResets(account.id, false),
          ACCOUNT_DRAWS.setUseSavedResets(account.id, false),
          rowAt(account.id, "saved-resets"),
        );
        return;
      }
      setBusyAccount(account.id);
      setSignInEnded(null);
      cancelled.current = false;
      forgetSignInNotice(account.providerId);
      void window.infinitary.accounts
        .setUseSavedResets(account.id, true, { signIn: true })
        .catch((caught) => ended(account.providerId, account.id, caught))
        .finally(() => {
          setBusyAccount(null);
          clearAuthFlow(account.providerId);
          void refresh();
        });
    },
    [clearAuthFlow, editAccount, ended, refresh],
  );

  // A run-out card's Use saved resets on their own lands here with this Mac's account.
  const pendingUseSavedResets = useShellStore((s) => s.pendingUseSavedResets);
  useEffect(() => {
    if (!pendingUseSavedResets || pendingUseSavedResets.includes("@")) return;
    const account = accounts.find((row) => row.id === pendingUseSavedResets);
    if (!account) return;
    useShellStore.getState().clearPendingUseSavedResets();
    if (!account.useSavedResets) toggleAutoResets(account);
  }, [pendingUseSavedResets, accounts, toggleAutoResets]);

  // A card's Use a saved reset lands here with this Mac's account to use.
  const pendingUseSavedReset = useShellStore((s) => s.pendingUseSavedReset);
  useEffect(() => {
    if (!pendingUseSavedReset || pendingUseSavedReset.includes("@")) return;
    const account = accounts.find((row) => row.id === pendingUseSavedReset);
    if (!account) return;
    useShellStore.getState().clearPendingUseSavedReset();
    applySavedReset(account);
  }, [pendingUseSavedReset, accounts, applySavedReset]);

  // An account's reader sheet a card or the first mate named (`reader:<id>`):
  // it opens under that account's row, here or on a computer that runs work,
  // keeping a draft a card's button already put in it.
  const readerArrival = useShellStore((s) =>
    s.settingsItem?.section === "subscriptions"
      ? readerSheetAccount(s.settingsItem.item)
      : undefined,
  );
  // Call with no voice picked lands on the Live voice list, and Secrets' kept decision
  // model key on the Decisions list: each group takes the focus itself.
  const liveVoiceArrival = useShellStore(
    (s) =>
      s.settingsItem?.section === "subscriptions" &&
      (s.settingsItem.item === LIVE_VOICE_ITEM || s.settingsItem.item === DECISIONS_ITEM),
  );
  useEffect(() => {
    if (!liveVoiceArrival) return;
    useShellStore.getState().clearSettingsItem();
  }, [liveVoiceArrival]);
  useEffect(() => {
    if (readerArrival === undefined) return;
    useShellStore.getState().clearSettingsItem();
    if (useReaderSheet.getState().open !== readerArrival) openReaderSheet(readerArrival);
  }, [readerArrival]);

  // An account's budget sheet a card named (`budget:<id>`), opened under its row.
  const budgetArrival = useShellStore((s) =>
    s.settingsItem?.section === "subscriptions"
      ? budgetSheetAccount(s.settingsItem.item)
      : undefined,
  );
  useEffect(() => {
    if (budgetArrival === undefined) return;
    useShellStore.getState().clearSettingsItem();
    openBudgetSheet(budgetArrival);
  }, [budgetArrival]);

  /** An edit made in a form of its own, which stays open and says why it was not made. */
  const editInForm = (
    form: string,
    edit: () => Promise<unknown>,
    draw: SettingDraw<AccountView[]>,
  ) => accountsSave.orSay(editAccount(edit, draw, form), form);

  const chooseFirstmateAccount = (accountId: string) => {
    void accountSave.save(
      () => window.infinitary.settings.setFirstmateAccount(accountId),
      () => accountId,
    );
  };

  const useOnProjects = useUseOnProjects();

  const answerPrompt = (value: string | null) => {
    if (!prompt) return;
    if (value === null) cancelled.current = true;
    void window.infinitary.auth.replyPrompt(prompt.promptId, value);
    answeredSignInPrompt(prompt.promptId);
    setPrompt(null);
  };

  const providerOf = (id: string) => providers.find((provider) => provider.id === id);
  const accountOf = (id: string | undefined) => accounts.find((account) => account.id === id);
  // This computer's own sign-in, under whatever started it: the row signing
  // in again, or the Add account foot while the account is not listed yet
  // (its id is minted before the row exists).
  const flows: SignInView[] = [
    ...new Set([...Object.keys(notices), ...(prompt ? [prompt.providerId] : [])]),
  ].map((providerId) => {
    const notice = notices[providerId];
    const asked = prompt?.providerId === providerId ? prompt : undefined;
    const accountId = asked?.accountId ?? notice?.accountId;
    return {
      key: `${providerId}:${asked?.promptId ?? ""}`,
      providerId,
      ...(accountId ? { accountId } : {}),
      ...(notice ? { notice } : {}),
      ...(asked ? { prompt: asked } : {}),
    };
  });
  if (signInEnded)
    flows.push({
      key: `${signInEnded.providerId}:ended`,
      providerId: signInEnded.providerId,
      ...(signInEnded.accountId ? { accountId: signInEnded.accountId } : {}),
      ended: {
        outcome: "failed",
        error: signInEnded.text,
        ...(signInEnded.expired ? { expired: true } : {}),
      },
    });
  const actions: AccountActions = {
    signIn: async (account, options) => signIn(account, options),
    add: async (provider, type) => {
      setSignInEnded(null);
      startAdd(provider, type);
    },
    answer: (_flow, value) => answerPrompt(value),
    cancel: (flow) => (flow.prompt ? answerPrompt(null) : cancelSignIn()),
    close: () => setSignInEnded(null),
    newCode: async (flow) => {
      const account = accountOf(flow.accountId);
      const provider = providerOf(flow.providerId);
      if (account) signIn(account);
      else if (provider) startAdd(provider, "oauth", enterpriseHost);
    },
    rename: (account, label) =>
      editAccount(
        () => window.infinitary.accounts.rename(account.id, label),
        ACCOUNT_DRAWS.rename(account.id, label),
        rowAt(account.id, "name"),
      ),
    setEnabled: (account, enabled) =>
      editAccount(
        () => window.infinitary.accounts.setEnabled(account.id, enabled),
        ACCOUNT_DRAWS.setEnabled(account.id, enabled),
        rowAt(account.id, "on"),
      ),
    pin: (account) => {
      const pinned = account.pinned ? null : account.id;
      return editAccount(
        () => window.infinitary.accounts.pin(account.providerId, pinned),
        ACCOUNT_DRAWS.pin(account.providerId, pinned),
        rowAt(account.id, "pin"),
      );
    },
    tryAgain: (account) =>
      editAccount(
        () => window.infinitary.accounts.tryAgain(account.id),
        ACCOUNT_DRAWS.tryAgain(account.id),
        rowAt(account.id, "try-again"),
      ),
    keepGoing: (account) => {
      const on = !account.keepGoingOnCredits;
      return editAccount(
        () => window.infinitary.accounts.keepGoing(account.id, on),
        ACCOUNT_DRAWS.keepGoing(account.id, on),
        rowAt(account.id, "keep-going"),
      );
    },
    remove: (account) =>
      editAccount(
        () => window.infinitary.accounts.remove(account.id),
        ACCOUNT_DRAWS.remove(account.id),
        rowAt(account.id, "remove"),
      ),
    savedReset: applySavedReset,
    savedResets: toggleAutoResets,
    offerUseOn: (account) => ({
      projects: choicesForUseOn(useOnProjects, account.useOn),
      onSave: (projects) =>
        editInForm(
          `use-on:${account.id}`,
          () => window.infinitary.accounts.setUseOn(account.id, projects),
          ACCOUNT_DRAWS.setUseOn(account.id, projects),
        ),
    }),
    checkReader: (command) => window.infinitary.accounts.checkAllowanceReader(command),
    saveReader: (account, command) =>
      editInForm(
        `reader:${account.id}`,
        () => window.infinitary.accounts.setAllowanceReader(account.id, command),
        ACCOUNT_DRAWS.setReader(account.id, command),
      ),
    saveBudget: (account, budget) =>
      editInForm(
        `budget:${account.id}`,
        () => window.infinitary.accounts.setBudget(account.id, budget),
        ACCOUNT_DRAWS.setBudget(account.id, budget),
      ),
    enterprise: (flow) => {
      const provider = providerOf(flow.providerId);
      if (!provider || flow.ended || accountOf(flow.accountId)) return undefined;
      if (!catalogEntry(provider.id)?.codeSignIn?.enterprise) return undefined;
      return {
        ...(enterpriseHost ? { host: enterpriseHost } : {}),
        onUse: (host: string | null) => {
          restart.current = { provider, host: host ?? undefined };
          cancelSignIn();
        },
      };
    },
  };

  const recheckKeys = useCommandKeys("allowance.recheck");
  const computers = useDeviceSignIns();
  const readHere = snapshot !== null && snapshot.providers.length > 0;
  const readThere = computers.some((device) => device.signIns?.quota?.providers.length);
  const modelChecks = useModelChecks((state) => state.lines);
  const refreshQuota = () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    setError(null);
    void window.infinitary.quota
      .refresh()
      .then((next) => {
        setSnapshot(next);
        return slotSave.refresh(true);
      })
      .catch((caught) => {
        setError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        refreshInFlight.current = false;
        setRefreshing(false);
      });
  };

  const providerName = (id: string) =>
    providers.find((provider) => provider.id === id)?.name ?? catalogEntry(id)?.name ?? id;
  const quotaRowFor = (account: AccountView): QuotaProviderView | undefined =>
    snapshot?.providers.find((row) => row.accountId === account.id);
  const seatProvider =
    seatModel?.provider ?? accounts.find((account) => account.id === flagshipAccountId)?.providerId;
  const firstmateChoices = firstmateAccountChoices(
    orderedAccounts(accounts, providers),
    seatProvider,
    quotaRowFor,
    Date.now(),
  );
  const hasModels = (providerId: string) =>
    slots?.models.some((model) => model.provider === providerId) ?? false;

  return (
    <AccountSpendContext.Provider value={snapshot?.spend}>
      <div data-subscriptions>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "var(--space-4)",
            marginBottom: ROW_GAP,
          }}
        >
          <div style={LABEL_STYLE}>{m.settingsSubscriptionsHeading()}</div>
          {(readHere || readThere) && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                flexShrink: 0,
                fontFamily: "var(--font-ui)",
                fontSize: "var(--text-sm)",
                color: "var(--fg-3)",
                whiteSpace: "nowrap",
              }}
            >
              {readHere && (
                <span>
                  {m.settingsSubscriptionsAsOfTime({ time: clockOf(snapshot.fetchedAt) })}
                </span>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={refreshQuota}
                {...recheckKeys}
                pending={refreshing}
                pendingLabel={m.settingsSubscriptionsRefreshing()}
              >
                {m.settingsSubscriptionsRefresh()}
              </Button>
            </div>
          )}
        </div>
        <ComputerAccountGroups
          home={{
            label: place.This,
            why: computerTabWhy(
              accounts.map((account) =>
                groupRowView(account, quotaRowFor(account), Date.now(), false),
              ),
              null,
            ),
            panel: (tabbed) => (
              <>
                <AccountGroup
                  group={HOME_GROUP}
                  accounts={accounts}
                  providers={providers}
                  quotaRow={quotaRowFor}
                  flows={flows}
                  busyProviderId={busyProvider}
                  busyAccountId={busyAccount}
                  actions={actions}
                  errors={accountsSave.errors}
                  extras={(account) => ({
                    isFlagship: flagshipAccountId === account.id,
                    hasModels: hasModels(account.providerId),
                    refreshing,
                    onRetry: refreshQuota,
                    onShowModels: () => {
                      setModelsOpen(true);
                      setModelsFocus(account.id);
                    },
                    onResetSlots: () => {
                      void slotSave.save(
                        () => window.infinitary.models.resetSlots(account.providerId),
                        undefined,
                        RESET,
                      );
                    },
                    ...(offersModelCheck(account)
                      ? { onCheckModels: () => void checkModels(account) }
                      : {}),
                    ...(modelChecks[account.id] ? { modelCheck: modelChecks[account.id] } : {}),
                  })}
                  foot={{ providers, setup: { onInstalled: refresh } }}
                  inviteRename={inviteRename}
                  framed={!tabbed}
                />
                {/* On the tabs, the first mate's computer's own connections sit in its panel. */}
                <div className={tabbed ? "fm-computer-custom" : undefined}>
                  <CustomApiAccountsSection />
                </div>
              </>
            ),
          }}
        />
        <IntelligenceBoard
          firstmateModel={
            <FirstmateModelRow
              {...(seatProvider && firstmateChoices.length > 0
                ? {
                    account: {
                      providerName: providerName(seatProvider),
                      error: accountSave.error,
                      select: (
                        <FirstmateAccountSelect
                          choices={firstmateChoices}
                          chosen={flagshipAccountId}
                          onChoose={chooseFirstmateAccount}
                        />
                      ),
                    },
                  }
                : {})}
            />
          }
          models={
            // The slots and pins say whether the Live voice list sits inside the Models board
            // or alone, so the block waits for both: a list drawn alone and then again inside
            // the board loses the focus Call puts on it, which falls to the page.
            answered(slotSave) && answered(routingSave) ? (
              <ModelsSection
                accountsKey={decisionsAccountsKey}
                decisionsError={decisionSave.error}
                saving={Boolean(slotSave.working ?? decisionSave.working)}
                slots={slots}
                routing={routing}
                decisions={decisions}
                open={modelsOpen}
                onToggle={() => setModelsOpen((open) => !open)}
                focusAccountId={modelsFocus}
                onFocused={() => setModelsFocus(null)}
                onSaveRouting={saveRouting}
                routingError={routingSave.error}
                onSetSlotMembership={(key, slot, on, after) =>
                  slotSave.save(
                    () => window.infinitary.models.setSlotMembership(key, slot, on),
                    MODEL_DRAWS.membership(key, slot, on),
                    rowAt("", `level:${key}:${slot}`),
                    after,
                  )
                }
                onSetSpeed={(key, speed) =>
                  slotSave.save(
                    () => window.infinitary.models.setSpeed(key, speed),
                    MODEL_DRAWS.speed(key, speed),
                    rowAt("", `speed:${key}`),
                  )
                }
                onSetReasoning={(key, slot, level) =>
                  slotSave.save(
                    () =>
                      level === "persistent"
                        ? window.infinitary.models.setPersistentReasoning(key, slot)
                        : window.infinitary.models.setReasoning(key, slot, level),
                    MODEL_DRAWS.reasoning(key, slot, level),
                    rowAt("", `reasoning:${key}:${slot}`),
                  )
                }
                onResetSlots={() => {
                  void slotSave.save(() => window.infinitary.models.resetSlots(), undefined, RESET);
                }}
                onSetDecisions={(next, asks) =>
                  decisionSave.save(
                    () => window.infinitary.models.setDecisions(next),
                    asks ? undefined : DECISION_DRAWS.settings(next),
                    rowAt("", "answerer"),
                  )
                }
                onSetDecisionKey={(id, key) =>
                  decisionSave.save(
                    () => window.infinitary.models.setDecisionKey(id, key),
                    undefined,
                    KEY,
                  )
                }
                onRemoveDecisionKey={(id) => {
                  void decisionSave.save(
                    () => window.infinitary.models.removeDecisionKey(id),
                    DECISION_DRAWS.keyRemoved(id),
                    rowAt("", `key-removed:${id}`),
                  );
                }}
                onSetDecisionUse={(request) => {
                  void decisionSave.save(
                    () => window.infinitary.models.setDecisionUse(request),
                    DECISION_DRAWS.switched(request.id, request.on),
                    rowAt("", `use:${request.id}`),
                  );
                }}
              />
            ) : null
          }
          webSearch={<WebSearchSection accountsKey={webSearchAccountsKey(savedAccounts)} />}
          imageGeneration={
            <ImageGenerationSection accountsKey={imageAccountsKey(savedAccounts, snapshot)} />
          }
          videoGeneration={
            <VideoGenerationSection accountsKey={webSearchAccountsKey(savedAccounts)} />
          }
          additionalSettings={
            <>
              <CostLimitRow />
              <UsageConnectionRow />
              <SummaryPointRow />
              <SettingRow
                id="personal-resources"
                error={personalSave.error}
                title={PERSONAL_RESOURCES_WORDS.title}
                description={PERSONAL_RESOURCES_WORDS.description}
                detail={<PolicyLockedLine policy={policy} policyKey="disablePersonalResources" />}
                control={
                  personalOff ? (
                    <PolicyLockedValue>{m.settingsPolicyOff()}</PolicyLockedValue>
                  ) : (
                    <Switch
                      aria-label={PERSONAL_RESOURCES_WORDS.title}
                      checked={personalSave.value ?? false}
                      disabled={personalSave.value === null}
                      onChange={(enabled) =>
                        void personalSave.save(
                          () => window.infinitary.settings.setPersonalResources(enabled),
                          () => enabled,
                        )
                      }
                    />
                  )
                }
              />
            </>
          }
        />
        <SettingError error={slotSave.error} surface="model-slots" />
        {error && (
          <div
            role="alert"
            data-settings-error="subscriptions"
            style={{ marginTop: 12, fontSize: "var(--text-sm)", color: "var(--danger)" }}
          >
            {error}
          </div>
        )}
      </div>
    </AccountSpendContext.Provider>
  );
}
