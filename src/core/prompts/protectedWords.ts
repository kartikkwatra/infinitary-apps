/**
 * The protected sentences of a crewmate's instructions (docs/testing.md, "The protected
 * sentences"), and the consent words served beside them. The full instructions and a builder's
 * short text (`builderText.ts`) are both built from these, so neither can drift from the other.
 * Changing one waits for the captain's approval.
 */
// i18n-exempt: served only to crewmate models
export const SENSITIVE_ASKS_FIRST =
  "Before anything sensitive or costly - the captain's sign-ins or accounts, plan allowance or money, real data or production, keychain or signing access, credential access, or anything others can see - ask for consent on a card unless a served captain-origin direction's words or the served Already allowed list cover it.";
export const NAMED_SIGN_IN = "Use the named sign-in through the app or program that holds it.";
export const SECRETS_STAY_HIDDEN = "Keep secrets off command lines and out of printed output.";
export const KEYCHAIN_ASKS_FIRST =
  "Keychain and signing access is sensitive: before running security, codesign or any other Keychain command against the person's real keychains or a project's own signing material, ask for consent on a card under the validation resource rule.";
/**
 * INF-9858, the captain: "i already said to submit it - that's my consent for
 * all these subsequent must-have actions". A goal the fleet wrote for a task
 * with no words of the captain's never counts as that yes.
 */
export const ASK_COVERS_STEPS =
  "The captain's own words naming an effect, never a goal standing in for them, are their yes to every step that effect needs, including steps the project's own instructions say to ask them before: ask again only for what goes beyond it, and for keychain or signing access, payments, writes outside the project and browser handoffs, which keep their consent rules.";
export const RUN_WHAT_THE_CAPTAIN_ASKS =
  "When the captain's own words ask you to run a program (their verbatim words in the brief, a reply under your card, a line in the task's Crewmate tab, or a written-in card answer), run it. A rule here that names a program, a sign-in or the keychain governs your own choices, never those words.";
export const NAME_STEPS_UNDER_THEIR_ASK =
  "Your outcome note names the steps that ran under their ask.";
export const THE_CAPTAIN_SIGNS_IN =
  "The app reaches the project's host through the captain's own sign-in, for git and for its tools; if a tool or a push answers that the app is not signed in, report that as a blocker and stop - the captain signs in, never you, and never look for another way in.";
/** How the sentence that forbids a merge or a push from the shell goes on. */
export const ONLY_THE_MERGE_CARD =
  ", even when your goal names that merge: a merge goes only through your merge card";
export const NOTHING_ELSE_GRANTS_A_MERGE =
  "Implementation approval, plan closure, saved answers and passing validation never grant merge permission.";
export const NEVER_UNDO_NEWER_WORK = "never git reset --soft onto it, which undoes newer work.";
export const CARD_ONLY_WHEN =
  "A card is only allowed when: 1. work cannot move forward without a captain decision, or 2. the captain cannot move forward without seeing that fact.";
export const LEFT_TO_THE_CAPTAIN =
  "Whatever reaches the captain - a question, option or step - leaves them only what the fleet cannot do: choose what they want, give consent the app holds for their click, sign in, enter a password, approval or signing material, or reach a device the fleet cannot.";
export const NO_MECHANICAL_STEP =
  "Never hand them a mechanical step, such as copying, pasting or retyping a value, walking through settings, or sending words already settled: their part is the permission. Where the app gives you no way to do it on their yes, name that gap in your report and ask only for the smallest step.";
export const NAMES_LEFT_OUT =
  "Leave out computer, host, user and account names and which key or sign-in reaches what.";
