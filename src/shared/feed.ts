import { cutText } from "@shared/textCut";
import { deviceJoinedSaid } from "./deviceJoined";
import { PLACE_SAID } from "./deviceNames";
import type { FmEvent } from "./events";
import type { FeedLine } from "./feedLine";
import { isFeedEvent, writesFeedLine } from "./feedRule.ts";
import { englishOf, type Said, type SaidPart, said, saidPart, saidPartSchema } from "./i18n/said";
import { plainProblem, plainProblemSaid } from "./plainProblem";
import { withoutIntentLead } from "./rigor";
import { deviceSignedOutLine } from "./signIns";

/**
 * The one mapping from FmEvents to activity-feed lines, shared by the
 * renderer (live display) and main (persistence, P10) so the feed the user
 * sees and the feed that survives a restart can never drift apart.
 *
 * Since task-system P3 the feed is a VIEW over two tables: a task's own
 * timeline (`task_events` where feed = 1, authored into a line by
 * `src/core/tasks/taskFeed.ts` and carried live as the `task_event`
 * FmEvent) and the few task-less lines this mapping still persists into
 * `activity_events`. The task-bound cases this function used to author
 * (a spawn, a report, a landing, a decommission, a crewmate's failed turn)
 * left it with the events that now write the timeline; the feed line for
 * each is derived from the record, so it cannot disagree with it.
 */

export { type FeedLine, feedLineSchema } from "./feedLine";
export { feedRelativeAge } from "./relativeAge";

/** The semantic trail a timeline event paints (shared by the core's authoring). */
export function taskFeedKind(kind: string, closedStatus?: string): FeedLine["kind"] {
  if (kind === "landed" || kind === "merged") return "ok";
  if (kind === "status" && closedStatus === "done") return "ok";
  if (kind === "failed") return "danger";
  if (kind === "status" && closedStatus === "dropped") return "warn";
  if (kind === "ci") return "warn";
  return "info";
}

export const FEED_REPORT_LIMIT = 120;

/**
 * First sentence of a report, capped for the activity feed. A five-heading
 * report's Intent section restates the ask, so the sentence is taken after
 * it (`withoutIntentLead`).
 */
export function reportSummary(text: string, limit = FEED_REPORT_LIMIT): string {
  const collapsed = withoutIntentLead(text).replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  const sentence = collapsed.match(/^(.+?[.!?])(?:\s|$)/)?.[1] ?? collapsed;
  return sentence.length <= limit ? sentence : cutText(sentence, limit).trimEnd();
}

/**
 * The panel a captain's change came from, as a line's fill: the saved fact of
 * one of the app's own panels' title, worded where the line is shown, or the
 * title as written, for a panel added from elsewhere or a line saved before
 * the fact was.
 */
function panelFill(panel: string, panelSaid: SaidPart | undefined): string | SaidPart {
  return panelSaid ?? panel;
}

/**
 * A change's whole Activity line, led by who made it and, for the captain's,
 * the panel it was made in (docs/ui-plugins.md, "Changing settings"): `text`
 * is the change's English, or its fact (`donePart` on the action), so the
 * change's words follow the reader's language beside the panel's title.
 */
export function changeLineSaid(
  actor: string | undefined,
  text: string | SaidPart,
  panel?: string,
  panelSaid?: SaidPart,
): Said {
  return actor === "captain"
    ? panel
      ? said("feedCaptainSetInPanel", { text, panel: panelFill(panel, panelSaid) })
      : said("feedCaptainSet", { text })
    : actor
      ? said("feedFirstMateSet", { text })
      : said("feedPersonalized", { text });
}

/**
 * A whole line the captain's change in a panel made, led by who and the panel
 * (docs/ui-plugins.md, "Changing settings"): its fact worded where it is shown
 * when it is one level deep, else its English.
 */
function inPanel(panel: string | SaidPart, text: string, fact?: Said): Omit<FeedLine, "at"> {
  const part = fact ? saidPartSchema.safeParse(fact) : null;
  return line(
    "info",
    said("feedCaptainSetInPanel", {
      text: part?.success ? part.data : text || (fact ? englishOf(fact) : ""),
      panel,
    }),
  );
}

/**
 * Who set a fact, as a line's lead ("Captain · "); none when the app did. The
 * lead fills a blank of the line's own fact, and a fill holds one level, so
 * the panel it names is the title as written, never the title's fact; a line
 * whose fact fills the lead's blank instead names it (`changeLineSaid`).
 */
export function byWho(actor: string | undefined, panel?: string): string | SaidPart {
  return actor === "captain"
    ? panel
      ? saidPart("feedByCaptainInPanel", { panel })
      : saidPart("feedByCaptain")
    : actor === "firstmate"
      ? saidPart("feedByFirstMate")
      : "";
}

const DELIVERY_SAID: Readonly<Record<string, SaidPart>> = {
  "direct-pr": saidPart("feedDeliveryPull"),
  "queue-pr": saidPart("feedDeliveryBatched"),
  "local-only": saidPart("feedDeliveryLocal"),
  "in-place": saidPart("feedDeliveryInPlace"),
};

const CARE_SAID: Readonly<Record<string, SaidPart>> = {
  quick: saidPart("feedCareQuick"),
  standard: saidPart("feedCareStandard"),
  reviewed: saidPart("feedCareReviewed"),
};

function line(kind: FeedLine["kind"], fact: Said): Omit<FeedLine, "at"> {
  return { kind, text: englishOf(fact), said: fact };
}

const ABILITY_SAID = {
  control: { on: "feedComputerControlOn", off: "feedComputerControlOff" },
  work: { on: "feedComputerWorkOn", off: "feedComputerWorkOff" },
} as const;

function deviceAbilityLine(
  event: Extract<FmEvent, { type: "device_ability" }>,
): Omit<FeedLine, "at"> {
  const where = event.changedOn ? saidPart("feedChangedOn", { name: event.changedOn }) : "";
  return line(
    "info",
    said(ABILITY_SAID[event.ability][event.on ? "on" : "off"], { name: event.name, where }),
  );
}

export function feedLineFrom(event: FmEvent): Omit<FeedLine, "at"> | null {
  if (!isFeedEvent(event) || !writesFeedLine(event)) return null;
  switch (event.type) {
    case "task_event":
      return {
        kind: taskFeedKind(event.kind),
        text: event.text,
        taskKey: event.key,
        ...(event.said ? { said: event.said } : {}),
      };
    case "firstmate_note":
      // The captain's call: show the note's own words. Activity and the
      // whisper paint this text as saved; lines already stored keep the
      // old prefix until retention drops them. A note the app wrote as a
      // fact keeps it beside its words.
      return {
        kind: event.tone ?? "info",
        text: event.text,
        ...(event.said ? { said: event.said } : {}),
      };
    case "memory_noted":
      return line("info", said("feedRemembered", { text: event.text }));
    case "personalized":
      if (event.said) return line("info", event.said);
      // Tier A of talk-to-personalize: the change is the line, no card.
      return line("info", changeLineSaid(event.actor, event.text, event.panel, event.panelSaid));
    case "user_turn": {
      const preview = reportSummary(event.text);
      return line("you", preview ? said("feedCaptainSaid", { preview }) : said("feedCaptainImage"));
    }
    case "repo_setup": {
      const fills = { who: byWho(event.actor), name: event.name };
      if (event.project)
        return line(
          "info",
          said("feedProjectRepositoryAdded", { ...fills, project: event.project }),
        );
      return line(
        "info",
        event.kind === "clone"
          ? said("feedProjectCloned", fills)
          : event.kind === "init"
            ? said("feedProjectCreated", fills)
            : said("feedProjectLinked", fills),
      );
    }
    case "repo_configured": {
      // The standing rigor is named only when the repository declares one
      // (delivery rigor phase 3); a derived rigor is the default and says
      // nothing here.
      if (event.panel && (event.said || event.description))
        return inPanel(
          panelFill(event.panel, event.panelSaid),
          event.description ?? "",
          event.said,
        );
      if (event.said)
        return { kind: "info", text: event.description ?? englishOf(event.said), said: event.said };
      if (event.description) return { kind: "info", text: event.description };
      const fills = {
        who: byWho(event.actor, event.panel),
        name: event.name,
        delivery: DELIVERY_SAID[event.delivery] ?? event.delivery,
        merging: event.autonomy ? saidPart("feedMergesOnItsOwn") : saidPart("feedAsksFirst"),
      };
      return line(
        "info",
        event.rigor
          ? said("feedProjectSettingsCare", {
              ...fills,
              care: CARE_SAID[event.rigor] ?? event.rigor,
            })
          : said("feedProjectSettings", fills),
      );
    }
    case "repo_runs_on":
      if (event.panel)
        return inPanel(panelFill(event.panel, event.panelSaid), event.text, event.said);
      return { kind: "info", text: event.text, ...(event.said ? { said: event.said } : {}) };
    case "repo_unregistered":
      return line(
        "info",
        said("feedProjectRemoved", { who: byWho(event.actor), name: event.name }),
      );
    case "device_joined":
      return line("info", deviceJoinedSaid(event));
    case "device_update":
    case "device_setup":
      return { kind: event.tone, text: event.text, ...(event.said ? { said: event.said } : {}) };
    case "device_connection":
      return { kind: event.tone, text: event.text };
    case "device_left":
      return line("info", said("feedComputerLeft", { name: event.name }));
    case "device_ability":
      return deviceAbilityLine(event);
    case "device_scheduler":
      return line(
        "info",
        said(event.on ? "feedComputerSchedulerOn" : "feedComputerSchedulerOff", {
          name: event.name,
          where: event.changedOn ? saidPart("feedChangedOn", { name: event.changedOn }) : "",
        }),
      );
    case "server_silent":
      return line(
        "warn",
        said(event.outcome === "woken" ? "feedServerWoken" : "feedServerRestarted", {
          computer: event.name ?? PLACE_SAID.this,
          minutes: Math.max(1, Math.round(event.silentMs / 60_000)),
        }),
      );
    case "stop_unasked":
      return line("warn", said(event.held ? "feedStopUnaskedHeld" : "feedStopUnasked"));
    case "device_reset_removal":
      return event.outcome === "removed"
        ? line("info", said("feedResetRemovalRemoved", { name: event.name }))
        : line("warn", said("feedResetRemovalStayed", { name: event.name }));
    case "device_signed_in":
      return line(
        "info",
        said("feedComputerSignedIn", { who: event.who, provider: event.provider }),
      );
    case "device_signed_out":
      return deviceSignedOutLine(event);
    case "turn_failed":
      // The raw error stays on the Firstmate's failure card and in Observe;
      // the feed says what it means (the vocabulary's error row).
      return line(
        "danger",
        said("feedFirstMateProblem", {
          problem: event.replyRefused
            ? plainProblemSaid(event.error, { replyRefused: event.replyRefused })
            : plainProblem(event.error),
        }),
      );
    default: {
      // Adding a listed type without its author, or an author without its type, fails typecheck.
      const unhandled: never = event;
      return unhandled;
    }
  }
}

/**
 * The contract change whose home stamps each numbered `inf:event` push that
 * changes Activity with `changesFeed: true`, from `changesFeed`, so a phone
 * reads Activity again on the stamp and keeps no list of event types
 * (`src/shared/contract-changes/feed-push-stamp.md`).
 */
export const FEED_PUSH_STAMP = "feed-push-stamp";
