import type { CardAction } from "./cards.ts";

/** A stored offer must still work on an older window, which recognizes only `fromHome`. */
export function needsOwnSettings(
  effect: CardAction["effect"],
  support: { move: boolean; secrets: boolean },
): boolean {
  if (effect?.kind !== "open" || !effect.fromHome) return false;
  if (effect.target === "devices") return !support.move;
  if (effect.section === "secrets") return !support.secrets;
  return true;
}

/**
 * Whether a click on this action opens a Settings section of the Mac where
 * Firstmate lives: an open effect on any section, or the host's
 * restore-account op, which the core answers with Subscriptions. A task's
 * browser is not Settings. An app controlling a first mate on an older
 * version sends no such click, since that first mate cannot answer it
 * (docs/view.md, "A first mate on an older version").
 */
export function opensSettings(action: Pick<CardAction, "effect">): boolean {
  const effect = action.effect;
  if (effect?.kind === "open") return effect.target !== "browser";
  return effect?.kind === "host" && effect.op === "restore-account";
}

/**
 * Whether a click on this action hands a task's browser to the captain, to
 * take control of its page on the Mac where Firstmate lives: a request
 * card's open-browser action (docs/task-browser.md, "Asking for help"). The
 * host's saved sign-in is not one, since it needs no one at the page. An
 * app controlling that Mac from another shows no task's page, so it sends
 * no such click (docs/view.md).
 */
export function takesTaskBrowser(action: Pick<CardAction, "effect">): boolean {
  const effect = action.effect;
  return effect?.kind === "open" && effect.target === "browser" && !effect.savedSignIn;
}
