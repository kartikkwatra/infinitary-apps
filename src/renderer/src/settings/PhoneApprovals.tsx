import * as m from "@shared/i18n/messages.generated";
import {
  SECRET_DEVICE_WORDS,
  SECRETS_CREW_OFF_WORDS,
  SECRETS_WORDS,
  type SecretAction,
  type SecretsView,
} from "@shared/secrets";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useShellStore } from "../app/store";
import { Button, Switch } from "../design";
import { isView } from "../devices/viewWords";
import { ReadRound, windowReads } from "../plugins/reads/oneTime";
import { SecretQuestion, useKeptQuestion } from "./SecretQuestion";
import { SettingError } from "./settingRows";

/**
 * Whether a paired phone approves secret uses (INF-1690 piece 4; docs/secrets.md,
 * "Remote decisions"): Settings -> Devices shows it as a switch on the phone's
 * own row. Turning it on asks the phone to offer its approval key, and the card
 * whose code the captain compares stays the one confirmation; turning it off
 * asks under the switch, the question that stops its approvals (docs/secrets.md,
 * "Asking in place"). A build without protected storage,
 * or storage that is not open, shows no switch.
 */
export type PhoneApproval =
  | { state: "off" }
  | { state: "waiting"; needs?: "windows-hello" }
  | { state: "comparing"; card?: string }
  | { state: "on"; device: string; code: string; stopping: boolean };

export function phoneApprovalOf(view: SecretsView, paired: string): PhoneApproval {
  const enrolled = view.devices.find((device) => device.paired === paired);
  const setup = view.phones?.find((phone) => phone.paired === paired);
  if (setup)
    return setup.state === "comparing"
      ? { state: "comparing", card: setup.card }
      : { state: "waiting", ...(setup.needs ? { needs: setup.needs } : {}) };
  if (enrolled)
    return {
      state: "on",
      device: enrolled.device,
      code: enrolled.code,
      stopping: !!enrolled.stopping,
    };
  return { state: "off" };
}

function showCard(card: string): void {
  const shell = useShellStore.getState();
  shell.setView("home");
  shell.focusCard(card);
}

/** What was pressed: the switch, or an answer to the question under it. */
type Press = "switch" | "keep" | "confirm" | "unlock-key" | "replace-key";

/** The Secrets view while storage is open, read again whenever Secrets change; null otherwise. */
function useOpenSecrets() {
  const [home, setView] = useState<SecretsView | null>(null);
  const { view, keep, settle } = useKeptQuestion(home);
  const read = useCallback(async (round = new ReadRound()) => {
    const secrets = window.infinitary.secrets;
    const offer = await round.ask("inf:secrets:shown", [], () => secrets.shown()).catch(() => null);
    if (!offer?.shown) return setView(null);
    const next = await round.ask("inf:secrets:view", [], () => secrets.view()).catch(() => null);
    setView(next?.availability === "available" ? next : null);
  }, []);
  useEffect(() => windowReads.follow(read), [read]);
  useEffect(() => {
    void read();
    return window.infinitary.secrets.onChange(() => void read());
  }, [read]);
  const [busy, setBusy] = useState<Press | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What a press on this Mac's own key came to, until the next press. */
  const [outcome, setOutcome] = useState<string | null>(null);
  const act = async (press: Press, action: SecretAction) => {
    setBusy(press);
    setError(null);
    setOutcome(null);
    if (press === "keep" && action.kind === "answer") keep(action.pass);
    try {
      const next = await window.infinitary.secrets.action(action);
      setView(next.availability === "available" ? next : null);
      if (press === "unlock-key" || press === "replace-key") setOutcome(next.message);
    } catch {
      setError(SECRETS_WORDS.unavailable);
    } finally {
      if (press === "keep") settle();
      setBusy((now) => (now === press ? null : now));
    }
  };
  return { view, act, busy, error, outcome };
}

/** The line under a paired phone's, Mac's or Windows PC's summary and its switch, or nothing while Secrets are not open. */
export function PhoneApprovals({ paired, name }: { paired: string; name: string }) {
  const { view, act, busy, error, outcome } = useOpenSecrets();
  // In a window on another computer the switch is that computer's own window's (docs/secrets.md).
  const there = useShellStore((s) => (isView(s.thisMac) ? s.thisMac.name : null));
  const approval = view ? phoneApprovalOf(view, paired) : null;
  const question =
    approval?.state === "on" &&
    view?.question?.about.kind === "device" &&
    view.question.about.device === approval.device
      ? view.question
      : null;
  // Leaving Settings drops this phone's open question: its Keep pass changes nothing.
  const open = useRef(question);
  const wrapper = useRef<HTMLSpanElement>(null);
  // Once the question is answered, focus goes back to the switch that asked it.
  const answered = useRef(false);
  useLayoutEffect(() => {
    if (question || !answered.current) return;
    answered.current = false;
    // Only focus the question took with it: a person who moved on keeps where they are.
    const active = wrapper.current?.ownerDocument.activeElement;
    if (active && active !== active.ownerDocument.body && active.isConnected) return;
    wrapper.current?.querySelector<HTMLElement>('[role="switch"]')?.focus();
  }, [question]);
  open.current = question;
  useEffect(
    () => () => {
      if (open.current)
        void window.infinitary.secrets
          .action({ kind: "answer", pass: open.current.keep.pass })
          .catch(() => undefined);
    },
    [],
  );
  if (!view || !approval) return null;
  const checked = approval.state !== "off";
  const confirms = (view.allows ?? "here") === "here";
  const setUp = there !== null && view.setUpHere === true && approval.state !== "on";
  const stop = there !== null && view.signedRemovalsHere && approval.state === "on";
  const key = view.approverKeyHere?.paired === paired ? view.approverKeyHere : undefined;
  const line =
    approval.state === "waiting"
      ? approval.needs === "windows-hello"
        ? SECRET_DEVICE_WORDS.needsWindowsHello(name)
        : SECRET_DEVICE_WORDS.waiting(name)
      : approval.state === "comparing"
        ? SECRET_DEVICE_WORDS.comparing(name)
        : approval.state === "on" && !question
          ? SECRET_DEVICE_WORDS.on(approval.code)
          : null;
  return (
    <span
      ref={wrapper}
      className="fm-devices-approvals"
      data-phone-approvals={approval.state}
      {...(approval.state === "waiting" && approval.needs
        ? { "data-phone-approvals-needs": approval.needs }
        : {})}
    >
      <Switch
        checked={checked}
        pending={busy === "switch"}
        label={SECRET_DEVICE_WORDS.approves}
        aria-label={`${name} ${SECRET_DEVICE_WORDS.approves.toLowerCase()}`}
        off={!setUp && !stop && (there !== null || !confirms)}
        {...(setUp || stop
          ? {}
          : there !== null
            ? { note: m.settingsSecretsOnlyThere({ mac: there }) }
            : confirms
              ? {}
              : { note: SECRETS_CREW_OFF_WORDS.note })}
        onChange={() =>
          void act(
            "switch",
            approval.state === "on"
              ? { kind: "forget-device", device: approval.device }
              : approval.state === "off"
                ? { kind: "ask-phone", paired }
                : { kind: "cancel-phone", paired },
          )
        }
      />
      {line && (
        <span className="fm-devices-summary" role="status">
          {line}
        </span>
      )}
      {(key || outcome) && (
        <span className="fm-devices-summary" role="status" data-approver-key={key ? "unread" : ""}>
          {key?.line ?? outcome}
        </span>
      )}
      {key && (
        <span className="fm-devices-approver-key">
          <Button
            variant="secondary"
            size="sm"
            pending={busy === "unlock-key"}
            disabled={busy !== null}
            onClick={() => void act("unlock-key", { kind: "unlock-approver-key" })}
          >
            {m.secretsMacKeyUnlock()}
          </Button>
          {key.replace && (
            <Button
              variant="ghost"
              size="sm"
              pending={busy === "replace-key"}
              disabled={busy !== null}
              onClick={() => void act("replace-key", { kind: "replace-approver-key" })}
            >
              {m.secretsMacKeyReplace()}
            </Button>
          )}
        </span>
      )}
      <SettingError error={error} />
      {approval.state === "comparing" && approval.card && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => approval.card && showCard(approval.card)}
        >
          {SECRET_DEVICE_WORDS.compare}
        </Button>
      )}
      {question && (
        <SecretQuestion
          question={question}
          answering={busy === "confirm"}
          waiting={busy !== null}
          onAnswer={(pass, confirmed) => {
            answered.current = true;
            void act(confirmed ? "confirm" : "keep", { kind: "answer", pass });
          }}
        />
      )}
    </span>
  );
}
