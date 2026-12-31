import { type AllowYes, type AskingTask, allowWhySaid } from "@shared/allowMenu";
import * as m from "@shared/i18n/messages.generated";
import { type Said, said, wordSaid } from "@shared/i18n/said";
import { type IntegrationApprovalChoice, placeWords } from "@shared/integrations";
import { placeOf } from "@shared/placeFacts";
import type { IntegrationAsk, SavedScope } from "@shared/writeAsk";
import { WHOLE_ACTION } from "../integrations/scopes";
import { escapeCardText } from "./cardText";

/**
 * What an approval card for a connection's calls says of each yes in its
 * Allow menu, how its title names the task that asks, and its Task and Why it
 * asks rows (docs/integrations.md, "The Allow menu").
 */

/** What the task's yes leaves asking, in the words its card already uses. */
export type StillAsks =
  | "integrationsAskStillRemovals"
  | "integrationsAskStillChanges"
  | "integrationsAskStillElse";

/** The yes a choice gives on a card holding one call. */
export function askYes(
  ask: IntegrationAsk,
  choice: IntegrationApprovalChoice,
  still: StillAsks,
): AllowYes | undefined {
  switch (choice) {
    case "once":
      return {
        kind: "once",
        row: said("integrationsAskOnce"),
        detail: said("integrationsAskOnceLine"),
        button: said("allowButtonOnce"),
        reach: [said("allowReachRequest")],
      };
    case "task": {
      if (!ask.scope) return undefined;
      const { detail, reach } = taskReach(ask.scope);
      return {
        kind: "task",
        row: said("allowRowTask"),
        detail,
        button: said("integrationsAskTask"),
        reach: [reach, said(still)],
      };
    }
    case "always":
      return ask.always === "place" && ask.scope
        ? {
            kind: "place",
            row: said("allowRowAlwaysHere"),
            detail:
              ask.by === undefined
                ? said("integrationsAskAlwaysHereLine")
                : said("integrationsAskAlwaysPlaceLine", { place: placeWords(ask.scope) }),
            button: said("integrationsAskAlwaysHere"),
            reach: [hereReach(ask.scope)],
          }
        : {
            kind: "always",
            row: said("allowRowAlways"),
            detail: said("integrationsAskAlwaysLine"),
            button: said("integrationsAskAlways"),
            reach: [said("allowReachAlwaysAction")],
          };
    default:
      return undefined;
  }
}

/** The yes that sends a kept write and has the first mate keep its words as a standing direction. */
export function standingYes(): AllowYes {
  return {
    kind: "standing",
    row: said("allowRowStanding"),
    detail: said("allowDetailStanding"),
    button: said("allowButtonStanding"),
    reach: [said("allowReachStanding")],
  };
}

/** The yes a choice gives on a card holding several calls, which answers its ticked rows. */
export function rowsYes(
  choice: IntegrationApprovalChoice,
  here: boolean,
  still: StillAsks,
): AllowYes | undefined {
  switch (choice) {
    case "once":
      return {
        kind: "once",
        row: said("integrationsAskOnce"),
        detail: said("allowDetailTickedRequests"),
        button: said("allowButtonOnce"),
        reach: [said("allowReachTickedRequests")],
      };
    case "task":
      return {
        kind: "task",
        row: said("allowRowTask"),
        detail: said("allowDetailTaskRows"),
        button: said("integrationsAskTask"),
        reach: [said("allowReachTaskRows"), said(still)],
      };
    case "always":
      return here
        ? {
            kind: "place",
            row: said("allowRowAlwaysHere"),
            detail: said("allowDetailHereRows"),
            button: said("integrationsAskAlwaysHere"),
            reach: [said("allowReachHereRows")],
          }
        : {
            kind: "always",
            row: said("allowRowAlways"),
            detail: said("allowDetailAlwaysActions"),
            button: said("integrationsAskAlways"),
            reach: [said("allowReachAlwaysActions")],
          };
    default:
      return undefined;
  }
}

function taskReach(scope: SavedScope): { detail: Said; reach: Said } {
  const place = placeOf(scope);
  // New files in My Drive share the whole action's empty key, not its words.
  if (!place)
    return scope.key === WHOLE_ACTION.key && scope.words === WHOLE_ACTION.words
      ? { detail: said("allowDetailTaskWhole"), reach: said("allowReachTaskWhole") }
      : {
          detail: said("allowDetailTaskFor", { covers: scope.words }),
          reach: said("allowReachTaskFor", { covers: scope.words }),
        };
  const project = place.container;
  if (project !== undefined && place.size === "changes")
    return {
      detail: said("allowDetailTaskChanges", { project }),
      reach: said("allowReachTaskChanges", { project }),
    };
  if (project !== undefined && place.size === "removals")
    return {
      detail: said("allowDetailTaskRemovals", { project }),
      reach: said("allowReachTaskRemovals", { project }),
    };
  if (project !== undefined && place.size === "container")
    return {
      detail: said("allowDetailTaskContainer", { project }),
      reach: said("allowReachTaskContainer", { project }),
    };
  return { detail: said("allowDetailTaskExact"), reach: said("allowReachTaskExact") };
}

function hereReach(scope: SavedScope): Said {
  const place = placeOf(scope);
  if (place?.container !== undefined && place.size === "changes")
    return said("allowReachHereChanges", { project: place.container });
  if (place) return said("allowReachHereExact", { path: place.path });
  return said("allowReachHere", { place: scope.words });
}

/** A one-call card's title: the task that asks, what it would do and where. */
export function askTitle(ask: IntegrationAsk, task: AskingTask): string {
  const place = placeOf(ask.scope);
  const at = { task: task.short, place: ask.place };
  if (place) {
    const project = place.container;
    if (project === undefined)
      return place.removes ? m.allowTitleRemovalAt(at) : m.allowTitleChangeAt(at);
    if (!place.removes) return m.allowTitleChange({ ...at, project });
    return place.size === "container"
      ? m.allowTitleDelete({ ...at, project })
      : m.allowTitleRemoval({ ...at, project });
  }
  const action = ask.label ?? ask.action;
  // A label that already ends with its place names it once.
  return action.toLowerCase().endsWith(` on ${ask.place.toLowerCase()}`)
    ? m.allowTitleAction({ task: task.short, action })
    : m.allowTitleActionOn({ ...at, action });
}

function whyWords(ask: IntegrationAsk): string | undefined {
  return ask.why && wordSaid(allowWhySaid(ask.why));
}

/** The one reason every row of a card shares, if they share one. */
function sharedWhy(listed: readonly IntegrationAsk[]): string | undefined {
  const [first, ...rest] = new Set(listed.map(whyWords));
  return rest.length === 0 ? first : undefined;
}

/**
 * The first rows of a card's facts: the task by its full title and key, which
 * the window links, then the check's reason once when every call shares it.
 */
export function askerRows(task: AskingTask, listed: readonly IntegrationAsk[]): string {
  const why = sharedWhy(listed);
  const title = task.key ? `${task.title} (${task.key})` : task.title;
  return [
    `<dt>${escapeCardText(m.allowLabelTask())}</dt><dd data-inf-ask-task>${escapeCardText(title)}</dd>`,
    why
      ? `<dt>${escapeCardText(m.allowLabelWhy())}</dt><dd data-inf-ask-asks>${escapeCardText(why)}</dd>`
      : "",
  ].join("");
}

/** A row's own reason, where the card's rows have different ones. */
export function rowWhy(ask: IntegrationAsk, listed: readonly IntegrationAsk[]): string {
  const why = whyWords(ask);
  return why && !sharedWhy(listed)
    ? `<p class="inf-muted" data-inf-ask-asks>${escapeCardText(m.allowLabelWhy())}: ${escapeCardText(why)}</p>`
    : "";
}
