import { formatDate, formatDaysAgo } from "@shared/i18n/format";
import { SECRETS_WORDS } from "@shared/secrets";

function daysAgo(at: number): number {
  const start = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return Math.round((start(new Date()) - start(new Date(at))) / 86_400_000);
}

const dateOf = (at: number) => formatDate(at, { month: "short", day: "numeric" });

/** The day for a sentence that is still written in English alone (`SECRETS_WORDS`). */
export function dayOf(at: number): string {
  const days = daysAgo(at);
  if (days === 0) return SECRETS_WORDS.today;
  if (days === 1) return SECRETS_WORDS.yesterday;
  return dateOf(at);
}

/** The day for a sentence from the catalog, whose nearest days read in the app's language. */
export function spokenDayOf(at: number): string {
  const days = daysAgo(at);
  return days === 0 || days === 1 ? formatDaysAgo(days) : dateOf(at);
}
