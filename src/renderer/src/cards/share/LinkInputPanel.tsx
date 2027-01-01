import type { CardLinkInput, LinkNote, LinkVoter } from "@shared/cardLinkInput";
import { FACT_GAP } from "@shared/factGap";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useShellStore } from "../../app/store";
import { Button } from "../../design";
import { useCardLinkCounts, useCardLinkInput } from "./cardLinkInputView";
import { useLinkInputPanel } from "./linkInputPanelStore";

/** The shown card's count of what came in from its links (`cards.link-input`). */
export const SHOWN_CARD_LINK_INPUT = '[data-stage-entry="shown"] [data-card-link-input]';

/** The `cards.link-input` command's run: opens From the link for the card the shown card's count names. */
export function showShownCardLinkInput(): void {
  const count = document.querySelector<HTMLElement>(SHOWN_CARD_LINK_INPUT);
  const cardId = count?.dataset.cardLinkInput;
  if (cardId) useLinkInputPanel.getState().open(cardId);
}

const QUIET: React.CSSProperties = {
  margin: 0,
  fontSize: "var(--text-sm)",
  color: "var(--fg-3)",
  lineHeight: "var(--leading-body)",
};

const HEADING: React.CSSProperties = {
  margin: 0,
  fontSize: "var(--text-sm)",
  fontWeight: 500,
  color: "var(--fg-1)",
};

/** Words a screen reader says in place of a count the eye reads. */
const VISUALLY_HIDDEN: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};

const COUNT: React.CSSProperties = {
  fontFamily: "var(--font-ui)",
  fontSize: "var(--text-sm)",
  color: "var(--fg-2)",
};

/**
 * A typed name with its control and format characters - line breaks, direction overrides and isolates - made spaces,
 * so a name cannot start a line of its own or turn "(name not checked)" around.
 */
function plainName(name: string): string {
  return name
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

/**
 * How a person on the link is named: the name they typed, marked as not checked, or their guest number. On screen the
 * name sits in a direction isolate, so a right-to-left name keeps its mark beside it; a quote carries no isolate.
 */
export function voterWords(voter: LinkVoter, onScreen = true): string {
  const name = voter.name ? plainName(voter.name) : "";
  return name
    ? m.shareNameUnchecked({ name: onScreen ? `\u2068${name}\u2069` : name })
    : m.shareGuest({ guest: formatNumber(voter.guest) });
}

/** The voters' names joined for a line or a hover, in the order they voted. */
export function votersWords(voters: readonly LinkVoter[]): string {
  return voters.map((voter) => voterWords(voter)).join(", ");
}

/**
 * The quote Use in my reply puts in the person's unsent words, marked as a viewer's words so the person, and whoever
 * reads what they send, never takes it for theirs: a line naming the viewer, then every line of the note behind "> ",
 * so no line break or quote mark in the note can end the marking.
 */
export function noteQuote(note: Pick<LinkNote, "voter" | "text">): string {
  const lines = note.text.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/);
  return [
    m.cardLinkNoteQuote({ who: voterWords(note.voter, false) }),
    ...lines.map((line) => `> ${line}`),
  ].join("\n");
}

/**
 * Puts a note's quote into the card's own unsent reply, after what is already typed, and moves focus there; a past
 * card has no field of its own, so its quote goes into the message box. Nothing is sent: only the person sends it.
 */
export function putNoteInReply(cardId: string, note: Pick<LinkNote, "voter" | "text">): void {
  const quote = noteQuote(note);
  const state = useShellStore.getState();
  const field = document.querySelector<HTMLTextAreaElement>(
    `[data-card-reply="${CSS.escape(cardId)}"] textarea`,
  );
  if (field) {
    const typed = state.replyDrafts[cardId] ?? "";
    state.setReplyDraft(cardId, typed.trim() ? `${typed.trimEnd()}\n\n${quote}` : quote);
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
    return;
  }
  const typed = state.inputText;
  state.setInputText(typed.trim() ? `${typed.trimEnd()}\n\n${quote}` : quote);
  state.focusMainMessage();
}

/**
 * The count in a shared card's corner, beside its ⋯ menu: how many votes and notes came in from its links. Drawn only
 * once a card was shared, even after its link ended or while sharing is off, and it opens From the link.
 */
export function LinkInputCount({ cardId }: { cardId: string }) {
  const counts = useCardLinkCounts(cardId);
  const open = useLinkInputPanel((s) => s.open);
  if (!counts) return null;
  const words = `${m.cardLinkVoteCount({ count: counts.votes })}${FACT_GAP}${m.cardLinkNoteCount({ count: counts.notes })}`;
  return (
    <button
      type="button"
      data-card-link-input={cardId}
      aria-label={m.cardLinkInputOpen({ counts: words })}
      title={m.cardLinkInputOpen({ counts: words })}
      onClick={() => open(cardId)}
      style={{
        ...COUNT,
        height: 28,
        padding: "0 var(--space-2)",
        border: "1px solid var(--line-1)",
        borderRadius: "var(--radius-m)",
        background: "transparent",
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
    >
      {words}
    </button>
  );
}

/**
 * The count of link votes beside one of a shared card's buttons, with the voters' names on hover; nothing is picked,
 * since the author's own choice is still theirs to make.
 */
export function LinkButtonVotes({ cardId, actionId }: { cardId: string; actionId: string }) {
  const input = useCardLinkInput(cardId);
  const button = input?.buttons.find((b) => b.id === actionId);
  if (!button || button.count === 0) return null;
  const names = votersWords(button.voters);
  return (
    <span
      data-link-button-votes={actionId}
      title={names}
      style={{ ...COUNT, marginInlineStart: "var(--space-2)", color: "var(--fg-3)" }}
    >
      <span aria-hidden="true">{formatNumber(button.count)}</span>
      <span
        style={VISUALLY_HIDDEN}
      >{`${m.cardLinkVotesFromLink({ count: button.count })}: ${names}`}</span>
    </span>
  );
}

/** The window's one From the link view, open while `useLinkInputPanel` names a card. */
export function LinkInputPanelHost() {
  const cardId = useLinkInputPanel((s) => s.cardId);
  const close = useLinkInputPanel((s) => s.close);
  return cardId ? <LinkInputPanel key={cardId} cardId={cardId} onClose={close} /> : null;
}

/** The view's widest and narrowest width beside the card, and its gap from the card and the window's edge, in px. */
const BESIDE_MOST = 480;
const BESIDE_LEAST = 280;
const BESIDE_GAP = 16;

/**
 * Where From the link fits beside its card without covering it: the wider free side of the window next to the card's
 * entry, or undefined when neither side holds the narrowest view, where the view lies over the window's end edge.
 * Read again whenever the window or the card's entry changes size.
 */
function useBesideCard(cardId: string): { left: number; width: number } | undefined {
  const [place, setPlace] = useState<{ left: number; width: number } | undefined>(undefined);
  useEffect(() => {
    const entry = () =>
      document
        .querySelector(`[data-card-link-input="${CSS.escape(cardId)}"]`)
        ?.closest("[data-stage-entry]") ?? null;
    const measure = () => {
      const card = entry()?.getBoundingClientRect();
      if (!card) return setPlace(undefined);
      const right = window.innerWidth - card.right - 2 * BESIDE_GAP;
      const left = card.left - 2 * BESIDE_GAP;
      if (Math.max(right, left) < BESIDE_LEAST) return setPlace(undefined);
      if (right >= left) {
        const width = Math.min(BESIDE_MOST, right);
        return setPlace({ left: card.right + BESIDE_GAP, width });
      }
      const width = Math.min(BESIDE_MOST, left);
      setPlace({ left: card.left - BESIDE_GAP - width, width });
    };
    measure();
    const observer = new ResizeObserver(measure);
    const shown = entry();
    if (shown) observer.observe(shown);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [cardId]);
  return place;
}

/**
 * From the link (docs/card-links.md, "What came in from the link"): beside the card, every vote with who cast it and
 * every note with its place on the card, Use in my reply and Remove, then what sits on an earlier version. Every word
 * here was typed by someone with the link and is drawn as text; names are what people typed and are never checked.
 */
export function LinkInputPanel({ cardId, onClose }: { cardId: string; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const beside = useBesideCard(cardId);
  const titleId = useId();
  const input = useCardLinkInput(cardId);
  const [failed, setFailed] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  // Focus starts in the view and goes back to what had it, as a dialog's does; the card stays usable, uncovered
  // wherever the window has room beside it, so Tab is not held inside.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    root.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  const remove = async (noteId: string) => {
    setRemoving(noteId);
    setFailed(false);
    try {
      const answer = await window.infinitary.cardLinks.removeNote(cardId, noteId);
      // The pressed Remove button leaves with its note; focus moves to the view first so it is not dropped onto the
      // page, where Escape and Tab would no longer reach this view.
      if (answer.ok) root.current?.focus();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setRemoving(null);
    }
  };

  const use = (note: LinkNote) => {
    putNoteInReply(cardId, note);
    onClose();
  };

  const empty =
    input !== null && input.votes === 0 && input.notes === 0 && input.earlierVotes.length === 0;

  return createPortal(
    <div
      ref={root}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-link-input-panel={cardId}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      style={{
        position: "fixed",
        top: "var(--space-4)",
        bottom: "var(--space-4)",
        zIndex: 90,
        ...(beside
          ? { left: beside.left, width: beside.width }
          : {
              insetInlineEnd: "var(--space-4)",
              width: "min(calc(5 * var(--space-9)), calc(100vw - 2 * var(--space-4)))",
            }),
        overflowY: "auto",
        boxSizing: "border-box",
        background: "var(--bg-2)",
        border: "1px solid var(--line-2)",
        borderRadius: "var(--radius-l)",
        boxShadow: "var(--shadow-2)",
        padding: "var(--space-4)",
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-4)",
        textAlign: "start",
        outline: "none",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
        <h2
          id={titleId}
          style={{
            margin: 0,
            flex: 1,
            fontSize: "var(--text-md)",
            fontWeight: 500,
            color: "var(--fg-1)",
          }}
        >
          {m.cardLinkInputTitle()}
        </h2>
        <Button variant="ghost" size="sm" onClick={onClose}>
          {m.shareClose()}
        </Button>
      </div>
      <p style={QUIET}>{m.cardLinkInputLead()}</p>
      {failed ? (
        <p role="alert" style={{ ...QUIET, color: "var(--danger)" }}>
          {m.cardLinkNoteRemoveFailed()}
        </p>
      ) : null}
      {input === null ? null : empty ? (
        <p style={QUIET}>{m.cardLinkInputEmpty()}</p>
      ) : (
        <>
          <Votes input={input} />
          <Notes
            notes={input.now}
            heading={m.shareNotesHeading()}
            removing={removing}
            onUse={use}
            onRemove={remove}
          />
          {input.earlier.length > 0 || input.earlierVotes.length > 0 ? (
            <section style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
              <h3 style={HEADING}>{m.shareEarlierVersion()}</h3>
              {input.earlierVotes.length > 0 ? (
                <ul style={LIST}>
                  {input.earlierVotes.map((vote) => (
                    <VoteRow
                      key={vote.label}
                      label={vote.label}
                      count={vote.count}
                      voters={vote.voters}
                    />
                  ))}
                </ul>
              ) : null}
              <Notes notes={input.earlier} removing={removing} onUse={use} onRemove={remove} />
            </section>
          ) : null}
        </>
      )}
    </div>,
    document.body,
  );
}

const LIST: React.CSSProperties = {
  margin: 0,
  padding: 0,
  listStyle: "none",
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-2)",
};

function VoteRow({
  label,
  count,
  voters,
}: {
  label: string;
  count: number;
  voters: readonly LinkVoter[];
}) {
  return (
    <li data-link-vote="" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <div style={{ display: "flex", gap: "var(--space-2)", alignItems: "baseline" }}>
        <span
          style={{
            flex: 1,
            fontSize: "var(--text-sm)",
            color: "var(--fg-1)",
            overflowWrap: "anywhere",
          }}
        >
          {label}
        </span>
        <span style={COUNT}>{formatNumber(count)}</span>
      </div>
      {voters.length > 0 ? (
        <span style={{ ...QUIET, fontSize: "var(--text-xs)" }}>{votersWords(voters)}</span>
      ) : null}
    </li>
  );
}

function Votes({ input }: { input: CardLinkInput }) {
  const questions = input.questions.filter((q) => q.options.length > 0);
  if (questions.length === 0 && input.buttons.length === 0) return null;
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      <h3 style={HEADING}>{m.cardLinkInputVotes()}</h3>
      {questions.map((question) => (
        <ul key={question.name} data-link-question={question.name} style={LIST}>
          {question.options.map((option) => (
            <VoteRow
              key={option.value}
              label={option.label}
              count={option.count}
              voters={option.voters}
            />
          ))}
        </ul>
      ))}
      {input.buttons.length > 0 ? (
        <>
          <h4 style={{ ...HEADING, fontWeight: 400, color: "var(--fg-2)" }}>
            {m.shareWhatWouldYouDo()}
          </h4>
          <ul data-link-buttons="" style={LIST}>
            {input.buttons.map((button) => (
              <VoteRow
                key={button.id}
                label={button.label}
                count={button.count}
                voters={button.voters}
              />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function placeWords(note: LinkNote): string {
  if (note.place?.excerpt) return m.cardLinkNoteOnWords({ excerpt: note.place.excerpt });
  if (note.place?.picture) return m.cardLinkNoteOnPicture();
  return m.cardLinkNoteOnCard();
}

function Notes({
  notes,
  heading,
  removing,
  onUse,
  onRemove,
}: {
  notes: readonly LinkNote[];
  heading?: string;
  removing: string | null;
  onUse: (note: LinkNote) => void;
  onRemove: (noteId: string) => void;
}) {
  if (notes.length === 0) return null;
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
      {heading ? <h3 style={HEADING}>{heading}</h3> : null}
      <ul style={{ ...LIST, gap: "var(--space-3)" }}>
        {notes.map((note) => (
          <li
            key={note.id}
            data-link-note={note.id}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-1)",
              padding: "var(--space-2) var(--space-3)",
              border: "1px solid var(--line-1)",
              borderRadius: "var(--radius-m)",
              background: "var(--bg-1)",
            }}
          >
            <span style={{ ...QUIET, fontSize: "var(--text-xs)", overflowWrap: "anywhere" }}>
              {placeWords(note)}
            </span>
            <NoteText note={note} />
            {note.replies.length > 0 ? (
              <ul
                style={{
                  ...LIST,
                  paddingInlineStart: "var(--space-3)",
                  borderInlineStart: "2px solid var(--line-1)",
                }}
              >
                {note.replies.map((reply) => (
                  <li key={reply.id} data-link-note-reply={reply.id}>
                    <NoteText note={reply} />
                  </li>
                ))}
              </ul>
            ) : null}
            <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
              <Button variant="secondary" size="sm" onClick={() => onUse(note)}>
                {m.cardLinkNoteUse()}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                pending={removing === note.id}
                disabled={removing !== null && removing !== note.id}
                onClick={() => onRemove(note.id)}
              >
                {m.cardLinkNoteRemove()}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A note's writer and words; React draws both as text, so markup or a script in them stays words on the page. */
function NoteText({ note }: { note: Pick<LinkNote, "voter" | "text"> }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <span
        style={{
          fontSize: "var(--text-xs)",
          fontWeight: 500,
          color: "var(--fg-2)",
          overflowWrap: "anywhere",
        }}
      >
        {voterWords(note.voter)}
      </span>
      <p
        style={{
          margin: 0,
          fontSize: "var(--text-sm)",
          color: "var(--fg-1)",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          lineHeight: "var(--leading-body)",
        }}
      >
        {note.text}
      </p>
    </div>
  );
}
