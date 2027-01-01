import { PASTED_TEXT_NAME, type SentFile } from "./attachments";
import type { CardMessage } from "./cards";
import type { CardIntent } from "./intents";
import type { InvokeChannel, InvokeRequest, ViewInvokeChannel } from "./ipc";
import { base64Bytes, isTurnReferencedFile } from "./pictureSets";
import { SETTINGS_CHANGE_PRESSES } from "./settingsChangePresses";

/** What a reply's line shows; `pictures` alone, since the first mate's computer names each picture it kept. */
export type ReplyLine = Pick<CardMessage, "text" | "notes" | "answers" | "files"> & {
  pictures?: true;
};

/** A reply under a card, by the line it joins the thread with. */
export type ReplyPress = { kind: "reply"; card: string; line: ReplyLine };

function replyLine(reply: InvokeRequest<"inf:cards:reply">[1]): ReplyLine {
  if (typeof reply === "string") return { text: reply };
  const files: SentFile[] = [
    ...(reply.files ?? []).map(({ text, name }) => ({
      name: name ?? PASTED_TEXT_NAME,
      bytes: new TextEncoder().encode(text).length,
      ...(name ? {} : { pasted: true as const }),
    })),
    ...(reply.attachedFiles ?? []).map((file) => ({
      name: file.name,
      bytes: isTurnReferencedFile(file) ? file.bytes : base64Bytes(file.data),
    })),
  ];
  return {
    text: reply.text ?? "",
    ...(reply.notes?.length ? { notes: reply.notes } : {}),
    ...(reply.answers?.length ? { answers: reply.answers } : {}),
    ...(files.length ? { files } : {}),
    ...(reply.images?.length ? { pictures: true } : {}),
  };
}

/**
 * What a press changes, as its request alone says it: the window fills in the
 * lifecycle and offer of the card it drew (src/renderer/src/app/pressLedger.ts).
 * `action` is the choice's button, and `corner` marks the card's minus, whose
 * close the card's own corner turns into a put aside.
 */
export type ChangePress = (CardIntent & { action?: string; corner?: true }) | ReplyPress;

/**
 * How a change request ended: the first mate's computer took it, refused it
 * (with nothing changed), or went out of reach before its answer came, so
 * whether it made the change is not known.
 */
export type ChangeOutcome = "accepted" | "refused" | "lost";

/** What the page hears of each change request it makes (primitives/predicted-changes.md). */
export type ChangeEvent =
  /** Told before the request leaves; `press` is what the window draws at once, when its class draws anything. */
  | { phase: "sent"; id: number; channel: InvokeChannel; press?: ChangePress }
  /** Told before the request's own caller hears its answer. */
  | { phase: "settled"; id: number; channel: InvokeChannel; outcome: ChangeOutcome };

/** How a window shows one change request from its press until the first mate's computer has it. */
export type PressClass<C extends ViewInvokeChannel = ViewInvokeChannel> =
  /** Drawn at the press as the change done, by the intent table's fold and evidence (./intents.ts). */
  | { shows: "at-press"; press: (...args: InvokeRequest<C>) => ChangePress | undefined }
  /** Drawn at the press over the view a Settings section saves, by its own draw (src/renderer/src/settings/settingSave.ts). */
  | { shows: "at-press"; over: "saved view" }
  /** Only the first mate's computer can say what comes of it, so its control reads as working, within a frame. */
  | { shows: "working"; why: string }
  /** The person changed nothing they are looking at. */
  | { shows: "nothing"; why: string };

/**
 * Every change request a window can send, by its channel, with how the window
 * shows it (primitives/predicted-changes.md). A request that joins the contract
 * joins this table or the check refuses it (`unclassedChanges`,
 * changePresses.test.ts); one not yet moved onto the press ledger is named in
 * `NOT_YET_MOVED` instead.
 */
// i18n-exempt: each reason is read by the table's check and its readers, never shown
export const CHANGE_PRESSES: { [C in ViewInvokeChannel]?: PressClass<C> } = {
  "inf:cards:act": {
    shows: "at-press",
    press: (card, action) => ({ kind: "choose", card, action }),
  },
  "inf:cards:minimize": {
    shows: "at-press",
    press: (card, aside) => ({ kind: aside ? "putAside" : "bringBack", card }),
  },
  "inf:cards:close": {
    shows: "at-press",
    press: (card) => ({ kind: "close", card, corner: true }),
  },
  "inf:cards:note-done": { shows: "at-press", press: (card) => ({ kind: "close", card }) },
  "inf:cards:seen-update": {
    shows: "at-press",
    press: (card, lifecycle, update) => ({ kind: "seen", card, lifecycle, update }),
  },
  "inf:cards:reply": {
    shows: "at-press",
    press: (card, words) => ({ kind: "reply", card, line: replyLine(words) }),
  },
  "inf:cards:seen": {
    shows: "nothing",
    why: "An older first mate's sighting of an offer, which no window draws",
  },
  "inf:cards:draft": {
    shows: "nothing",
    why: "The unsent words and picks already stand in the card's own fields",
  },
  "inf:cards:show": {
    shows: "nothing",
    why: "An open: the card it brings forward is the first mate's computer's to say",
  },
  "inf:cards:show-past": {
    shows: "nothing",
    why: "An open: a closed card is read before it can be drawn",
  },
  "inf:cards:open-page": {
    shows: "nothing",
    why: "An open: the task's browser says whether it takes the page",
  },
  ...SETTINGS_CHANGE_PRESSES,
};

/**
 * The change requests whose presses still wait for their answer, by name: the
 * messages, tasks, panels and the rest move onto the ledger after the cards.
 * A request leaves this list as it joins `CHANGE_PRESSES`, and none joins it.
 */
export const NOT_YET_MOVED: ReadonlySet<ViewInvokeChannel> = new Set<ViewInvokeChannel>([
  "inf:converse",
  "inf:conversation:take-back",
  "inf:firstmate:interrupt",
  "inf:firstmate:try-again",
  "inf:task:abort",
  "inf:task:delete",
  "inf:task:steer",
  "inf:task:interrupt",
  "inf:task:run",
  "inf:task:close-done",
  "inf:task:pin",
  "inf:task:tags",
  "inf:task:move",
  "inf:task:switch-model",
  "inf:task:switch-effort",
  "inf:card-links:create",
  "inf:card-links:update",
  "inf:card-links:end",
  "inf:card-links:show-decision",
  "inf:card-links:post-switch",
  "inf:card-link-input:remove",
  "inf:call:start",
  "inf:call:audio",
  "inf:call:card",
  "inf:call:output",
  "inf:call:moved",
  "inf:call:end",
  "inf:tasks:opened",
  "inf:browser:size",
  "inf:window:front",
  "inf:window:someone-here",
  "inf:browser:input",
  "inf:browser:stop",
  "inf:browser:reopen",
  "inf:browser:take",
  "inf:browser:ask",
  "inf:browser:return",
  "inf:plugins:fetch",
  "inf:plugins:personal:mounts",
  "inf:plugins:invoke",
  "inf:plugins:db",
  "inf:plugins:retry",
  "inf:plugins:update",
  "inf:plugins:allow",
  "inf:plugins:remove",
  "inf:plugins:ask-firstmate",
  "inf:plugins:pressed",
  "inf:plugins:integrations",
  "inf:plugins:settings:change",
  "inf:plugins:ask-again",
]);

/**
 * What is wrong with the table, by channel: a change request with no class and
 * no place on the not-yet-moved list, one that has both, and a line for a
 * request that is gone or changes nothing.
 */
export function unclassedChanges(
  changing: readonly string[],
  classed: readonly string[],
  waiting: ReadonlySet<string>,
): string[] {
  const has = new Set(classed);
  return [
    ...changing.filter((channel) => has.has(channel) === waiting.has(channel)),
    ...[...has, ...waiting].filter((channel) => !changing.includes(channel)),
  ];
}

/** The press a request makes on a card, when its class draws one there. */
export function pressOf(channel: string, args: readonly unknown[]): ChangePress | undefined {
  const row = CHANGE_PRESSES[channel as ViewInvokeChannel] as PressClass | undefined;
  if (row?.shows !== "at-press" || !("press" in row)) return undefined;
  return (row.press as (...args: readonly unknown[]) => ChangePress | undefined)(...args);
}
