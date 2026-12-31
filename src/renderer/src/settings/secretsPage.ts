import { formatDate } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  SECRETS_CREW_OFF_WORDS,
  SECRETS_WORDS,
  type SecretAction,
  type SecretsView,
} from "@shared/secrets";
import { useShellStore } from "../app/store";
import { isView } from "../devices/viewWords";

/**
 * Sends one action. `press` names the button or answer pressed, which shows it
 * is working: only the home can say what comes of an action here, so no other
 * change is drawn before its answer, and one is sent at a time.
 */
export type Act = (press: string, action: SecretAction) => Promise<void>;
/**
 * Where a question was asked from, so it opens beside the button clicked: a
 * secret's row, or the area under the list; and `asks`, that button's press.
 */
export type Asked = { at: string; asks: string };
/**
 * Asks the host a question for this row: `asks` names the button that asked
 * (its `data-secret-asks`), so Keep returns focus to it once it is drawn
 * again, and `at` the place it sits.
 */
export type Ask = (action: SecretAction, asks: string, at: string) => void;
/** Sends one answer's pass; the page never decides by itself. */
export type Answer = (pass: string, confirmed: boolean) => void;
export type Asking = {
  view: SecretsView;
  asked: Asked | null;
  ask: Ask;
  answer: Answer;
  /** The press still with the home, or null. */
  busy: string | null;
};
/** The two answers' presses. */
export const KEEP = "keep";
export const CONFIRM = "confirm";
/**
 * Which of a question's buttons wait, and whether its danger answer reads as
 * working. A change notification can draw the question before the press that
 * asked it is answered, and takes that press's own button away: its working
 * mark goes on here.
 */
export const answeringOf = ({ busy, asked }: Pick<Asking, "busy" | "asked">) => ({
  answering: busy !== null && (busy === CONFIRM || busy === asked?.asks),
  waiting: busy !== null,
});
/**
 * In a window on another computer, the first mate's computer's name: some acts
 * are only its own window's there (docs/secrets.md, "From a window on another
 * computer"), and each says so in its note. Null in that computer's own window.
 */
export function useThere(): string | null {
  return useShellStore((s) => (isView(s.thisMac) ? s.thisMac.name : null));
}

/** The note on a control only the first mate's own window offers, or undefined there. */
export function notInViews(there: string | null): string | undefined {
  return there === null ? undefined : m.settingsSecretsOnlyThere({ mac: there });
}

/** The note on a control that needs the first mate's computer to confirm the person, which it cannot. */
export function cannotConfirmNote(there: string | null): string {
  return there === null ? SECRETS_CREW_OFF_WORDS.note : SECRETS_CREW_OFF_WORDS.noteThere(there);
}

export function dayOf(at: number): string {
  const day = new Date(at);
  const today = new Date();
  const start = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(today) - start(day)) / 86_400_000);
  if (days === 0) return SECRETS_WORDS.today;
  if (days === 1) return SECRETS_WORDS.yesterday;
  return formatDate(day, { month: "short", day: "numeric" });
}
