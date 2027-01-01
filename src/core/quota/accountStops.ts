import type { AccountView } from "@shared/accounts";
import type { AccountBudget } from "@shared/budget";
import type { QuotaProviderView, QuotaSnapshotView } from "@shared/quota";
import { allowanceSpent } from "@shared/quotaSignals";
import { effectiveFromProvider, limitingResetOf, modelLimitOf } from "./catalog";

/**
 * Why an account's own settings and reading take no further turn, before any
 * request of its provider's is refused (docs/quota.md, "An account that takes
 * no turn"): the person paused it, or its allowance is spent, as a whole or
 * for one model.
 */
export type AccountStop =
  | { class: "paused" }
  | {
      class: "no_headroom";
      resetsAt?: number;
      /** The one model a spent model limit stops, while the account serves its others. */
      model?: string;
      /** The model group that limit is for, as the provider's window names it. */
      limit?: string;
      /** The person's own spending budget is what is spent, never their provider's allowance. */
      budget?: AccountBudget;
    };

export type AccountStopFacts = {
  enabled: boolean;
  /**
   * The person tried their first mate on the account past its reading, so only a refusal stops
   * the seat (`AccountVault.tryPastSpent`). Crew work never goes by it: that press is about the
   * first mate, and a provider serving on paid credits refuses nothing. It never passes a
   * spending budget, which no provider answers for.
   */
  goesByAnswers?: boolean;
  row: QuotaProviderView | undefined;
};

/** The one rule the first mate's seat and the crew's lanes read; `model` narrows it to a turn on that model. */
export function accountStop(
  facts: AccountStopFacts,
  now: number,
  model?: string,
): AccountStop | undefined {
  if (!facts.enabled) return { class: "paused" };
  if (!facts.row || (facts.goesByAnswers && !facts.row.budget)) return undefined;
  const { row } = facts;
  const budget = row.budget && { usd: row.budget.usd, period: row.budget.period };
  const spent = (modelId?: string): AccountStop | undefined => {
    if (!allowanceSpent(effectiveFromProvider(row, now, modelId))) return undefined;
    const resetsAt = limitingResetOf(row, now, modelId);
    return {
      class: "no_headroom",
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      ...(budget ? { budget } : {}),
    };
  };
  const whole = spent();
  if (whole || model === undefined) return whole;
  const one = spent(model);
  if (one?.class !== "no_headroom") return undefined;
  const limit = modelLimitOf(row, now, model);
  return { ...one, model, ...(limit !== undefined ? { limit } : {}) };
}

/** An account as crew work reads it: this computer's own from the vault, another's as it last said it. */
export type CrewAccount = {
  id: string;
  enabled: boolean;
  keepGoingOnCredits?: boolean;
  /** What stands on the account; only a hold its spending budget set stops it here. */
  cutOff?: Pick<NonNullable<AccountView["cutOff"]>, "class" | "resetsAt" | "budget">;
};

/**
 * `accountStop` for crew work, which the Keep going on credits switch
 * releases: with it on, only the provider's own refusal or a spent spending
 * budget stops the account. A budget's hold is recorded with the reply that
 * spent it, so it stops the account before the next reading lands.
 */
export function crewAccountStop(
  account: CrewAccount | undefined,
  allowance: QuotaSnapshotView | null | undefined,
  now: number,
  model?: string,
): AccountStop | undefined {
  if (!account) return undefined;
  const { cutOff } = account;
  if (account.enabled && cutOff?.budget && cutOff.resetsAt !== undefined && cutOff.resetsAt > now)
    return { class: "no_headroom", resetsAt: cutOff.resetsAt, budget: cutOff.budget };
  if (account.enabled && account.keepGoingOnCredits) return undefined;
  const row = allowance?.providers.find((provider) => provider.accountId === account.id);
  return accountStop(
    {
      enabled: account.enabled,
      row: row && untilReset(row, now),
    },
    now,
    model,
  );
}

/**
 * The row with only the windows whose reset is still ahead. A spent window
 * stays spent until then, so a reading that went stale (a rate-limited or
 * failed read) still stops the crew, and one whose reset passed no longer
 * does while the next reading is on its way.
 */
function untilReset(row: QuotaProviderView, now: number): QuotaProviderView {
  if (row.status !== "ok") return row;
  const windows = row.windows.filter((window) =>
    window.resetsAtMs === undefined ? !row.stale : window.resetsAtMs > now,
  );
  return { ...row, stale: false, windows };
}
