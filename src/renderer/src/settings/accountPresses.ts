import type { AccountView } from "@shared/accounts";
import type { AccountBudget } from "@shared/budget";
import type { CustomApiView } from "@shared/customApi";
import type { SettingDraw } from "./settingSave";

type Draw = SettingDraw<AccountView[]>;

const on =
  (id: string, change: (account: AccountView) => AccountView): Draw =>
  (accounts) =>
    accounts.map((account) => (account.id === id ? change(account) : account));

/**
 * What each edit of an account changes in its computer's list, for every
 * list that shows it: the first mate's computer's own, a computer's that
 * runs work and the custom connections'. A change its schema leaves out as
 * absent is drawn absent, so it reads the same as the saved list.
 */
export const ACCOUNT_DRAWS = {
  rename: (id: string, label: string) => on(id, (account) => ({ ...account, label })),
  setEnabled: (id: string, enabled: boolean) => on(id, (account) => ({ ...account, enabled })),
  pin:
    (providerId: string, id: string | null): Draw =>
    (accounts) =>
      accounts.map((account) =>
        account.providerId === providerId ? { ...account, pinned: account.id === id } : account,
      ),
  /** The address's refusal goes; the next message is the attempt. */
  tryAgain: (id: string) => on(id, (account) => ({ ...account, cutOff: undefined })),
  keepGoing: (id: string, keepsGoing: boolean) =>
    on(id, (account) => ({ ...account, keepGoingOnCredits: keepsGoing || undefined })),
  setUseSavedResets: (id: string, uses: boolean) =>
    on(id, (account) => ({ ...account, useSavedResets: uses || undefined })),
  setUseOn: (id: string, projects: readonly string[] | null) =>
    on(id, (account) => ({ ...account, useOn: projects ? [...projects] : undefined })),
  setReader: (id: string, command: string | null) =>
    on(id, (account) => ({ ...account, allowanceReader: command ?? undefined })),
  setBudget: (id: string, budget: AccountBudget | null) =>
    on(id, (account) => ({ ...account, budget: budget ?? undefined })),
  remove:
    (id: string): Draw =>
    (accounts) =>
      accounts.filter((account) => account.id !== id),
};

/** What pausing or disconnecting a custom connection changes in the connections, beside its account's own edit. */
export const CUSTOM_DRAWS = {
  setEnabled:
    (id: string, enabled: boolean): SettingDraw<CustomApiView[]> =>
    (views) =>
      views.map((view) => (view.accountId === id ? { ...view, enabled } : view)),
  remove:
    (id: string): SettingDraw<CustomApiView[]> =>
    (views) =>
      views.filter((view) => view.accountId !== id),
};
