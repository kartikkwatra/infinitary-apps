import type { AccountView } from "@shared/accounts";
import { formatDate, formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { checksModelsFree, type ModelCheckList, type ModelCheckOutcome } from "@shared/modelCheck";
import { catalogEntry } from "@shared/providers";
import { create } from "zustand";
import { levelList } from "./levelDrops";

/**
 * Check for new models (docs/model-lists.md, "Checking one account now"):
 * what each of this Mac's account rows says about its last check, kept in a
 * store so the row's menu item and the command search entry, which runs
 * from anywhere, tell the same row.
 */

/**
 * A row's line: its check running, or how it ended in the row's words, with
 * what the read found about a missing model on lines of their own.
 */
export type ModelCheckLine =
  | { state: "running" }
  | {
      state: "done";
      outcome: ModelCheckOutcome | "refused";
      text: string;
      details?: readonly string[];
    };

/**
 * How long "Checked just now" and a failure's line stay under the row: past
 * a minute "just now" is no longer true, and the lists show the result.
 */
export const CHECK_LINE_SHOWN_MS = 60_000;

export const useModelChecks = create<{ lines: Readonly<Record<string, ModelCheckLine>> }>(() => ({
  lines: {},
}));

function setLine(accountId: string, line: ModelCheckLine | undefined): void {
  useModelChecks.setState((state) => {
    const { [accountId]: _was, ...rest } = state.lines;
    return { lines: line ? { ...rest, [accountId]: line } : rest };
  });
}

/** The row's words for how a check ended. */
export function checkLineText(outcome: ModelCheckOutcome, providerName: string): string {
  switch (outcome) {
    case "checked":
      return m.settingsSubscriptionsModelCheckDone();
    case "busy":
      return m.settingsSubscriptionsModelCheckBusy();
    case "signed-out":
      return m.settingsSubscriptionsModelCheckSignedOut();
    case "timed-out":
      return m.settingsSubscriptionsModelCheckTimedOut();
    case "missing":
      return m.settingsSubscriptionsModelCheckMissing({ provider: providerName });
    case "failed":
      return m.settingsSubscriptionsModelCheckFailed();
    case "none":
      return m.settingsSubscriptionsModelCheckNone();
  }
}

/**
 * What a checked read found, one line each: the main line names the Codex or
 * Claude Code version the list was asked as; then each model the Models
 * board marks new and where it sits, or that none is; then the catalog's
 * date, any model the account offers that Infinitary cannot run yet, and
 * any it offers that never runs with a ChatGPT account.
 */
export function checkedLines(list: ModelCheckList | undefined): {
  text: string;
  details?: string[];
} {
  // An answer naming a version and no program is an older home's, which named Codex alone.
  const text = !list?.clientVersion
    ? m.settingsSubscriptionsModelCheckDone()
    : list.client === "claude-code"
      ? m.settingsSubscriptionsModelCheckDoneClaude({ version: list.clientVersion })
      : m.settingsSubscriptionsModelCheckDoneAsked({ version: list.clientVersion });
  const details = [
    ...(list?.newModels === undefined
      ? []
      : list.newModels.length === 0
        ? [m.settingsSubscriptionsModelCheckNoNew()]
        : list.newModels.map((model) =>
            model.slots.length > 0
              ? m.settingsSubscriptionsModelCheckNewUsedAt({
                  model: model.name ?? model.id,
                  levels: levelList(model.slots),
                })
              : m.settingsSubscriptionsModelCheckNewNotInUse({ model: model.name ?? model.id }),
          )),
    ...(list?.catalogAt !== undefined
      ? [
          m.settingsSubscriptionsModelCheckCatalog({
            date: formatDate(list.catalogAt, { year: "numeric", month: "short", day: "numeric" }),
          }),
        ]
      : []),
    ...(list?.cannotRun?.length
      ? [
          m.settingsSubscriptionsModelCheckCannotRun({
            models: formatList(list.cannotRun.map((model) => model.name ?? model.id)),
          }),
        ]
      : []),
    ...(list?.failsWithChatGpt?.length
      ? [
          m.settingsSubscriptionsModelCheckChatGpt({
            models: formatList(list.failsWithChatGpt.map((model) => model.name ?? model.id)),
          }),
        ]
      : []),
  ];
  return details.length > 0 ? { text, details } : { text };
}

/**
 * Whether a row offers Check for new models: one of this Mac's own accounts,
 * switched on, whose provider has a read that sends nothing the person must
 * approve. A computer that runs work's rows share `AccountRow`'s menu but
 * offer none: `ComputerAccountGroups` passes them no check.
 */
export function offersModelCheck(account: Pick<AccountView, "providerId" | "enabled">): boolean {
  return account.enabled && checksModelsFree(account.providerId);
}

/**
 * Checks one account now and tells its row. A second press while the check
 * runs starts nothing more. Never rejects: a refused request is told on the
 * row in its own words.
 */
export async function checkModels(account: Pick<AccountView, "id" | "providerId">): Promise<void> {
  const accountId = account.id;
  const providerName = catalogEntry(account.providerId)?.name ?? account.providerId;
  if (useModelChecks.getState().lines[accountId]?.state === "running") return;
  setLine(accountId, { state: "running" });
  let done: ModelCheckLine;
  try {
    const { outcome, list } = await window.infinitary.models.check(accountId);
    done =
      outcome === "checked"
        ? { state: "done", outcome, ...checkedLines(list) }
        : { state: "done", outcome, text: checkLineText(outcome, providerName) };
  } catch (error) {
    done = {
      state: "done",
      outcome: "refused",
      text:
        error instanceof Error && error.message
          ? error.message
          : m.settingsSubscriptionsModelCheckFailed(),
    };
  }
  setLine(accountId, done);
  setTimeout(() => {
    if (useModelChecks.getState().lines[accountId] === done) setLine(accountId, undefined);
  }, CHECK_LINE_SHOWN_MS);
}
