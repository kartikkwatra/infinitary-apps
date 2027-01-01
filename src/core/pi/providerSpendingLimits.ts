import type { CutOff, OpenRouterKeyAnswer, OpenRouterRefusal } from "@shared/authFailure";
import { OPENROUTER_PROVIDER_ID } from "@shared/budgetProviders";
import { isCustomApiProvider } from "@shared/customApi";
import type { AccountCutOff } from "./accountRecord";
import type { AccountVault } from "./accountVault";
import {
  OPENROUTER_API,
  openRouterCutOff,
  openRouterRefusalOf,
  readOpenRouterKey,
} from "./openRouterRefusal";
import type { PiAccountBackend } from "./piAccountBackend";

/** What the limits read and write of the vault, the account rows' one writer. */
export type ProviderSpendingLimitsHost = {
  readonly vault: Pick<
    AccountVault,
    "get" | "resolveForQuota" | "runtimeFor" | "cutOff" | "noteCutOff"
  >;
  custom(): PiAccountBackend["custom"];
  /** Save a hold in place of the one standing, and tell its listeners. */
  replace(accountId: string, cutOff: AccountCutOff): void;
  clear(accountId: string): void;
};

/** The limits set at a provider on an account's own key (docs/quota.md), over the vault's rows. */
export class ProviderSpendingLimits {
  constructor(private readonly host: ProviderSpendingLimitsHost) {}

  /**
   * What OpenRouter says of the account's key and its limits, asked with that
   * key; undefined when the account is not OpenRouter's, custom connections
   * at openrouter.ai included.
   */
  async key(accountId: string): Promise<OpenRouterKeyAnswer | undefined> {
    const providerId = this.host.vault.get(accountId)?.providerId;
    if (providerId && isCustomApiProvider(providerId))
      return this.host.custom().openRouterKey(accountId);
    if (providerId !== OPENROUTER_PROVIDER_ID) return undefined;
    const key = (await this.host.vault.resolveForQuota(accountId))?.apiKey;
    if (!key) return "unread";
    const chat = (await this.host.vault.runtimeFor(accountId))
      .getModels(OPENROUTER_PROVIDER_ID)
      .find((model) => model.api === "openai-completions");
    return readOpenRouterKey(chat?.baseUrl ?? OPENROUTER_API, key);
  }

  /**
   * Names a 402 or 403 OpenRouter gave a request that is no turn of a
   * session, such as a live voice call's, and holds the account when its
   * limit is spent; a session's turn carries its own (`turn_failed`).
   */
  async refused(
    accountId: string,
    status: number,
    body?: unknown,
  ): Promise<OpenRouterRefusal | undefined> {
    const refusal = await openRouterRefusalOf(
      status,
      body,
      async () => (await this.key(accountId).catch(() => undefined)) ?? "unread",
    );
    const cutOff = openRouterCutOff(refusal);
    if (cutOff) this.host.vault.noteCutOff(accountId, cutOff);
    return refusal;
  }

  /**
   * Settles a spent allowance seen while one stands, where either is a limit
   * set at the provider. A standing limit stays when the person's own budget
   * is spent too, since the budget is compared again once the limit has ended;
   * a hold their budget set never reaches here (`AccountVault.noteCutOff`).
   * False leaves two ordinary spent allowances to the vault.
   */
  settles(accountId: string, standing: AccountCutOff, seen: CutOff): boolean {
    if (!seen.spendingLimit) return standing.spendingLimit === true;
    if (standing.spendingLimit && standing.resetsAt === seen.resetsAt) return true;
    this.host.replace(accountId, {
      class: "no_headroom",
      since: standing.since,
      ...(seen.resetsAt !== undefined ? { resetsAt: seen.resetsAt } : {}),
      spendingLimit: true,
      stamp: standing.stamp,
    });
    return true;
  }

  /** The key's own answer shows money left, so its limit holds the account no more. */
  end(accountId: string): void {
    if (this.host.vault.cutOff(accountId)?.spendingLimit) this.host.clear(accountId);
  }
}
