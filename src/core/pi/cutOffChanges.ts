import type { AccountView } from "@shared/accounts";
import type { CutOff } from "@shared/authFailure";
import { type AccountBudget, budgetPeriod, sameBudget } from "@shared/budget";
import type { GatewayRefusal } from "@shared/claudeAccess";
import type { CredentialStamp } from "../accounts/credentialHealth";
import type { AccountCutOff, HoldSeen } from "./accountRecord";

/**
 * How a cut-off on an account's row comes about and changes
 * (docs/quota.md, "Typed cut-offs"). `AccountVault` alone writes the row;
 * an answer that is the same object is no change to save.
 */

/** The row for a cut-off a session observed at `now`. */
export function newCutOff(cutOff: CutOff, seen: HoldSeen | undefined, now: number): AccountCutOff {
  const spent = cutOff.class === "no_headroom";
  return {
    class: cutOff.class,
    since: now,
    ...(spent && cutOff.resetsAt !== undefined ? { resetsAt: cutOff.resetsAt } : {}),
    ...(spent && seen?.leftPercent !== undefined ? { leftPercent: seen.leftPercent } : {}),
    ...(cutOff.class === "refused" && cutOff.credits === true ? { credits: true as const } : {}),
    ...(spent && cutOff.creditsState !== undefined ? { creditsState: cutOff.creditsState } : {}),
    ...(spent && cutOff.budget !== undefined ? { budget: cutOff.budget } : {}),
    ...(spent && cutOff.spendingLimit ? { spendingLimit: true as const } : {}),
    ...(cutOff.class === "signed_out" && cutOff.gateway ? { gateway: cutOff.gateway } : {}),
    // Left for the next read to adopt: the last one may predate a renewal,
    // and a stale stamp would clear the fact on the next read.
    stamp: {},
  };
}

/** The cut-off as windows and phones see it: never the stamp, the reading or the credits' state. */
export function shownCutOff(cutOff: AccountCutOff): NonNullable<AccountView["cutOff"]> {
  return {
    class: cutOff.class,
    since: cutOff.since,
    ...(cutOff.resetsAt !== undefined ? { resetsAt: cutOff.resetsAt } : {}),
    ...(cutOff.credits === true ? { credits: true as const } : {}),
    ...(cutOff.gateway ? { gateway: cutOff.gateway } : {}),
    ...(cutOff.budget ? { budget: cutOff.budget } : {}),
    ...(cutOff.spendingLimit ? { spendingLimit: true as const } : {}),
  };
}

/** The cut-off with the reset, the credits and the spent budget the same one, seen again, names. */
export function withCredits(standing: AccountCutOff, again: CutOff): AccountCutOff {
  const resetsAt = again.resetsAt ?? standing.resetsAt;
  const creditsState = again.creditsState ?? standing.creditsState;
  const budget = again.budget ?? standing.budget;
  if (
    resetsAt === standing.resetsAt &&
    creditsState === standing.creditsState &&
    sameBudget(budget, standing.budget)
  )
    return standing;
  return {
    ...standing,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(creditsState !== undefined ? { creditsState } : {}),
    ...(budget !== undefined ? { budget } : {}),
  };
}

/**
 * The cut-off with what is now known of the address it came back from. Once
 * Anthropic accepted the sign-in, a later refusal from the address keeps
 * that; with no `next`, the refusal was Anthropic's own.
 */
export function withGateway(
  standing: AccountCutOff,
  next: GatewayRefusal | undefined,
): AccountCutOff {
  const { gateway: known, ...plain } = standing;
  if (!next) return known ? plain : standing;
  const accepted = next.accepted || known?.accepted ? { accepted: true as const } : {};
  const gateway = { source: next.source, said: next.said, ...accepted };
  const same =
    gateway.source === known?.source &&
    gateway.said === known.said &&
    gateway.accepted === known.accepted;
  return same ? standing : { ...plain, gateway };
}

/**
 * The cut-off after a fresh read saw `seen`: none once a fact it waits on
 * changed, else with the stamp parts its note could not see.
 */
export function settledCutOff(
  standing: AccountCutOff,
  seen: CredentialStamp,
): AccountCutOff | undefined {
  const changed = (part: keyof CredentialStamp) =>
    standing.stamp[part] !== undefined &&
    seen[part] !== undefined &&
    seen[part] !== standing.stamp[part];
  const cleared =
    (standing.class === "no_headroom" && !standing.budget && changed("login")) ||
    (standing.class === "signed_out" &&
      (changed("login") ||
        changed("route") ||
        // A login Anthropic accepts renews itself every few hours, which
        // changes nothing at an address that refuses it.
        (changed("written") && !standing.gateway?.accepted))) ||
    (standing.class === "refused" && (changed("login") || changed("client")));
  if (cleared) return undefined;
  // A kept refusal takes the renewal's write, so that one is not read as a
  // new sign-in once Anthropic refuses the login itself (`noteRejected`).
  const renewed = standing.gateway && changed("written") ? { written: seen.written } : {};
  const stamp: CredentialStamp = { ...seen, ...standing.stamp, ...renewed };
  const same = (Object.keys(stamp) as (keyof CredentialStamp)[]).every(
    (part) => stamp[part] === standing.stamp[part],
  );
  return same ? standing : { ...standing, stamp };
}

/** Whether a budget set the hold, or, for one saved before holds named theirs, `before` did. */
export function budgetSet(
  hold: AccountCutOff | undefined,
  before: AccountBudget | undefined,
  now: number,
): boolean {
  if (hold?.class !== "no_headroom" || hold.spendingLimit) return false;
  if (hold.budget) return true;
  return before !== undefined && hold.resetsAt === budgetPeriod(before.period, now).end;
}

/**
 * The hold once the person's spending budget went from `before` to `next`;
 * none once the old budget's answer no longer stands. What spent the old
 * budget spends one no larger for the same period, so that hold goes on
 * under the new amount; after any other change, the new budget's next
 * reading holds the account again only if it too is spent.
 */
export function holdUnderBudget(
  hold: AccountCutOff,
  before: AccountBudget | undefined,
  next: AccountBudget | undefined,
  now: number,
): AccountCutOff | undefined {
  if (!budgetSet(hold, before, now)) return hold;
  const spentToo =
    before !== undefined &&
    next !== undefined &&
    next.period === before.period &&
    next.usd <= before.usd;
  return spentToo ? { ...hold, budget: { ...next } } : undefined;
}
