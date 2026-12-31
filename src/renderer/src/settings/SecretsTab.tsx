import { hereAs } from "@shared/deviceNames";
import { FACT_GAP } from "@shared/factGap";
import { formatDate, formatList, formatTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { needsReference, secretName } from "@shared/secretNames";
import {
  secretsLocalRecoveryCannotConfirm,
  secretsRecoveryCannotConfirm,
} from "@shared/secretRecovery";
import {
  decisionWords,
  SECRET_COPY_WORDS,
  SECRET_ROW_ITEM,
  SECRETS_AREAS,
  SECRETS_CREW_OFF_WORDS,
  SECRETS_RECOVERY_WORDS,
  SECRETS_WORDS,
  type SecretConsumer,
  type SecretEntryInput,
  type SecretsView,
  secretEntryInputSchema,
  secretsCrewOff,
  secretsRestartWords,
} from "@shared/secrets";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useCommandKeys } from "../app/keyHints";
import {
  openCustomApis,
  openDecisionModels,
  openIntegrations,
  openLiveVoiceKey,
  openUsageConnection,
  openWebSearchServices,
} from "../app/shellCommands";
import { useShellStore } from "../app/store";
import { Badge, Button, Input, SecretField, WorkingMark } from "../design";
import { thisDesktop } from "../design/core/desktop";
import { useFirstMatePlace } from "../devices/useFirstMatePlace";
import { isView } from "../devices/viewWords";
import { ReadRound, windowReads } from "../plugins/reads/oneTime";
import {
  KeyringNotice,
  KeyringPasswordForm,
  SealRecoveryNotice,
  sealNotice,
} from "./KeyringPasswordForm";
import { PolicyLockedLine, useManagedPolicy } from "./policyLock";
import { alwaysAddRefusal, CrewUseChoice } from "./SecretCrewUse";
import { ProjectYeses, projectYesesOf } from "./SecretProjectYeses";
import { SecretQuestion, useKeptQuestion } from "./SecretQuestion";
import { History, historySummary } from "./SecretsHistory";
import { dayOf } from "./secretDays";
import { startSecretsMove } from "./secretsMove";
import {
  type Act,
  type Answer,
  type Ask,
  type Asked,
  type Asking,
  answeringOf,
  CONFIRM,
  cannotConfirmNote,
  KEEP,
  notInViews,
  useThere,
} from "./secretsPage";
import { secretsTabOf } from "./secretsTabOf";
import { LABEL_GAP, ROW_GAP, SECTION_GAP, SectionLabel, SettingError } from "./settingRows";
import { WebsiteSignInsSection } from "./WebsiteSignInsSection";
import "./integrations.css";
import "./secrets.css";

type Entry = SecretsView["entries"][number];
type Rule = SecretsView["rules"][number];
type Area = (typeof SECRETS_AREAS)[number]["value"];
/** A badge only when something is wrong; a working store says nothing about itself. */
const PROBLEM: Partial<Record<SecretsView["availability"], string>> = {
  get locked() {
    return m.settingsSecretsStorageLocked();
  },
  get unavailable() {
    return m.settingsSecretsStorageUnavailable();
  },
  get lost() {
    return m.settingsSecretsRecoveryNeeded();
  },
  get tampered() {
    return m.settingsSecretsPermissionsRecovery();
  },
};

/** The badge while the store lacks what a first key needs (docs/secrets.md, "When the store needs setting up"). */
const SETUP_PROBLEM: Record<NonNullable<SecretsView["setup"]>, () => string> = {
  "no-keyring": () => m.settingsSecretsStorageNoKeyring(),
  "no-store": () => m.settingsSecretsStorageNoStore(),
};

/**
 * Trusted application chrome only. No value is rendered back or passed to an
 * agent frame; Copy value asks the host to copy one, and the value never
 * reaches this page (docs/secrets.md, "Copying a value").
 */
export function SecretsTab() {
  const thisMac = useShellStore((s) => s.thisMac);
  const page = useShellStore((s) =>
    secretsTabOf({
      protectedStorage: s.secretsShown,
      sitesKept: s.secretsSitesOnly,
      thisMac: s.thisMac,
    }),
  );
  const place = useFirstMatePlace();
  if (page === "update-there" || page === "sites-only")
    return (
      <section className="fm-secrets" aria-label={SECRETS_WORDS.title}>
        <header className="fm-secrets-heading">
          <h2 data-secrets-heading="" tabIndex={-1}>
            {SECRETS_WORDS.title}
          </h2>
        </header>
        {page === "update-there" && isView(thisMac) ? (
          <p role="status" data-secrets-update-there="">
            {m.viewSecretsUpdateThere({ mac: thisMac.name })}
          </p>
        ) : (
          <p role="status" data-secrets-sites-only="">
            {m.settingsSecretsSitesOnly({ place: place.This })}
          </p>
        )}
        <WebsiteSignInsSection />
      </section>
    );
  return <SecretsPage />;
}

function SecretsPage() {
  const there = useThere();
  const [home, setView] = useState<SecretsView | null>(null);
  const { view, keep, settle } = useKeptQuestion(home);
  // A read's failure and an action's are kept apart, so a read that works never hides a failed action.
  const [readError, setReadError] = useState<string | null>(null);
  const [actError, setActError] = useState<string | null>(null);
  const [pairedCopyMessage, setPairedCopyMessage] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [managing, setManaging] = useState(false);
  const managementBack = useRef<HTMLButtonElement>(null);
  const managementTrigger = useRef<HTMLButtonElement | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<Area>>(new Set());
  const [editing, setEditing] = useState<Entry | "new" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const searchId = useId();
  const moveKeys = useCommandKeys("secrets.move");
  const entryTrigger = useRef<HTMLButtonElement | null>(null);
  const returnEntryFocus = useRef(false);
  const root = useRef<HTMLElement>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const questionTrigger = useRef<string | null>(null);
  const focusAfter = useRef<(() => HTMLElement | null | undefined) | null>(null);
  const question = view?.question ?? null;
  const openQuestion = useRef(question);
  openQuestion.current = question;
  // Leaving Settings drops an open question: its Keep pass changes nothing.
  useEffect(
    () => () => {
      const open = openQuestion.current;
      if (open)
        void window.infinitary.secrets
          .action({ kind: "answer", pass: open.keep.pass })
          .catch(() => undefined);
    },
    [],
  );
  useLayoutEffect(() => {
    const pick = focusAfter.current;
    if (!pick || question) return;
    focusAfter.current = null;
    // Only focus the question took with it: a person who moved on keeps where they are.
    const active = root.current?.ownerDocument.activeElement;
    if (active && active !== active.ownerDocument.body && active.isConnected) return;
    pick()?.focus();
  }, [question]);
  useLayoutEffect(() => {
    if (editing !== null || !returnEntryFocus.current) return;
    returnEntryFocus.current = false;
    // The replacement may no longer match the search. Choose after React's
    // commit, never in a frame that can still contain the about-to-be-removed row.
    if (entryTrigger.current?.isConnected) entryTrigger.current.focus();
    else root.current?.querySelector<HTMLButtonElement>("[data-secret-add]")?.focus();
  }, [editing]);
  useLayoutEffect(() => {
    if (managing) managementBack.current?.focus();
    else if (managementTrigger.current) {
      const trigger = managementTrigger.current;
      managementTrigger.current = null;
      (trigger.isConnected
        ? trigger
        : root.current?.querySelector<HTMLElement>("[data-secrets-heading]")
      )?.focus();
    }
  }, [managing]);
  const live = useRef(true);
  // Every read clears the unavailable line a failed read left, so a page that recovers says so.
  const refresh = useCallback(async (round = new ReadRound()) => {
    try {
      const next = await round.ask("inf:secrets:view", [], () => window.infinitary.secrets.view());
      if (!live.current) return;
      setView(next);
      setReadError(null);
      // Move from another tool reads the store's, so it starts as soon as this page offers it.
      useShellStore.setState({ secretsCrewOff: secretsCrewOff(next) });
    } catch {
      if (live.current) setReadError(SECRETS_WORDS.unavailable);
    }
  }, []);
  useEffect(() => {
    live.current = true;
    void refresh();
    const off = window.infinitary.secrets.onChange(() => void refresh());
    return () => {
      live.current = false;
      off();
    };
  }, [refresh]);
  useEffect(() => windowReads.follow(refresh), [refresh]);
  // Back in the window from Windows Settings, the words about a missing password come down once there is one;
  // back from unlocking the store elsewhere, such as GNOME Keyring after an automatic login, its secrets come back.
  const noPassword = view?.noPassword === true;
  const unopened =
    view?.copyLocked ||
    view?.availability === "locked" ||
    view?.availability === "lost" ||
    view?.availability === "unavailable";
  useEffect(() => {
    if (!noPassword && !unopened) return;
    const back = () => void refresh();
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [noPassword, unopened, refresh]);
  const act: Act = async (press, input) => {
    setActError(null);
    setPairedCopyMessage(null);
    setBusy(press);
    if (press === KEEP && input.kind === "answer") keep(input.pass);
    try {
      const next = await window.infinitary.secrets.action(input);
      // A home refresh knows the authorization, not the paired clipboard's outcome.
      if (there !== null && view?.pairedCopyHere && input.kind === "copy")
        setPairedCopyMessage(next.message);
      setView(next);
      setReadError(null);
      if (next.offeredCard) {
        const shell = useShellStore.getState();
        shell.setView("home");
        shell.focusCard(next.offeredCard);
      }
    } catch {
      setActError(SECRETS_WORDS.unavailable);
    } finally {
      if (press === KEEP) settle();
      setBusy((now) => (now === press ? null : now));
    }
  };
  const ask: Ask = (action, asks, at) => {
    questionTrigger.current = asks;
    setAsked({ at, asks });
    void act(asks, action);
  };
  const answer: Answer = (pass, confirmed) => {
    const asks = questionTrigger.current;
    const forgetting = confirmed && question?.about.kind === "forget";
    // After Forget the row is gone: focus the next secret, or Add secret when none is left.
    const row = forgetting
      ? root.current?.querySelector("[data-secret-question]")?.closest("li")
      : null;
    const next = row?.nextElementSibling ?? row?.previousElementSibling ?? null;
    focusAfter.current = forgetting
      ? () =>
          (next?.isConnected ? next.querySelector<HTMLElement>("summary") : null) ??
          root.current?.querySelector<HTMLElement>("[data-secret-add]")
      : () =>
          (asks
            ? root.current?.querySelector<HTMLElement>(
                `[data-secret-asks="${CSS.escape(asks)}"] :is(button, input:checked)`,
              )
            : null) ?? root.current?.querySelector<HTMLElement>("[data-secrets-heading]");
    void act(confirmed ? CONFIRM : KEEP, { kind: "answer", pass });
  };
  /** Closing the row or area a question sits in drops it, and changes nothing. */
  const drop = (at: string) => {
    if (question && asked?.at === at) {
      focusAfter.current = null;
      void act(KEEP, { kind: "answer", pass: question.keep.pass });
    }
  };
  const beginEntry = (entry: Entry | "new", trigger: HTMLButtonElement) => {
    setPairedCopyMessage(null);
    entryTrigger.current = trigger;
    setEditing(entry);
  };
  const finishEntry = () => {
    returnEntryFocus.current = true;
    setEditing(null);
  };
  const toggleArea = (area: Area, open: boolean) => {
    if (!open) drop(area);
    setOpened((current) => {
      if (current.has(area) === open) return current;
      const next = new Set(current);
      if (open) next.add(area);
      else next.delete(area);
      return next;
    });
  };
  const openManagement = (trigger: HTMLButtonElement, recovery = false) => {
    if (asked) drop(asked.at);
    managementTrigger.current = trigger;
    setOpened(new Set(recovery ? ["copy"] : []));
    setManaging(true);
  };
  // A page a card or a panel named (`settingsItem`): Manage opens on that
  // page, as its own row's click opens it.
  const arrival = useShellStore((s) =>
    s.settingsItem?.section === "secrets" ? s.settingsItem.item : null,
  );
  // A secret's row the first mate's offer named (`secret:` and its name or
  // reference) opens once the list is read; a name that matches nothing
  // leaves Secrets as it is.
  const [rowArrival, setRowArrival] = useState<string | null>(null);
  useEffect(() => {
    if (arrival === null) return;
    useShellStore.getState().clearSettingsItem();
    if (arrival.startsWith(SECRET_ROW_ITEM)) {
      setRowArrival(arrival.slice(SECRET_ROW_ITEM.length).trim());
      return;
    }
    const area = SECRETS_AREAS.find((option) => option.value === arrival)?.value;
    if (!area) return;
    setOpened(new Set([area]));
    setManaging(true);
  }, [arrival]);
  useEffect(() => {
    if (rowArrival === null || !view) return;
    setRowArrival(null);
    const named = rowArrival.toLocaleLowerCase();
    const entry =
      view.entries.find((candidate) => candidate.ref === rowArrival) ??
      view.entries.find((candidate) => candidate.label.toLocaleLowerCase() === named);
    if (!entry) return;
    setSearch("");
    setManaging(false);
    // The row exists once Manage has closed and the search no longer hides it.
    requestAnimationFrame(() => {
      const row = root.current?.querySelector<HTMLDetailsElement>(
        `[data-secret-row="${CSS.escape(entry.ref)}"] > details`,
      );
      if (!row) return;
      row.open = true;
      row.querySelector<HTMLElement>("summary")?.focus();
    });
  }, [rowArrival, view]);
  const leaveManagement = () => {
    if (asked) drop(asked.at);
    setManaging(false);
  };
  const all = view?.entries ?? [];
  const query = search.trim().toLocaleLowerCase();
  const entries = all
    .filter((entry) =>
      [entry.label, entry.environment, entry.lastTask ?? ""]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query),
    )
    .sort((a, b) => a.label.localeCompare(b.label) || a.ref.localeCompare(b.ref));
  // A store with no keyring, or no store, keeps nothing yet: Add waits for its setup.
  const setup = view?.setup;
  // Setting storage up is the first mate's computer's own, so a window there adds nothing before it.
  const setUpThere = there !== null && view?.availability === "uninitialized";
  const canWrite =
    (view?.availability === "available" ||
      (view?.availability === "uninitialized" && !setUpThere)) &&
    !setup;
  const notEnabled = view?.availability === "not-enabled";
  const recover = view?.seal === "recover";
  const recoveryCannotConfirm = view ? secretsRecoveryCannotConfirm(view) : false;
  const recoveryNeeded =
    view?.availability === "lost" ||
    view?.availability === "tampered" ||
    view?.seal === "no-copy" ||
    (recover && !view?.restart && there === null && !recoveryCannotConfirm);
  const recoveryActions = recoveryNeeded && (
    <>
      <Button
        variant="secondary"
        onClick={(event) =>
          managing ? toggleArea("copy", true) : openManagement(event.currentTarget, true)
        }
      >
        {SECRETS_RECOVERY_WORDS.options}
      </Button>
      <Button
        variant="secondary"
        pending={busy === "start-over"}
        off={
          (there !== null && !view?.signedRecoveryHere) || recoveryCannotConfirm || busy !== null
        }
        aria-description={SECRETS_RECOVERY_WORDS.startOverNote}
        note={
          view?.signedRecoveryHere
            ? undefined
            : view?.signedRecoveryHere === false
              ? m.secretsNeedApprover()
              : recoveryCannotConfirm
                ? cannotConfirmNote(there)
                : notInViews(there)
        }
        onClick={() => void act("start-over", { kind: "start-over" })}
      >
        {SECRETS_RECOVERY_WORDS.startOverButton}
      </Button>
    </>
  );
  const problem = view?.unanswered
    ? m.settingsSecretsStorageUnanswered()
    : setup
      ? SETUP_PROBLEM[setup]()
      : view
        ? PROBLEM[view.availability]
        : undefined;
  const unlockNotice = view && (
    <KeyringNotice
      view={view}
      there={there}
      busy={busy === (view.unanswered ? "check" : "unlock")}
      onlyThere={notInViews(there)}
      check={() => {
        setBusy("check");
        void refresh().finally(() => setBusy((now) => (now === "check" ? null : now)));
      }}
      unlock={(password) => act("unlock", { kind: "unlock", ...(password ? { password } : {}) })}
    />
  );
  const entryNote = setUpThere
    ? notInViews(there)
    : !canWrite
      ? SECRETS_WORDS.unavailable
      : editing
        ? m.settingsSecretsFinishForm()
        : undefined;
  // Where no use can be allowed, nothing the crew could use is added here
  // (docs/secrets.md, "On a computer that cannot confirm you").
  const crewOff = view ? secretsCrewOff(view) : false;
  const confirmsElsewhere = canWrite && view?.allows === "elsewhere";
  const waiting = (view?.uses ?? []).filter((use) => use.state === "waiting");
  const message = pairedCopyMessage ?? view?.message;
  return (
    <section
      ref={root}
      className="fm-secrets"
      aria-label={SECRETS_WORDS.title}
      style={
        {
          "--secret-row-gap": ROW_GAP,
          "--secret-section-gap": SECTION_GAP,
          "--secret-label-gap": LABEL_GAP,
        } as React.CSSProperties
      }
    >
      <header className="fm-secrets-heading">
        <h2 data-secrets-heading="" tabIndex={-1}>
          {SECRETS_WORDS.title}
        </h2>
        {problem && <Badge tone="warn">{problem}</Badge>}
      </header>
      {notEnabled ? (
        <div className="fm-secrets-empty">
          <p role="status">{SECRETS_WORDS.disabled}</p>
        </div>
      ) : !view ? (
        <p role="status">{m.settingsSecretsReading()}</p>
      ) : (
        <>
          {message && !view.copyLocked && (canWrite || recoveryNeeded) && (
            <p role="status">{message}</p>
          )}
          {view.question?.handedOff && view.signedRemovalsHere && (
            <SecretQuestion
              question={view.question}
              {...answeringOf({ busy, asked })}
              onAnswer={answer}
            />
          )}
          {view.copyLocked && unlockNotice}
          {recoveryNeeded ? (
            <div className="fm-secrets-notice">
              {view.seal === "no-copy" && <p>{sealNotice(view.seal)}</p>}
              {recover ? (
                <KeyringPasswordForm
                  create={false}
                  recover
                  busy={busy === "unlock"}
                  onSend={(password) => act("unlock", { kind: "unlock", password })}
                >
                  {recoveryActions}
                </KeyringPasswordForm>
              ) : recoveryCannotConfirm ? (
                <p data-secrets-recovery-cannot-confirm="">
                  {SECRETS_RECOVERY_WORDS.cannotConfirm(there)}{" "}
                  {view.noPassword
                    ? hereAs(SECRETS_CREW_OFF_WORDS.noPassword, there)
                    : hereAs(SECRETS_CREW_OFF_WORDS.wayOut(view.install), there)}
                </p>
              ) : (
                view.seal !== "no-copy" && <p>{SECRETS_RECOVERY_WORDS.needed(there)}</p>
              )}
              {!recover && <div className="fm-secrets-actions">{recoveryActions}</div>}
              <p className="fm-secrets-muted fm-secrets-consequence">
                {SECRETS_RECOVERY_WORDS.startOverNote}
              </p>
            </div>
          ) : (recover || view.seal === "unavailable") && !view.restart ? (
            <SealRecoveryNotice
              view={view}
              busy={busy === "unlock"}
              onSend={(password) => act("unlock", { kind: "unlock", password })}
            />
          ) : view.restart ? (
            // Only Infinitary's next start reconciles the write that stopped Secrets, so no Unlock is offered.
            <div className="fm-secrets-notice" data-secrets-restart="">
              <p>{secretsRestartWords(there)}</p>
              {/* Unlock sent from an older window answers with these same words. */}
              {view.message && view.message !== secretsRestartWords(there) && (
                <p role="status" className="fm-secrets-locked-said">
                  {view.message}
                </p>
              )}
            </div>
          ) : (
            !view.copyLocked && !canWrite && (!setUpThere || setup !== undefined) && unlockNotice
          )}
          {crewOff && (
            <div className="fm-secrets-notice" data-secrets-crew-off="">
              <div className="fm-secrets-crew-off">
                <p className="fm-secrets-crew-off-title">
                  {hereAs(SECRETS_CREW_OFF_WORDS.title, there)}
                </p>
                <p>
                  {hereAs(SECRETS_CREW_OFF_WORDS.body, there)}{" "}
                  {hereAs(
                    view.noPassword
                      ? `${SECRETS_CREW_OFF_WORDS.noPassword} ${SECRETS_CREW_OFF_WORDS.approver}`
                      : SECRETS_CREW_OFF_WORDS.wayOut(view.install, view.desktop),
                    there,
                  )}
                </p>
              </div>
            </div>
          )}
          {waiting.map((use) => (
            <div key={use.request} className="fm-secrets-notice" data-secret-waiting="">
              <p>
                {SECRETS_WORDS.waitingFor(
                  use.secrets.length
                    ? use.secrets.map((secret) => secretName(all, secret.ref)).join(", ")
                    : use.recipient || SECRETS_WORDS.title,
                )}
              </p>
              <Button
                variant="secondary"
                pending={busy === `review:${use.request}`}
                off={busy !== null}
                onClick={() =>
                  void act(`review:${use.request}`, { kind: "review-use", request: use.request })
                }
              >
                {SECRETS_WORDS.waiting}
              </Button>
              <Button
                variant="secondary"
                pending={busy === `cancel:${use.request}`}
                off={busy !== null}
                onClick={() =>
                  void act(`cancel:${use.request}`, { kind: "cancel-use", request: use.request })
                }
              >
                {m.settingsSecretsCancelRequest()}
              </Button>
            </div>
          ))}
          <div hidden={managing} className="fm-secrets-collection">
            <SectionLabel>
              {SECRETS_WORDS.protected}
              {!problem && <>{`${FACT_GAP}${all.length}`}</>}
            </SectionLabel>
            {!problem && (
              <p className="fm-secrets-muted">
                {view.seal === "user" || view.seal === "device"
                  ? sealNotice(view.seal)
                  : crewOff
                    ? hereAs(SECRETS_CREW_OFF_WORDS.custody, there)
                    : there !== null
                      ? m.settingsSecretsCustodyThere({ mac: there })
                      : SECRETS_WORDS.custody(thisDesktop().mac)}
              </p>
            )}
            {confirmsElsewhere && (
              <p className="fm-secrets-muted" data-secrets-confirm-elsewhere="">
                {hereAs(
                  SECRETS_CREW_OFF_WORDS.elsewhere(
                    formatList(
                      view.devices.map((device) => device.label),
                      "or",
                    ),
                  ),
                  there,
                )}
              </p>
            )}
            {confirmsElsewhere && there === null && view?.removalMac && (
              <p className="fm-secrets-muted">
                {m.settingsSecretsRemovalStartsHere({ mac: view.removalMac })}
              </p>
            )}
            <div className="fm-secrets-toolbar">
              {all.length > 0 && (
                <label htmlFor={searchId} className="fm-secrets-grow">
                  <span className="fm-secrets-visually-hidden">{SECRETS_WORDS.search}</span>
                  <Input
                    id={searchId}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={SECRETS_WORDS.search}
                  />
                </label>
              )}
              <Button
                data-secret-add=""
                variant={editing ? "secondary" : "primary"}
                off={!canWrite || editing !== null || crewOff}
                note={crewOff && !setUpThere ? cannotConfirmNote(there) : entryNote}
                onClick={(event) => beginEntry("new", event.currentTarget)}
              >
                {SECRETS_WORDS.add}
              </Button>
              <Button
                variant="secondary"
                data-secrets-move=""
                off={!canWrite || crewOff}
                note={!canWrite ? entryNote : crewOff ? cannotConfirmNote(there) : undefined}
                {...moveKeys}
                onClick={() => startSecretsMove()}
              >
                {m.settingsSecretsMove()}
              </Button>
            </div>
            {editing && (
              <SecureEntry
                key={editing === "new" ? "new" : editing.ref}
                entry={editing === "new" ? undefined : editing}
                alwaysOffered={view.alwaysAllowed !== undefined}
                alwaysRefusal={alwaysAddRefusal(view, there)}
                onCancel={finishEntry}
                onSaved={(next) => {
                  setView(next);
                  finishEntry();
                }}
              />
            )}
            <div className="fm-settings-list" data-secrets-keys>
              {entries.length === 0 ? (
                <div className="fm-secrets-empty">
                  <p>
                    {all.length
                      ? SECRETS_WORDS.noMatch
                      : canWrite || setUpThere
                        ? SECRETS_WORDS.noneYet
                        : SECRETS_WORDS.waitingStorage}
                  </p>
                </div>
              ) : (
                <ul className="fm-secrets-entries">
                  {entries.map((entry) => (
                    <SecretRow
                      key={entry.ref}
                      entry={entry}
                      asking={{ view, asked, ask, answer, busy }}
                      onClose={() => drop(`row:${entry.ref}`)}
                      act={act}
                      canWrite={canWrite}
                      entryNote={entryNote}
                      onReplace={(trigger) => beginEntry(entry, trigger)}
                    />
                  ))}
                </ul>
              )}
              <button
                type="button"
                className="fm-settings-list-line"
                data-secrets-management=""
                disabled={busy !== null || editing !== null}
                onClick={(event) => openManagement(event.currentTarget)}
              >
                <span>{SECRETS_WORDS.management}</span>
              </button>
            </div>
          </div>
          {managing && (
            <div className="fm-secrets-collection">
              <Button
                ref={managementBack}
                variant="ghost"
                size="sm"
                data-secrets-management-back=""
                onClick={leaveManagement}
              >
                <span aria-hidden="true">‹</span> {SECRETS_WORDS.title}
              </Button>
              <h3>{SECRETS_WORDS.management}</h3>
              <div className="fm-secrets-group">
                <SectionLabel>{SECRETS_WORDS.access}</SectionLabel>
                <div className="fm-settings-list">
                  <QuietRow
                    area="decisions"
                    summary={view.rules.length ? String(view.rules.length) : ""}
                    open={opened.has("decisions")}
                    onToggle={toggleArea}
                  >
                    <section className="fm-secrets-area" aria-label={SECRETS_WORDS.decisionsRegion}>
                      <Decisions
                        rules={view.rules}
                        at="decisions"
                        asking={{ view, asked, ask, answer, busy }}
                      />
                    </section>
                  </QuietRow>
                  <QuietRow
                    area="phone"
                    summary={
                      view.devices.length
                        ? view.devices.map((device) => device.label).join(", ")
                        : SECRETS_WORDS.noPhone
                    }
                    open={opened.has("phone")}
                    onToggle={toggleArea}
                  >
                    <ApprovalDevices asking={{ view, asked, ask, answer, busy }} />
                  </QuietRow>
                </div>
              </div>
              <div className="fm-secrets-group">
                <SectionLabel>{SECRETS_WORDS.historyAndRecovery}</SectionLabel>
                <div className="fm-settings-list">
                  <QuietRow
                    area="history"
                    summary={historySummary(view.history)}
                    open={opened.has("history")}
                    onToggle={toggleArea}
                  >
                    <History asking={{ view, asked, ask, answer, busy }} refresh={refresh} />
                  </QuietRow>
                  <QuietRow area="copy" summary="" open={opened.has("copy")} onToggle={toggleArea}>
                    <Recovery view={view} act={act} busy={busy} editing={editing !== null} />
                  </QuietRow>
                </div>
              </div>
            </div>
          )}
        </>
      )}
      <SettingError error={actError ?? readError} surface="secrets" />
      {/* Last, in every storage state: the sign-ins keep their own storage
          (docs/task-browser.md, "Signed-in sites"). */}
      <div hidden={managing && !notEnabled}>
        <WebsiteSignInsSection />
      </div>
    </section>
  );
}

function lastCopyStatus(at: number, item: SecretsView["history"][number] | undefined): string {
  const when = formatDate(at, { month: "short", day: "numeric" });
  if (!item?.copied || !item.computer) return SECRET_COPY_WORDS.copiedOn(when);
  return item.approval === "remote"
    ? m.settingsSecretsCopyAuthorizedDate({ when })
    : m.settingsSecretsCopyRequestedDate({ when });
}

function SecretRow({
  entry,
  asking,
  onClose,
  act,
  canWrite,
  entryNote,
  onReplace,
}: {
  entry: Entry;
  asking: Asking;
  onClose: () => void;
  act: Act;
  canWrite: boolean;
  entryNote: string | undefined;
  onReplace: (trigger: HTMLButtonElement) => void;
}) {
  const { view } = asking;
  const uses = view.uses.filter((use) => use.secrets.some((secret) => secret.ref === entry.ref));
  const reads = view.reads.filter((read) => read.secrets.includes(entry.ref));
  const allowances = (view.allowances ?? []).filter((kept) => kept.secrets.includes(entry.ref));
  const rules = view.rules.filter((rule) => rule.secret === entry.ref);
  // The row's last use is the newest that gave the secret out, so a newer
  // request that never ran may follow it in the history.
  const latestCopy = entry.lastCopied
    ? view.history.findLast(
        (item) =>
          item.copied && item.secrets.includes(entry.ref) && item.requestedAt === entry.lastRequest,
      )
    : undefined;
  const usage = uses.some((use) => use.state === "executing")
    ? SECRETS_WORDS.inUse
    : uses.some((use) => use.state === "waiting")
      ? SECRETS_WORDS.waitingRow
      : entry.lastRequest === null
        ? SECRETS_WORDS.notUsed
        : entry.lastCopied
          ? lastCopyStatus(entry.lastRequest, latestCopy)
          : SECRETS_WORDS.used(dayOf(entry.lastRequest), entry.lastTask);
  const projects = projectYesesOf(view, entry.ref).length;
  const status = view.alwaysOff
    ? usage
    : (view.alwaysAllowed ?? []).includes(entry.ref)
      ? m.settingsSecretsAlwaysStatus({ status: usage })
      : projects > 0
        ? m.settingsSecretsProjectsStatus({ count: projects, status: usage })
        : usage;
  return (
    <li className="fm-secrets-key" data-secret-row={entry.ref}>
      <details
        className="fm-secrets-entry"
        onToggle={(event) => {
          if (!event.currentTarget.open) onClose();
        }}
      >
        <summary className="fm-settings-list-line">
          <span className="fm-secrets-key-name">
            <strong>{entry.label}</strong>
            {entry.environment && (
              <span className="fm-secrets-entry-environment">{entry.environment}</span>
            )}
            {needsReference(view.entries, entry) && (
              <span className="fm-secrets-entry-reference fm-secrets-mono">{entry.ref}</span>
            )}
          </span>
          <span className="fm-secrets-key-status" data-secret-status>
            {status}
          </span>
        </summary>
        <div className="fm-secrets-key-body">
          {entry.kept && entry.unnamed ? (
            <LeftOver entry={entry} asking={asking} canWrite={canWrite} />
          ) : entry.kept && entry.consumer ? (
            <KeptForConnection consumer={entry.consumer} />
          ) : entry.kept ? (
            <>
              <ProjectYeses entry={entry} asking={asking} act={act} />
              <Kept
                forProgram={entry.forProgram === true}
                copy={
                  entry.forProgram ? (
                    <CopyValue entry={entry} view={view} act={act} busy={asking.busy} />
                  ) : null
                }
              />
            </>
          ) : (
            <OwnSecret
              entry={entry}
              asking={asking}
              canWrite={canWrite}
              entryNote={entryNote}
              onReplace={onReplace}
              rules={rules}
              projects={<ProjectYeses entry={entry} asking={asking} act={act} />}
              copy={<CopyValue entry={entry} view={view} act={act} busy={asking.busy} />}
            />
          )}
          <CopiedLine entry={entry} view={view} act={act} busy={asking.busy} />
        </div>
      </details>
      {reads.map((read) => (
        <div key={read.id} className="fm-secrets-key-read">
          <span>{SECRETS_WORDS.readingUntil(timeOf(read.expires))}</span>
          <Button
            variant="secondary"
            pending={asking.busy === `read:${read.id}`}
            onClick={() => void act(`read:${read.id}`, { kind: "end-read", id: read.id })}
          >
            {SECRETS_WORDS.end}
          </Button>
        </div>
      ))}
      {allowances.map((kept) => (
        <div key={kept.id} className="fm-secrets-key-read">
          <span>
            {kept.computer
              ? m.settingsSecretsAllowedForTaskRowOn({
                  task: kept.task,
                  computer: kept.computer,
                  secrets: formatList(kept.secrets.map((ref) => secretName(view.entries, ref))),
                })
              : m.settingsSecretsAllowedForTaskRow({
                  task: kept.task,
                  secrets: formatList(kept.secrets.map((ref) => secretName(view.entries, ref))),
                })}
          </span>
          <Button
            variant="secondary"
            pending={asking.busy === `allowance:${kept.id}`}
            onClick={() => void act(`allowance:${kept.id}`, { kind: "end-allowance", id: kept.id })}
          >
            {m.settingsSecretsEndAllowance()}
          </Button>
        </div>
      ))}
    </li>
  );
}

/** The captain's own secret: Replace, Forget and its saved decisions; Forget asks on this row. */
function OwnSecret({
  entry,
  asking,
  canWrite,
  entryNote,
  onReplace,
  rules,
  projects,
  copy,
}: {
  entry: Entry;
  asking: Asking;
  canWrite: boolean;
  entryNote: string | undefined;
  onReplace: (trigger: HTMLButtonElement) => void;
  rules: SecretsView["rules"];
  projects: React.ReactNode;
  copy: React.ReactNode;
}) {
  const { view, busy } = asking;
  const at = `row:${entry.ref}`;
  const question =
    view.question?.about.kind === "forget" && view.question.about.ref === entry.ref
      ? view.question
      : null;
  const always =
    !view.question?.handedOff &&
    view.question?.about.kind === "always" &&
    view.question.about.ref === entry.ref
      ? view.question
      : null;
  return (
    <>
      {always ? (
        <SecretQuestion question={always} {...answeringOf(asking)} onAnswer={asking.answer} first />
      ) : (
        !question && view.alwaysAllowed !== undefined && <CrewUse entry={entry} asking={asking} />
      )}
      {projects}
      {question ? (
        <SecretQuestion question={question} {...answeringOf(asking)} onAnswer={asking.answer} />
      ) : (
        <div className="fm-secrets-actions">
          {copy}
          <Button
            variant="secondary"
            off={!canWrite || entryNote !== undefined}
            note={entryNote}
            onClick={(event) => onReplace(event.currentTarget)}
          >
            {SECRETS_WORDS.replace}
          </Button>
          <span data-secret-asks={`forget:${entry.ref}`}>
            <Button
              variant="ghost"
              off={busy !== null || !canWrite}
              note={
                !canWrite
                  ? SECRETS_WORDS.unavailable
                  : busy !== null
                    ? m.settingsSecretsWaitForChange()
                    : undefined
              }
              onClick={() =>
                asking.ask({ kind: "forget", ref: entry.ref }, `forget:${entry.ref}`, at)
              }
            >
              {SECRETS_WORDS.forget}
            </Button>
          </span>
          {busy === `forget:${entry.ref}` && <WorkingMark />}
        </div>
      )}
      {rules.length > 0 && <Decisions rules={rules} at={at} asking={asking} />}
    </>
  );
}

/**
 * A secret's crew use. Either choice asks on this row first, Always allowed
 * saying what it gives away, and then confirms you in the approving window.
 */
function CrewUse({ entry, asking }: { entry: Entry; asking: Asking }) {
  const { view, busy } = asking;
  const there = useThere();
  const policy = useManagedPolicy();
  const on = (view.alwaysAllowed ?? []).includes(entry.ref);
  const refusal = view.alwaysOff
    ? m.settingsSecretsAlwaysPolicyOff()
    : view.availability !== "available"
      ? SECRETS_WORDS.unavailable
      : on
        ? removalRefusal(view, there)
        : there !== null
          ? view.signedSettingsHere
            ? undefined
            : m.settingsSecretsAlwaysOnlyThere({ mac: there })
          : (view.allows ?? "here") === "here"
            ? undefined
            : SECRETS_CREW_OFF_WORDS.note;
  const asks = `always:${entry.ref}`;
  return (
    <div className="fm-secrets-crew-use" data-secret-crew-use={entry.ref} data-secret-asks={asks}>
      <CrewUseChoice
        always={on}
        policyOff={view.alwaysOff}
        refusal={refusal ?? (busy !== null ? m.settingsSecretsWaitForChange() : undefined)}
        working={busy === asks}
        onChoose={(always) =>
          asking.ask(
            { kind: always ? "always-on" : "always-off", ref: entry.ref },
            asks,
            `row:${entry.ref}`,
          )
        }
      />
      {view.alwaysOff && (
        <PolicyLockedLine policy={policy} policyKey="disableSecretsWithoutAsking" />
      )}
    </div>
  );
}

/**
 * A key the app keeps for one of its own services, changed where it was made
 * (docs/secrets.md, "App sign-ins", "Programs that keep running"): a sign-in
 * made in Integrations, or a key given with a server added there. Signing in
 * or giving the key was the consent, so it has no Replace, Forget or
 * decisions here.
 */
function Kept({ forProgram, copy }: { forProgram: boolean; copy: React.ReactNode }) {
  return (
    <div className="fm-secrets-kept" data-secrets-kept>
      <p className="fm-secrets-kept-note">
        {forProgram ? m.settingsSecretsKeptForProgram() : m.settingsSecretsKeptSignIn()}
      </p>
      <div className="fm-secrets-actions">
        {copy}
        <Button variant="secondary" onClick={openIntegrations}>
          {m.settingsSecretsManageInIntegrations()}
        </Button>
      </div>
    </div>
  );
}

/** What each app service's kept entry says, and where in Settings it is managed. */
const KEPT_FOR: Record<
  SecretConsumer,
  { note: () => string; open: () => void; where?: () => string }
> = {
  "usage-report": { note: m.settingsSecretsKeptUsageReport, open: openUsageConnection },
  "web-search": { note: m.settingsSecretsKeptWebSearch, open: openWebSearchServices },
  "decision-models": { note: m.settingsSecretsKeptDecisionModels, open: openDecisionModels },
  "live-voice": { note: m.settingsSecretsKeptLiveVoice, open: openLiveVoiceKey },
  "custom-api": { note: m.settingsSecretsKeptCustomApi, open: openCustomApis },
  "cloud-sandboxes": {
    note: m.settingsSecretsKeptCloud,
    open: openIntegrations,
    where: m.settingsSecretsManageInIntegrations,
  },
};

/**
 * A reporting connection's header, a search service's key, a decision
 * model's key, a custom API's key or a cloud provider's key given from Secrets
 * (docs/secrets.md, "App sign-ins"): saving the connection, adding the
 * service, turning the model on with its key in Settings → Intelligence,
 * connecting the account in Settings → Integrations or pressing Allow on the
 * give's card was the consent, and it is changed or removed there.
 */
function KeptForConnection({ consumer }: { consumer: SecretConsumer }) {
  const kept = KEPT_FOR[consumer];
  return (
    <div className="fm-secrets-kept" data-secrets-kept={consumer}>
      <p className="fm-secrets-kept-note">{kept.note()}</p>
      <div className="fm-secrets-actions">
        <Button variant="secondary" onClick={kept.open}>
          {(kept.where ?? m.settingsSecretsManageInIntelligence)()}
        </Button>
      </div>
    </div>
  );
}

/**
 * A service's hidden entry its saved settings no longer name, left by a
 * crash or a forget refused while Secrets was closed: nothing uses it, so
 * Forget asks on this row as for the person's own secret.
 */
function LeftOver({
  entry,
  asking,
  canWrite,
}: {
  entry: Entry;
  asking: Asking;
  canWrite: boolean;
}) {
  const { view, busy } = asking;
  const question =
    view.question?.about.kind === "forget" && view.question.about.ref === entry.ref
      ? view.question
      : null;
  return (
    <div className="fm-secrets-kept" data-secrets-kept="left-over">
      <p className="fm-secrets-kept-note">{m.settingsSecretsKeptLeftOver()}</p>
      {question ? (
        <SecretQuestion question={question} {...answeringOf(asking)} onAnswer={asking.answer} />
      ) : (
        <div className="fm-secrets-actions">
          <span data-secret-asks={`forget:${entry.ref}`}>
            <Button
              variant="ghost"
              off={busy !== null || !canWrite}
              note={!canWrite ? SECRETS_WORDS.unavailable : undefined}
              onClick={() =>
                asking.ask(
                  { kind: "forget", ref: entry.ref },
                  `forget:${entry.ref}`,
                  `row:${entry.ref}`,
                )
              }
            >
              {SECRETS_WORDS.forget}
            </Button>
          </span>
          {busy === `forget:${entry.ref}` && <WorkingMark />}
        </div>
      )}
    </div>
  );
}

/**
 * Copy value (docs/secrets.md, "Copying a value"): the host asks the system to
 * confirm the person, then copies the value itself. Absent where this
 * computer has no private clipboard writer.
 */
function CopyValue({
  entry,
  view,
  act,
  busy,
}: {
  entry: Entry;
  view: SecretsView;
  act: Act;
  busy: string | null;
}) {
  const there = useThere();
  if (!view.copy && !view.pairedCopyHere) return null;
  const onlyAtHome = there !== null && !view.pairedCopyHere;
  const cannot = !view.pairedCopyHere && view.copy === "no-confirmation";
  return (
    <span data-secret-copy="">
      <Button
        variant="secondary"
        off={onlyAtHome || cannot || busy !== null}
        note={
          onlyAtHome
            ? notInViews(there)
            : cannot
              ? SECRET_COPY_WORDS.cannotConfirm
              : busy !== null
                ? m.settingsSecretsWaitForChange()
                : undefined
        }
        onClick={() =>
          void act(`copy:${entry.ref}`, {
            kind: "copy",
            ref: entry.ref,
            version: entry.version,
            revision: entry.revision,
          })
        }
      >
        {SECRET_COPY_WORDS.copy}
      </Button>
      {busy === `copy:${entry.ref}` && (
        <span style={{ marginInlineStart: "var(--space-2)" }}>
          <WorkingMark />
        </span>
      )}
    </span>
  );
}

/** While a copied value is on the clipboard: when it leaves, and Clear now. */
function CopiedLine({
  entry,
  view,
  act,
  busy,
}: {
  entry: Entry;
  view: SecretsView;
  act: Act;
  busy: string | null;
}) {
  const copied = view.copied?.ref === entry.ref ? view.copied : undefined;
  if (!copied) return null;
  return (
    <div className="fm-secrets-key-read" data-secret-copied="">
      <span aria-live="polite">
        {SECRET_COPY_WORDS.copiedUntil(
          formatTime(copied.clears, { hour: "numeric", minute: "2-digit", second: "2-digit" }),
          copied.concealed,
        )}
      </span>
      <Button
        variant="secondary"
        off={busy !== null}
        onClick={(event) => {
          // Clear now leaves with the line it sits in: focus goes back to the row's Copy value.
          const row = event.currentTarget.closest("li");
          void act("clear-copy", { kind: "clear-copy" }).then(() =>
            row?.querySelector<HTMLElement>("[data-secret-copy] button")?.focus(),
          );
        }}
      >
        {SECRET_COPY_WORDS.clearNow}
      </Button>
      {busy === "clear-copy" && <WorkingMark />}
    </div>
  );
}

/** A rare thing, kept under the list: one quiet row that opens in place. */
function QuietRow({
  area,
  summary,
  open,
  onToggle,
  children,
}: {
  area: Area;
  summary: string;
  open: boolean;
  onToggle: (area: Area, open: boolean) => void;
  children: React.ReactNode;
}) {
  const label = SECRETS_AREAS.find((option) => option.value === area)?.label;
  return (
    <details
      className="fm-secrets-quiet"
      data-secrets-area={area}
      open={open}
      onToggle={(event) => onToggle(area, event.currentTarget.open)}
    >
      <summary className="fm-settings-list-line">
        <span>{label}</span>
        {summary && <span className="fm-secrets-quiet-summary">{summary}</span>}
      </summary>
      <div className="fm-secrets-quiet-body">{children}</div>
    </details>
  );
}

function removalRefusal(view: SecretsView, there: string | null): string | undefined {
  if (there === null)
    return (view.allows ?? "here") === "here" || view.removalMac
      ? undefined
      : SECRETS_CREW_OFF_WORDS.note;
  if (view.signedRemovalsHere) return undefined;
  if (view.removalMac) return notInViews(view.removalMac);
  return (view.allows ?? "here") === "here" ? notInViews(there) : cannotConfirmNote(there);
}

/** Saved decisions in plain sentences. Removing one asks on its own row; nothing here edits a decision. */
function Decisions({ rules, at, asking }: { rules: readonly Rule[]; at: string; asking: Asking }) {
  const { view, busy } = asking;
  const there = useThere();
  if (rules.length === 0) return <p className="fm-secrets-muted">{SECRETS_WORDS.noDecisions}</p>;
  const writable = view.availability === "available";
  const refusal = removalRefusal(view, there);
  return (
    <ul className="fm-secrets-decisions">
      {rules.map((rule) => (
        <li key={rule.id} className="fm-secrets-row" data-saved-secret-decision="">
          {!view.question?.handedOff &&
          view.question?.about.kind === "rule" &&
          view.question.about.rule === rule.id &&
          asking.asked?.at === at ? (
            // The question names the decision in its first line, so the row's sentence steps aside.
            <SecretQuestion
              question={view.question}
              {...answeringOf(asking)}
              onAnswer={asking.answer}
              first
            />
          ) : (
            <>
              <span>{decisionWords(rule, secretName(view.entries, rule.secret))}</span>
              <span data-secret-asks={`rule:${at}:${rule.id}`}>
                <Button
                  variant="ghost"
                  pending={busy === `rule:${at}:${rule.id}`}
                  off={!writable || refusal !== undefined || busy !== null}
                  note={writable ? refusal : SECRETS_WORDS.unavailable}
                  onClick={() =>
                    asking.ask(
                      {
                        kind: "save-rules",
                        rules: view.rules.filter((saved) => saved.id !== rule.id),
                      },
                      `rule:${at}:${rule.id}`,
                      at,
                    )
                  }
                >
                  {SECRETS_WORDS.remove}
                </Button>
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function SecureEntry({
  entry,
  alwaysOffered,
  alwaysRefusal,
  onCancel,
  onSaved,
}: {
  entry?: Entry;
  /** False for a home that keeps no Always allowed setting, which shows no choice. */
  alwaysOffered: boolean;
  /** Why a new secret cannot start at Always allowed here (docs/secrets.md, "Always allowed"). */
  alwaysRefusal?: string;
  onCancel: () => void;
  onSaved: (view: SecretsView) => void;
}) {
  const prefix = useId();
  const [label, setLabel] = useState(entry?.label ?? "");
  const [value, setValue] = useState("");
  const [environment, setEnvironment] = useState(entry?.environment ?? "");
  const [always, setAlways] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.querySelector<HTMLInputElement>("input")?.focus();
  }, []);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    // A new secret names no reference: the controller makes a stable one from its name.
    const input: SecretEntryInput = {
      ...(entry ? { ref: entry.ref } : {}),
      label,
      value,
      environment,
      expectedVersion: entry?.version ?? 0,
      expectedRevision: entry?.revision ?? null,
      ...(!entry && alwaysOffered && always && alwaysRefusal === undefined
        ? { alwaysAllowed: true }
        : {}),
    };
    const parsed = secretEntryInputSchema.safeParse(input);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      setError(field === "label" ? SECRETS_WORDS.nameRequired : SECRETS_WORDS.valueRequired);
      requestAnimationFrame(() => {
        const id = `${prefix}-${field === "label" ? "name" : "value"}`;
        form.current?.ownerDocument.getElementById(id)?.focus();
      });
      return;
    }
    setValue("");
    setBusy(true);
    setError(null);
    try {
      const next = await window.infinitary.secrets.entry(input);
      const saved = next.entries.find((row) => row.ref === next.saved?.ref);
      if (
        saved?.version === input.expectedVersion + 1 &&
        next.saved?.version === saved.version &&
        (!input.ref || saved.ref === input.ref) &&
        // Setting Always allowed after the write says how that went instead of Saved.
        (next.message === SECRETS_WORDS.saved || input.alwaysAllowed)
      )
        onSaved(next);
      else setError(next.message ?? SECRETS_WORDS.unavailable);
    } catch {
      setError(SECRETS_WORDS.unavailable);
    } finally {
      input.value = "";
      setBusy(false);
    }
  };
  return (
    <form
      ref={form}
      className="fm-secrets-form"
      onSubmit={(event) => void save(event)}
      autoComplete="off"
      aria-label={entry ? SECRETS_WORDS.replace : SECRETS_WORDS.add}
    >
      <h3>{entry ? `${SECRETS_WORDS.replace} ${entry.label}` : SECRETS_WORDS.add}</h3>
      <label htmlFor={`${prefix}-name`}>
        {SECRETS_WORDS.name}
        <Input
          id={`${prefix}-name`}
          required
          value={label}
          disabled={busy}
          onChange={(event) => setLabel(event.target.value)}
          placeholder={m.settingsSecretsNamePlaceholder()}
        />
      </label>
      <label htmlFor={`${prefix}-value`}>
        {SECRETS_WORDS.value}
        <SecretField
          id={`${prefix}-value`}
          required
          value={value}
          disabled={busy}
          onValue={setValue}
        />
      </label>
      <p className="fm-secrets-muted">{SECRETS_WORDS.noReveal}</p>
      <label htmlFor={`${prefix}-place`}>
        {SECRETS_WORDS.place}
        <Input
          id={`${prefix}-place`}
          value={environment}
          disabled={busy}
          onChange={(event) => setEnvironment(event.target.value)}
          placeholder={SECRETS_WORDS.placeHint}
        />
      </label>
      {!entry && alwaysOffered && (
        <div className="fm-secrets-crew-use" data-secret-crew-use="">
          <CrewUseChoice
            always={always && alwaysRefusal === undefined}
            refusal={alwaysRefusal ?? (busy ? m.settingsSecretsWaitForSaving() : undefined)}
            onChoose={setAlways}
          />
        </div>
      )}
      <SettingError error={error} surface="secret-entry" />
      <div className="fm-secrets-actions">
        <Button type="submit" pending={busy} pendingLabel={m.settingsSecretsSaving()}>
          {SECRETS_WORDS.save}
        </Button>
        <Button
          type="button"
          variant="ghost"
          off={busy}
          note={busy ? m.settingsSecretsWaitForSaving() : undefined}
          onClick={() => {
            setValue("");
            onCancel();
          }}
        >
          {m.settingsSecretsCancel()}
        </Button>
      </div>
    </form>
  );
}

/** INF-1109's phone approvals (docs/secrets.md, "Remote decisions"): each enrolled device, and the way to stop it. */
function ApprovalDevices({ asking }: { asking: Asking }) {
  const { view, busy } = asking;
  const there = useThere();
  const refusal = removalRefusal(view, there);
  return (
    <section className="fm-secrets-area" aria-label={SECRETS_WORDS.devicesRegion}>
      {view.devices.length === 0 ? (
        <p className="fm-secrets-muted">{SECRETS_WORDS.noDevices}</p>
      ) : (
        view.devices.map((device) => (
          <div key={device.device} className="fm-secrets-row" data-secret-approval-device="">
            <div>
              <strong>{device.label}</strong>
              <p className="fm-secrets-muted">
                {m.settingsSecretsDeviceCode({ code: device.code })}
              </p>
            </div>
            {!view.question?.handedOff &&
            view.question?.about.kind === "device" &&
            view.question.about.device === device.device ? (
              <SecretQuestion
                question={view.question}
                {...answeringOf(asking)}
                onAnswer={asking.answer}
              />
            ) : (
              <span data-secret-asks={`device:${device.device}`}>
                <Button
                  variant="ghost"
                  pending={busy === `device:${device.device}`}
                  off={refusal !== undefined || busy !== null}
                  note={refusal}
                  onClick={() =>
                    asking.ask(
                      { kind: "forget-device", device: device.device },
                      `device:${device.device}`,
                      "phone",
                    )
                  }
                >
                  {SECRETS_WORDS.stopApprovals}
                </Button>
              </span>
            )}
          </div>
        ))
      )}
    </section>
  );
}

function Recovery({
  view,
  act,
  busy,
  editing,
}: {
  view: SecretsView;
  act: Act;
  busy: string | null;
  /** The form that adds or replaces a secret is open. */
  editing: boolean;
}) {
  const there = useThere();
  const available = there === null ? view.recoveryAvailable : !!view.signedRecoveryHere;
  const elsewhere = there !== null && !available;
  const why = view.signedRecoveryHere === false ? m.secretsNeedApprover() : notInViews(there);
  const cannotConfirm = secretsLocalRecoveryCannotConfirm(view);
  const ready = available && view.availability === "available" && !cannotConfirm;
  const restoreReady = available && view.availability !== "locked" && !cannotConfirm;
  const waits = busy !== null || editing;
  const waiting = m.settingsSecretsFinishFormOrChange();
  return (
    <section className="fm-secrets-area" aria-label={SECRETS_RECOVERY_WORDS.region}>
      {elsewhere ? (
        <p role="status" data-secrets-only-there="">
          {why}
        </p>
      ) : (
        !available && <p role="status">{SECRETS_RECOVERY_WORDS.unavailable}</p>
      )}
      <div className="fm-secrets-recovery-choice">
        <div>
          <p>{m.settingsSecretsBackupNote()}</p>
        </div>
        <Button
          variant="secondary"
          off={waits || !ready}
          note={
            cannotConfirm
              ? cannotConfirmNote(there)
              : elsewhere
                ? why
                : waits
                  ? waiting
                  : !available
                    ? SECRETS_RECOVERY_WORDS.unavailable
                    : !ready
                      ? SECRETS_WORDS.unavailable
                      : undefined
          }
          onClick={() => void act("backup-recovery", { kind: "backup-recovery" })}
        >
          {SECRETS_RECOVERY_WORDS.saveButton}
        </Button>
        {busy === "backup-recovery" && <WorkingMark />}
      </div>
      <div className="fm-secrets-recovery-choice">
        <div>
          <p>{m.settingsSecretsRestoreNote()}</p>
        </div>
        <Button
          variant="secondary"
          off={waits || !restoreReady}
          note={
            cannotConfirm
              ? cannotConfirmNote(there)
              : elsewhere
                ? why
                : waits
                  ? waiting
                  : !available
                    ? SECRETS_RECOVERY_WORDS.unavailable
                    : !restoreReady
                      ? m.settingsSecretsUnlockBeforeRestore()
                      : undefined
          }
          onClick={() => void act("restore-recovery", { kind: "restore-recovery" })}
        >
          {SECRETS_RECOVERY_WORDS.restoreButton}
        </Button>
        {busy === "restore-recovery" && <WorkingMark />}
      </div>
      <p className="fm-secrets-muted">{m.settingsSecretsRecoveryFiles()}</p>
    </section>
  );
}

function timeOf(at: number): string {
  return formatTime(at, { hour: "numeric", minute: "2-digit" });
}
