import { budgetPart } from "@shared/budgetWords";
import { type Said, said } from "@shared/i18n/said";
import { servedProviderOf } from "@shared/quota";
import { accountOnKey, parseAccountKey } from "../placed/accountKeys";
import type { AccountHeldNews } from "./idleAccountHolds";

/**
 * What the person sees when an account begins to hold its crew work
 * (docs/quota.md, "An account that takes no turn"): the run-out card for a
 * spent allowance, and a feed line, which names a spent spending budget. A
 * refusal gets no line, since the turn it failed already said so.
 */
export function sayAccountHeld(options: {
  /** A computer's own accounts, null for this one; undefined until it has said them. */
  accountsOf(
    deviceId: string | null,
  ): readonly { id: string; label: string; providerId: string }[] | undefined;
  onSpentAt(piProviders: string[], deviceId?: string, accountId?: string): void;
  /** The model's name as Settings shows it (`Router.modelLabel`). */
  modelName(model: { provider: string; id: string }): string;
  say(fact: Said): void;
}): (news: AccountHeldNews) => void {
  return ({ account: key, provider, hold, unrefused }) => {
    const { deviceId, accountId } = accountOnKey(key);
    const accounts = options.accountsOf(deviceId) ?? [];
    const held = accounts.find((account) => account.id === accountId);
    if (!held) return;
    // A budget has no credits to go on with and no saved reset to use.
    if (hold.class === "no_headroom" && !hold.model && !hold.budget)
      options.onSpentAt(
        [servedProviderOf(held.providerId)],
        parseAccountKey(key)?.deviceId,
        accountId,
      );
    if (!unrefused) return;
    const several = accounts.filter((account) => account.providerId === held.providerId).length > 1;
    const account = several && held.label ? `${provider} · ${held.label}` : provider;
    if (hold.class === "paused") options.say(said("feedAccountPausedCrewWaits", { account }));
    else if (hold.budget)
      options.say(
        said("feedAccountBudgetSpentCrewWaits", { account, budget: budgetPart(hold.budget) }),
      );
    else if (hold.model) {
      const model = options.modelName({ provider: held.providerId, id: hold.model });
      options.say(said("feedModelSpentCrewWaits", { account, model }));
    } else options.say(said("feedAccountSpentCrewWaits", { account }));
  };
}
