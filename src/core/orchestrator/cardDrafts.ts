import type { AllowKind } from "@shared/allowMenu";
import type { StoredBuildSettings } from "@shared/buildSettings";
import { answersQuestion } from "@shared/cardAnswers";
import {
  type CardDraft,
  type CardDraftChange,
  type CardDraftChanged,
  type CardDraftPassed,
  emptyDraft,
} from "@shared/cardDrafts";
import type { CardNote } from "@shared/cardNotes";
import { withoutQuestionWords } from "@shared/cardNoteTargets";
import { CARD_ANSWERS_MAX_BYTES, CARD_MAX_ANSWERS, cardAnswersBytes } from "@shared/cards";
import type { FrameAnswer } from "@shared/plugins/bridge";
import type { KeptCardDraft, KeptPutOff } from "@shared/putOff";
import type { StoredReviewModelPick } from "@shared/reviewModelPick";
import { sentAnswers } from "../storage/cardEvidenceStore";
import type { AppDatabase } from "../storage/db";

/**
 * Each shown card's unsent draft (docs/card-authoring.md, "Unsent picks
 * follow you"): the one writer of `card_drafts`, the review button's model
 * pick, the Allow button's yes and the approval's settings among its parts. Every window that shows a
 * card reads its draft at each welcome and sends what it changed, and the
 * app writes Recommend defaults' picks as a card arrives, is revised or
 * comes back (`prefill`) and empties the field's words and notes with a
 * reply (`replied`); each
 * change goes to every window as a live frame (`inf:cards:draft`), never
 * through the journal. The table's triggers delete a card's draft in the
 * same write that resolves or removes the card. A card that ended but is
 * still up, in front of the captain or put aside, keeps its draft past that
 * write (`leaving`, `stay`) until they close it, when a trigger deletes it too.
 * A change for a card that is neither open nor ended there is refused, so a deleted draft
 * never comes back.
 * No agent, published view, card evidence or export reads a draft: a pick
 * sends nothing until the captain presses a button. A call's voice reads and
 * changes the draft of the card in front as the captain's own hand would
 * (`of`, docs/live-voice.md "Answering the card in front").
 */

type Row = { card_id: string; part: string; value_json: string; revision: number };
type Card = {
  resolved_at: number | null;
  lifecycle_id: string | null;
  /** 1 while the resolved card is still up, ended (`CardStore.markEnded`). */
  ended: 0 | 1;
  /** The answers its put-off keeps for its return, as JSON, null when none is. */
  put_off_answers: string | null;
};

type DrawnCard = Pick<Card, "lifecycle_id" | "ended" | "put_off_answers">;

const ANSWER = "answer:";
const WORDS = "words";
const NOTES = "notes";
/** The review button's pick, JSON null once it went back to Auto. */
const REVIEW_MODEL = "review-model";
/** The Allow button's pick, JSON null once it went back to its start. */
const ALLOW = "allow";
/** The approval's picks, JSON null once they went back to the usual settings. */
const BUILD_SETTINGS = "build-settings";
/** The app's own last pick of a question (`prefill`), which no draft carries. */
const APP = "app:";
/** Beside an open card's answer: it was brought over from an ended card, with the option values its question had then. */
const BROUGHT = "brought:";
/** Beside an ended card's answer: this value went to a new card, so it is no longer left here. */
const MOVED = "moved:";
/** On a card not yet on the stage: what it starts with is decided (`CarriedPicks.open`), across a restart too. */
const DECIDED = "carry-decided";

function draftOf(cardId: string, lifecycle: string | null, rows: readonly Row[]): CardDraft {
  const draft: CardDraft = { ...emptyDraft(cardId), ...(lifecycle ? { lifecycle } : {}) };
  for (const row of rows) {
    draft.revision = Math.max(draft.revision, row.revision);
    const value: unknown = JSON.parse(row.value_json);
    if (row.part.startsWith(ANSWER)) draft.answers.push(value as FrameAnswer);
    else if (row.part === WORDS) draft.words = value as string;
    else if (row.part === NOTES) draft.notes = value as CardNote[];
    else if (row.part === REVIEW_MODEL && value !== null)
      draft.reviewModel = value as StoredReviewModelPick;
    else if (row.part === ALLOW && value !== null) draft.allow = value as AllowKind;
    else if (row.part === BUILD_SETTINGS && value !== null)
      draft.buildSettings = value as StoredBuildSettings;
  }
  return draft;
}

/** What the captain entered in these parts and has not sent. */
type Unsent = { picks: FrameAnswer[]; field: boolean };

/** One pick a new card is given from an ended one: the answer, and its question's option values. */
export type BroughtPick = { answer: FrameAnswer; options: readonly string[] };

const holdsPick = (answer: FrameAnswer) =>
  answer.changed || answer.values.length > 0 || answer.written !== undefined;

const noPick = (name: string): FrameAnswer => ({ name, values: [], changed: false });

const sameAnswer = (a: FrameAnswer, b: FrameAnswer) =>
  JSON.stringify([a.values, a.written]) === JSON.stringify([b.values, b.written]);

/**
 * The one rule of what is unsent: the app's own untouched picks are not the
 * captain's, and a pick counts while it differs from the answer they last
 * sent to that question, or, for one never sent, while it holds a pick or
 * changes what the author wrote: the option the card recommends reads as
 * unchanged, though the captain picked it, and a pick taken back holds none.
 * A skipped question sent the card's own Default, never a pick of theirs, and
 * a text they only opened answers no question.
 * One its put-off keeps (`safe`) comes back with the card, and one a new card
 * was given (`MOVED`) is there now, so neither is left here.
 */
function unsentIn(
  rows: readonly Row[],
  { sent, safe }: Record<"sent" | "safe", ReadonlyMap<string, FrameAnswer>>,
): Unsent {
  const values = new Map(rows.map((row) => [row.part, row.value_json]));
  const picks: FrameAnswer[] = [];
  let field = false;
  for (const row of rows) {
    const value: unknown = JSON.parse(row.value_json);
    if (row.part === WORDS) field ||= (value as string).trim().length > 0;
    else if (row.part === NOTES) field ||= (value as CardNote[]).length > 0;
    else if (row.part.startsWith(ANSWER)) {
      const answer = value as FrameAnswer;
      if (!answersQuestion(answer) || answer.skipped) continue;
      if (values.get(APP + answer.name) === row.value_json) continue;
      const kept = safe.get(answer.name);
      if (kept && sameAnswer(answer, kept)) continue;
      const moved = values.get(MOVED + answer.name);
      if (moved && sameAnswer(answer, JSON.parse(moved) as FrameAnswer)) continue;
      const before = sent.get(answer.name);
      if (before && !before.skipped ? !sameAnswer(answer, before) : holdsPick(answer))
        picks.push(answer);
    }
  }
  return { picks, field };
}

/** A draft as it stood when its card ended, for the card's owner to put back (`CardDrafts.stay`). */
export type LeavingDraft = {
  readonly rows: readonly Row[];
  /** Whether it holds anything the captain entered and did not send. */
  readonly unsent: boolean;
};

/** What a card that ends does with its draft (`EndedCards`, `PutOffs`). */
export type EndedDrafts = Pick<CardDrafts, "leaving" | "stay" | "ended" | "stood" | "putOff"> &
  CarriedDrafts;

/** How a new card takes the picks left on an ended one that asked the same (`CarriedPicks`). */
export type CarriedDrafts = Pick<
  CardDrafts,
  "unsentPicks" | "giveBack" | "keepBrought" | "decide" | "wasDecided"
>;

function partsOf(change: Partial<CardDraftChange>): Map<string, string> {
  const parts = new Map<string, string>();
  for (const answer of change.answers ?? [])
    parts.set(ANSWER + answer.name, JSON.stringify(answer));
  if (change.words !== undefined) parts.set(WORDS, JSON.stringify(change.words));
  if (change.notes !== undefined) parts.set(NOTES, JSON.stringify(change.notes));
  if (change.reviewModel !== undefined) parts.set(REVIEW_MODEL, JSON.stringify(change.reviewModel));
  if (change.allow !== undefined) parts.set(ALLOW, JSON.stringify(change.allow));
  if (change.buildSettings !== undefined)
    parts.set(BUILD_SETTINGS, JSON.stringify(change.buildSettings));
  return parts;
}

export class CardDrafts {
  constructor(
    private readonly db: AppDatabase,
    private readonly push: (draft: CardDraft) => void,
  ) {}

  /** Every shown card's draft that holds anything. Only open and ended cards have rows. */
  read(): CardDraft[] {
    const rows = this.db
      .prepare<[], Row & DrawnCard>(
        // i18n-exempt: SQL, never shown
        `SELECT d.card_id, d.part, d.value_json, d.revision, c.lifecycle_id,
           c.ended_json IS NOT NULL AS ended,
           json_extract(c.put_off_json, '$.draft.answers') AS put_off_answers
         FROM card_drafts d JOIN cards c ON c.id = d.card_id ORDER BY d.card_id, d.part`,
      )
      .all();
    const byCard = new Map<string, { card: DrawnCard; rows: Row[] }>();
    for (const row of rows) {
      const held = byCard.get(row.card_id);
      if (held) held.rows.push(row);
      else byCard.set(row.card_id, { card: row, rows: [row] });
    }
    return [...byCard].map(([cardId, held]) => this.drawn(cardId, held.card, held.rows));
  }

  /**
   * One card's draft as every window reads it, empty when it holds nothing:
   * what a call's voice reads and changes on the card in front
   * (docs/live-voice.md, "Answering the card in front").
   */
  of(cardId: string): CardDraft {
    return this.drawn(cardId, this.card(cardId), this.rows(cardId));
  }

  /**
   * The draft of a card about to end, read before the write that resolves it
   * deletes the rows; undefined when it has none.
   */
  leaving(cardId: string): LeavingDraft | undefined {
    const rows = this.rows(cardId);
    if (rows.length === 0) return undefined;
    return this.left(cardId, rows);
  }

  private left(cardId: string, rows: readonly Row[]): LeavingDraft {
    const { picks, field } = unsentIn(rows, this.elsewhere(cardId, this.card(cardId)));
    return { rows, unsent: picks.length > 0 || field };
  }

  /**
   * Puts a draft back on the card it was read from, now ended and still up.
   * The rows go back as they stood, each at its own revision and with the app's own picks beside it: the opening is the same one, so a
   * window that heard them reads nothing new and one that changed a part as
   * the card ended still sends that change after them.
   */
  stay(draft: LeavingDraft): void {
    for (const row of draft.rows) this.put(row.card_id, row.part, row.value_json, row.revision);
  }

  /** The picks an ended card holds that the captain has not sent, for a new card that asks the same. */
  unsentPicks(cardId: string): FrameAnswer[] {
    return unsentIn(this.rows(cardId), this.elsewhere(cardId, this.card(cardId))).picks;
  }

  /** Tells every window what an ended card still holds unsent, once its ending is saved. */
  ended(cardId: string): void {
    if (this.rows(cardId).length > 0) this.push(this.of(cardId));
  }

  /** Whether an open card holds unsent reply words or queued notes in its reply field. */
  hasReplyDraft(cardId: string): boolean {
    for (const row of this.rows(cardId)) {
      if (row.part === WORDS) {
        const value: unknown = JSON.parse(row.value_json);
        if (typeof value === "string" && value.trim().length > 0) return true;
      } else if (row.part === NOTES) {
        const value: unknown = JSON.parse(row.value_json);
        if (Array.isArray(value) && value.length > 0) return true;
      }
    }
    return false;
  }

  /**
   * Takes what a window changed since it last heard the card's draft at
   * `change.since`. A part another window changed after that keeps the
   * newer value; every other part takes the window's, all at one new
   * revision. Refused for a card that is not open or opened anew since the
   * window's change (`change.lifecycle`), and for answers past what a press
   * may send in size or count.
   */
  change(cardId: string, change: CardDraftChange): CardDraftChanged {
    if (!change.notes?.length) return this.write(cardId, change, true);
    const body =
      this.db
        // i18n-exempt: SQL, never shown
        .prepare<[string], { body: string }>("SELECT body FROM cards WHERE id = ?")
        .get(cardId)?.body ?? "";
    const notes = change.notes.map((note) => withoutQuestionWords(body, note));
    return this.write(cardId, { ...change, notes }, true);
  }

  /**
   * A reply took the card's field whole, its words and queued notes, and the
   * field that sent it empties as it goes: the draft's words and notes empty
   * with the reply, in the request that records it. The window's own change
   * emptying them goes only after its pause (`DRAFT_QUIET_MS`), so a restart
   * within that pause would otherwise bring the sent words back into the
   * field, where the card's next choice carries them again. The picks stay,
   * as the card does; on an ended card every window hears that they are sent.
   * Pushed like a window's change, at a new revision, so a
   * change a window made before it heard this passes over the emptied parts.
   */
  replied(cardId: string): void {
    const held = this.rows(cardId);
    const holds = (part: string, empty: unknown) =>
      held.some((row) => row.part === part && row.value_json !== JSON.stringify(empty));
    const words = holds(WORDS, "");
    const notes = holds(NOTES, []);
    const card = this.card(cardId);
    if (!words && !notes) {
      if (card?.ended) this.ended(cardId);
      return;
    }
    const lifecycle = card?.lifecycle_id;
    this.write(
      cardId,
      {
        since: held.reduce((most, row) => Math.max(most, row.revision), 0),
        ...(lifecycle ? { lifecycle } : {}),
        ...(words ? { words: "" } : {}),
        ...(notes ? { notes: [] } : {}),
      },
      true,
    );
  }

  /**
   * What the captain left on an open card as it is put off, read before the
   * write that resolves it deletes the draft: undefined when it holds
   * nothing (docs/card-authoring.md, "Not until").
   */
  kept(cardId: string): KeptCardDraft | undefined {
    const draft = this.of(cardId);
    const words = draft.words.trim().length > 0 ? draft.words : undefined;
    const notes = draft.notes.length > 0 ? draft.notes : undefined;
    const { reviewModel, buildSettings } = draft;
    if (draft.answers.length === 0 && !words && !notes && !reviewModel && !buildSettings)
      return undefined;
    return {
      answers: draft.answers,
      ...(words ? { words } : {}),
      ...(notes ? { notes } : {}),
      ...(reviewModel ? { reviewModel } : {}),
      ...(buildSettings ? { buildSettings } : {}),
    };
  }

  /** What `kept` leaves out of a draft and only an ended card needs: the app's own untouched picks, and its revision. */
  stood(cardId: string): KeptPutOff["stood"] {
    const rows = this.rows(cardId);
    const value = new Map(rows.map((row) => [row.part, row.value_json]));
    return {
      appPicks: [...value.keys()]
        .filter((part) => part.startsWith(APP))
        .map((part) => part.slice(APP.length))
        .filter((name) => value.get(ANSWER + name) === value.get(APP + name)),
      revision: rows.reduce((most, row) => Math.max(most, row.revision), 0),
    };
  }

  /**
   * What a put-off holds, as the draft of the same opening whose card is not
   * up with its own: for `stay`, past the last revision that opening reached.
   */
  putOff(cardId: string, { draft, stood }: KeptPutOff): LeavingDraft | undefined {
    if (!draft) return undefined;
    const revision = (stood?.revision ?? 0) + 1;
    const app = new Set(stood?.appPicks);
    const parts = partsOf(draft);
    for (const answer of draft.answers)
      if (app.has(answer.name)) parts.set(APP + answer.name, JSON.stringify(answer));
    const rows = [...parts].map(([part, value_json]) => ({
      card_id: cardId,
      part,
      value_json,
      revision,
    }));
    return this.left(cardId, rows);
  }

  /**
   * A put-off card came back under a new opening (`PutOffs` raising it):
   * what the captain left on it becomes the new opening's draft, at one new
   * revision. It goes in whatever the opening already holds, a Recommend
   * defaults pick the raise made included, since the captain's picks
   * outrank the app's; the app's own last pick of a question it overwrites
   * goes, so the question reads as the captain's. Refused like a window's
   * change for a card that is no longer open or opened anew since.
   *
   * A new card that asks what an ended card (`brought.from`) asked takes its
   * picks the same way, each marked as brought over until the captain
   * changes it, and the ended card stops counting them as not sent. A new
   * card opened under the ended card's own id took its place, so nothing is
   * left to mark there.
   */
  giveBack(
    cardId: string,
    lifecycle: string | undefined,
    kept: KeptCardDraft,
    brought?: { from: string; picks: readonly BroughtPick[] },
  ): CardDraftChanged {
    const given = this.db.transaction((): CardDraftChanged => {
      const since = this.rows(cardId).reduce((most, row) => Math.max(most, row.revision), 0);
      const changed = this.write(
        cardId,
        {
          since,
          ...(lifecycle ? { lifecycle } : {}),
          answers: kept.answers,
          ...(kept.words !== undefined ? { words: kept.words } : {}),
          ...(kept.notes !== undefined ? { notes: kept.notes } : {}),
          ...(kept.reviewModel ? { reviewModel: kept.reviewModel } : {}),
          ...(kept.buildSettings ? { buildSettings: kept.buildSettings } : {}),
        },
        !brought,
      );
      if (!("draft" in changed)) return changed;
      for (const answer of kept.answers) this.remove(cardId, APP + answer.name);
      if (!brought) return changed;
      const { revision } = changed.draft;
      for (const { answer, options } of brought.picks) {
        this.put(cardId, BROUGHT + answer.name, JSON.stringify(options), revision);
        if (brought.from === cardId) continue;
        // At the revision its answer has: nothing changed there that a window's own change could pass over.
        const left = this.rows(brought.from).find((row) => row.part === ANSWER + answer.name);
        if (left) this.put(brought.from, MOVED + answer.name, left.value_json, left.revision);
      }
      return { draft: this.of(cardId) };
    })();
    if (brought && "draft" in given) {
      this.push(given.draft);
      if (brought.from !== cardId) this.ended(brought.from);
    }
    return given;
  }

  /**
   * A card given picks (`CarriedPicks`) was rewritten before the captain saw
   * it: a pick its question can no longer hold as it was (`holds`) goes back
   * to no pick, as the app's own, so Recommend defaults may still pick there.
   */
  keepBrought(
    cardId: string,
    lifecycle: string | undefined,
    holds: (pick: BroughtPick) => boolean,
  ): void {
    const rows = this.rows(cardId);
    const gone = rows.flatMap((row): FrameAnswer[] => {
      if (!row.part.startsWith(BROUGHT)) return [];
      const name = row.part.slice(BROUGHT.length);
      const held = rows.find((one) => one.part === ANSWER + name);
      const answer = held ? (JSON.parse(held.value_json) as FrameAnswer) : noPick(name);
      return holds({ answer, options: JSON.parse(row.value_json) }) ? [] : [noPick(name)];
    });
    if (gone.length === 0) return;
    this.db.transaction(() => {
      const since = rows.reduce((most, row) => Math.max(most, row.revision), 0);
      const change = { since, ...(lifecycle ? { lifecycle } : {}), answers: gone };
      const changed = this.write(cardId, change, true);
      if (!("draft" in changed)) return;
      for (const none of gone)
        this.put(cardId, APP + none.name, JSON.stringify(none), changed.draft.revision);
    })();
  }

  /** What a card not yet on the stage starts with is decided, whether or not it was given a pick. */
  decide(cardId: string): void {
    this.put(cardId, DECIDED, "true", 0);
  }

  /** Whether `decide` was called for this opening, which its first arrival on the stage uses up. */
  wasDecided(cardId: string): boolean {
    return this.remove(cardId, DECIDED);
  }

  /**
   * The app's own picks in a card as it reaches the stage, is revised or
   * comes back (Recommend defaults, docs/fleet.md "Decision cards"):
   * `answers` is the card's newest recommendation, empty when it has none.
   * A question takes it only while it holds no pick or still holds the
   * app's last pick untouched, and a pick already in place is not written
   * again. A question the app picked that no longer has a recommendation
   * goes back to no pick (an answer with no values). Each pick the app
   * makes is kept beside the draft (`APP`, which no window reads), so a
   * window's change to another answer stays the captain's. Untouched
   * compares values, not who wrote them: a question set back to the app's
   * last pick reads as untouched and takes the next recommendation, which
   * also keeps the app's pick when a window briefly reads a revised card
   * differently and writes the same answer back.
   * Pushed like a window's change; a window that does not hold the card
   * yet reads the draft when its stack gains it.
   */
  prefill(cardId: string, lifecycle: string | undefined, answers: FrameAnswer[]): void {
    this.db.transaction(() => {
      const held = this.rows(cardId);
      const value = new Map(held.map((row) => [row.part, row.value_json]));
      const untouched = (name: string) => {
        const now = value.get(ANSWER + name);
        return now === undefined || now === value.get(APP + name);
      };
      const next = answers.filter(
        (answer) =>
          untouched(answer.name) && value.get(APP + answer.name) !== JSON.stringify(answer),
      );
      const recommended = new Set(answers.map((answer) => answer.name));
      for (const row of held) {
        const name = row.part.slice(APP.length);
        if (!row.part.startsWith(APP) || recommended.has(name) || !untouched(name)) continue;
        if (row.value_json !== JSON.stringify(noPick(name))) next.push(noPick(name));
      }
      if (next.length === 0) return;
      const since = held.reduce((most, row) => Math.max(most, row.revision), 0);
      const changed = this.write(
        cardId,
        { since, ...(lifecycle ? { lifecycle } : {}), answers: next },
        true,
      );
      if (!("draft" in changed)) return;
      const revision = changed.draft.revision;
      for (const answer of next)
        this.put(cardId, APP + answer.name, JSON.stringify(answer), revision);
    })();
  }

  private write(
    cardId: string,
    change: CardDraftChange,
    push: boolean,
  ): CardDraftChanged & { moved?: true } {
    const result = this.db.transaction((): CardDraftChanged & { moved?: true } => {
      const card = this.card(cardId);
      if (!card || (card.resolved_at !== null && !card.ended)) return { refused: "closed" };
      // A card written before openings were kept has none, and takes only a change naming none.
      if ((change.lifecycle ?? null) !== (card.lifecycle_id || null)) return { refused: "closed" };
      const held = this.rows(cardId);
      const byPart = new Map(held.map((row) => [row.part, row]));
      // Past what the window heard too: a put-off saved by an older version gave its ended card's
      // draft back at a lower revision than the window's, and a window drops an older answer.
      const revision = held.reduce((most, row) => Math.max(most, row.revision), change.since) + 1;
      let moved = false;
      const passed: CardDraftPassed = {};
      for (const [part, value] of partsOf(change)) {
        const now = byPart.get(part);
        if (now && now.revision > change.since) {
          if (part === WORDS) passed.words = true;
          else if (part === NOTES) passed.notes = true;
          else if (part === REVIEW_MODEL) passed.reviewModel = true;
          else if (part === ALLOW) passed.allow = true;
          else if (part === BUILD_SETTINGS) passed.buildSettings = true;
          else passed.answers = [...(passed.answers ?? []), part.slice(ANSWER.length)];
          continue;
        }
        if (now?.value_json === value) continue;
        this.put(cardId, part, value, revision);
        if (now && part.startsWith(ANSWER)) this.touched(cardId, now.value_json, value);
        moved = true;
      }
      const draft = this.drawn(cardId, card, moved ? this.rows(cardId) : held);
      if (
        draft.answers.length > CARD_MAX_ANSWERS ||
        cardAnswersBytes(draft.answers) > CARD_ANSWERS_MAX_BYTES
      )
        throw new DraftTooLarge();
      const answer = Object.keys(passed).length > 0 ? { draft, passed } : { draft };
      return moved ? { ...answer, moved: true } : answer;
    });
    let changed: ReturnType<typeof result>;
    try {
      changed = result();
    } catch (error) {
      if (error instanceof DraftTooLarge) return { refused: "too-large" };
      throw error;
    }
    if ("draft" in changed && push) {
      const { moved, ...answer } = changed;
      if (moved) this.push(answer.draft);
      return answer;
    }
    return changed;
  }

  /** A pick brought over that the captain changed is theirs alone from then on, whatever they pick next. */
  private touched(cardId: string, before: string, after: string): void {
    const now = JSON.parse(after) as FrameAnswer;
    // A skip carries the card's own Default, which may be the value the pick had.
    if (!now.skipped && sameAnswer(JSON.parse(before) as FrameAnswer, now)) return;
    this.remove(cardId, BROUGHT + now.name);
  }

  /**
   * A draft as a window reads it: an ended card's says how many picks are
   * not sent, and an open card's which were brought over from an ended one.
   */
  private drawn(cardId: string, card: DrawnCard | undefined, rows: readonly Row[]): CardDraft {
    const draft = draftOf(cardId, card?.lifecycle_id ?? null, rows);
    if (card?.ended) {
      const { picks } = unsentIn(rows, this.elsewhere(cardId, card));
      return { ...draft, unsentPicks: picks.length };
    }
    const broughtOver = rows
      .filter((row) => row.part.startsWith(BROUGHT))
      .map((row) => row.part.slice(BROUGHT.length));
    return broughtOver.length > 0 ? { ...draft, broughtOver } : draft;
  }

  /** The answers of this opening kept elsewhere than on the card: the last sent to each question, and those its put-off holds. */
  private elsewhere(cardId: string, card: DrawnCard | undefined) {
    const kept: FrameAnswer[] = JSON.parse(card?.put_off_answers ?? "[]");
    return {
      sent: this.sent(cardId, card?.lifecycle_id),
      safe: new Map(kept.map((answer) => [answer.name, answer])),
    };
  }

  /** The captain's last sent answer to each question of this opening, from the card's evidence. */
  private sent(cardId: string, lifecycle: string | null | undefined): Map<string, FrameAnswer> {
    const newest = new Map<string, FrameAnswer>();
    if (!lifecycle) return newest;
    for (const answer of sentAnswers(this.db, cardId, lifecycle))
      if (!newest.has(answer.name)) newest.set(answer.name, answer);
    return newest;
  }

  private card(cardId: string): Card | undefined {
    return this.db
      .prepare<[string], Card>(
        // i18n-exempt: SQL, never shown
        `SELECT resolved_at, lifecycle_id, ended_json IS NOT NULL AS ended,
           json_extract(put_off_json, '$.draft.answers') AS put_off_answers
         FROM cards WHERE id = ?`,
      )
      .get(cardId);
  }

  private put(cardId: string, part: string, value: string, revision: number): void {
    this.db
      .prepare<[string, string, string, number]>(
        // i18n-exempt: SQL, never shown
        `INSERT INTO card_drafts (card_id, part, value_json, revision) VALUES (?, ?, ?, ?)
         ON CONFLICT(card_id, part) DO UPDATE SET value_json = excluded.value_json, revision = excluded.revision`,
      )
      .run(cardId, part, value, revision);
  }

  private remove(cardId: string, part: string): boolean {
    const removed = this.db
      .prepare<[string, string]>(
        // i18n-exempt: SQL, never shown
        "DELETE FROM card_drafts WHERE card_id = ? AND part = ?",
      )
      .run(cardId, part);
    return removed.changes > 0;
  }

  private rows(cardId: string): Row[] {
    return this.db
      .prepare<[string], Row>(
        // i18n-exempt: SQL, never shown
        "SELECT card_id, part, value_json, revision FROM card_drafts WHERE card_id = ? ORDER BY part",
      )
      .all(cardId);
  }
}

/** Thrown inside the change's transaction so nothing it wrote stays. */
class DraftTooLarge extends Error {}
