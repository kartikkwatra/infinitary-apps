import { namesPage } from "@shared/signInSite";

/** A rule the captain picked on the Return control question, for the hold it was picked in. */
export type SignInPick = { hold: string; site: string; automatic: boolean };

/**
 * A pick follows its site: a cookie read while the captain holds the browser
 * can widen the name the question shows, and the choice made under the
 * narrower one stands. Ask me each time wins where two names widen into one.
 */
export function pickedRule(
  picks: readonly SignInPick[],
  hold: string,
  shown: string,
): boolean | undefined {
  const under = picks.filter((pick) => pick.hold === hold && namesPage(shown, pick.site));
  return under.length > 0 ? under.every((pick) => pick.automatic) : undefined;
}

/** The picks with `next` made: it replaces every earlier one its shown name covers. */
export function withPick(
  picks: readonly SignInPick[],
  shown: string,
  next: SignInPick,
): SignInPick[] {
  return [...picks.filter((pick) => pick.hold !== next.hold || !namesPage(shown, pick.site)), next];
}
