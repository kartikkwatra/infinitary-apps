import type { NamedCheck } from "./checkNames.ts";
import * as m from "./i18n/messages.generated.ts";
import { type Said, said } from "./i18n/said.ts";

/**
 * What the checks that did not pass say in one line, for every place that says it to a person:
 * the Batches card, a held batch in Settings and a merge card's Batch check. No failed check is
 * called the first unless the host's own times say so, and a cancelled one is never said to have
 * failed, nor to be harmless. `running` is whether other checks still run, said only where one check
 * failed: with more, the rest are not all running.
 */
export function checksLead(named: NamedCheck, running = false): Said {
  if ("count" in named) {
    const { count } = named;
    if (named.how === "cancelled") return said("uiChecksNoneFailed", { count });
    if (named.how === "failed") return said("uiChecksFailedCount", { count });
    return said("uiChecksNotPassed", { count });
  }
  const { check, more } = named;
  if (more === 0) return said(running ? "uiChecksFailedRunning" : "uiChecksFailed", { check });
  return more === 1
    ? said("uiChecksFailedFirst", { check })
    : said("uiChecksFailedFirstMore", { check, count: more });
}

/**
 * `checksLead` in the process's own language, for the panels. It calls each message `checksLead`
 * names: `wordSaid` would keep the whole catalog in the library every panel loads.
 */
export function checksLeadWords(named: NamedCheck, running = false): string {
  if ("count" in named) {
    const { count } = named;
    if (named.how === "cancelled") return m.uiChecksNoneFailed({ count });
    if (named.how === "failed") return m.uiChecksFailedCount({ count });
    return m.uiChecksNotPassed({ count });
  }
  const { check, more } = named;
  if (more === 0) return running ? m.uiChecksFailedRunning({ check }) : m.uiChecksFailed({ check });
  return more === 1
    ? m.uiChecksFailedFirst({ check })
    : m.uiChecksFailedFirstMore({ check, count: more });
}
