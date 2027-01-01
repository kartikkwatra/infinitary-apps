import * as m from "@shared/i18n/messages.generated";
import { PRESS_WAIT_MS } from "../app/pressLedger";
import { type HeldPress, type PressEnd, type StepEvent, stepPresses } from "../app/pressSteps";
import { linkNow, onLinkBack, sendWatched } from "../app/sentChanges";

export type SettingSaveState<T> = {
  /** The home's saved view with the presses under way drawn over it. */
  value: T | null;
  /** What the home last said, without them: whatever is read again when the view changes waits for this one. */
  saved: T | null;
  /** Why the view did not load, and why each press made in the section itself was not made. */
  error: string | null;
  saving: boolean;
  /** Why a press was not made, by the place it named, and by its row for all of the row's controls; absent while there is none. */
  errors?: Readonly<Record<string, string>> | undefined;
  /** The named places, and their rows, whose press only the home can judge, while it does; absent while there is none. */
  working?: readonly string[] | undefined;
};

/**
 * The view as a press leaves it. A lost press is settled by drawing it over
 * the view read since, where a press that was made changes nothing: so it
 * sets what the press asks for, never flips or counts what it finds.
 */
export type SettingDraw<T> = (view: T) => T;

type SettingPress<T> = HeldPress & {
  /** The control it was made on, so its words stand there. */
  at: string;
  draw?: SettingDraw<T> | undefined;
  /** The link's drops as it was made (`LinkNow`). */
  drops: number;
  settled: (made: boolean) => void;
};

/** The unnamed place, and the row of a control in no row: its words are the section's own `error`. */
const SECTION = "";

/**
 * The place of one control of a row, or of the section itself for the row "".
 * Controls that shared a place would take each other's words away, so each has
 * its own, and the row says all of theirs. A row's id holds no line break.
 */
export const rowAt = (row: string, control: string) => `${row}\n${control}`;

/** The row a place stands in; a place that names no control is its own. */
export const rowOf = (at: string) => at.split("\n", 1)[0] ?? at;

/** All that is said on one line, each once: only the first would hide why a newer press was not made. */
export const allSaid = (...words: readonly (string | null | undefined)[]): string | undefined =>
  [...new Set(words.filter(Boolean))].join(" ") || undefined;

/** A place, and the row that says it too. */
const placesOf = (at: string) => new Set([at, rowOf(at)]);

/** Whether two views read from the home say the same. */
function sameView(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  // A field left undefined is a field left out: the contract's answers drop it on the way.
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) =>
    sameView(left[key], right[key]),
  );
}

/**
 * One ordered writer per saved view, on the press ledger
 * (primitives/predicted-changes.md). A press that says what it changes shows
 * at once; the writes leave one at a time in the order made, and each settles
 * at the home's answer. A refusal re-reads even after a partial write.
 */
export class SettingSave<T> {
  state: SettingSaveState<T> = { value: null, saved: null, error: null, saving: false };
  /** What the home last said, untouched; null until it has said anything, since what it says may be null itself. */
  private home: { view: T } | null = null;
  private presses: readonly SettingPress<T>[] = [];
  private readonly words = new Map<string, string>();
  /** The last press at each place, whose words are the ones that count. */
  private readonly lastAt = new Map<string, number>();
  /** Each press whose write is not over, with whether the window drew it. */
  private readonly queued = new Map<number, { at: string; drawn: boolean }>();
  private tail: Promise<unknown> = Promise.resolve();
  private ids = 0;
  private revision = 0;
  private readings = 0;
  private answers = 0;
  /**
   * The newest press made before an answer went missing here. A lost answer can
   * be heard before the drop that took it, and with the link open again: what
   * waited behind it is not sent, whatever `linkNow` says by then.
   */
  private cutAt = 0;
  /** An answer that said only that it was done left the rest of the view to be read again. */
  private readAgain = false;
  private confirming = false;
  private gone = false;
  private confirmAgain: ReturnType<typeof setTimeout> | undefined;
  private stopWaiting: (() => void) | undefined;
  private stopReading: (() => void) | undefined;

  constructor(
    private readonly read: () => Promise<T>,
    private readonly publish: (state: SettingSaveState<T>) => void,
    private readonly recoveryHint = m.settingsSaveRecoveryHint(),
    /** Says why a press was not made once the section it was made in is gone. */
    private readonly sayElsewhere: (words: string) => void = () => {},
  ) {}

  private tell() {
    const home = this.home;
    const said = new Map<string, string[]>();
    for (const [at, words] of this.words)
      for (const place of placesOf(at)) said.set(place, [...(said.get(place) ?? []), words]);
    const errors = new Map([...said].map(([place, each]) => [place, allSaid(...each) ?? ""]));
    const error = errors.get(SECTION) ?? null;
    errors.delete(SECTION);
    const working = [...this.queued.values()]
      .flatMap(({ at, drawn }) => (drawn ? [] : [...placesOf(at)]))
      .filter((place) => place !== SECTION);
    this.state = {
      value: home && this.presses.reduce((view, { draw }) => (draw ? draw(view) : view), home.view),
      saved: home && home.view,
      error,
      saving: this.queued.size > 0,
      ...(errors.size > 0 ? { errors: Object.fromEntries(errors) } : {}),
      ...(working.length > 0 ? { working } : {}),
    };
    this.publish(this.state);
  }

  /** Moves the ledger; `reading` is the count of the reading `home` came from, when it was read. */
  private step(event: StepEvent<SettingPress<T>>, reading?: number) {
    const home = this.home;
    const readSince = (press: SettingPress<T>) =>
      reading !== undefined && press.lostAt !== undefined && reading > press.lostAt;
    const { presses, ended } = stepPresses(this.presses, event, {
      targetOf: () => SECTION,
      evidenceOf: (press) =>
        press.state === "accepted" ||
        (readSince(press) &&
          home !== null &&
          (!press.draw || sameView(press.draw(home.view), home.view)))
          ? "holds"
          : "lacks",
      deniedSince: readSince,
    });
    this.presses = presses;
    for (const { press, end } of ended) this.finish(press, end);
  }

  private finish(press: SettingPress<T>, end: PressEnd) {
    const last = this.lastAt.get(press.at) === press.id;
    if (end === "unconfirmed" && last) {
      this.words.set(press.at, m.phoneJoinUnconfirmed());
      this.sayIfGone(press.at);
    }
    if (end === "held" && last) this.words.delete(press.at);
    // A refused one is over once the view has been read again (`turn`).
    if (end !== "refused") press.settled(end === "held");
  }

  private hear(value: T) {
    if (this.home === null) this.words.delete(SECTION);
    this.home = { view: value };
  }

  private busy(): boolean {
    return this.queued.size > 0 || this.presses.length > 0;
  }

  /** Polling must not replace a save or its recovery with an older read. */
  refresh = async (throwOnFailure = false) => {
    if (this.busy()) return;
    const revision = ++this.revision;
    try {
      const value = await this.read();
      if (revision !== this.revision) return;
      this.readAgain = false;
      this.hear(value);
      this.tell();
    } catch (caught) {
      if (throwOnFailure) throw caught;
      if (revision === this.revision && this.home === null) {
        this.words.set(SECTION, m.settingsSaveLoadFailed());
        this.tell();
      }
    }
  };

  /**
   * A value the core pushed is the saved value too. Like a poll, it never
   * replaces a save or its recovery, and an older read never replaces it.
   */
  apply = (value: T) => {
    if (this.busy()) return;
    ++this.revision;
    this.hear(value);
    this.tell();
  };

  /**
   * Sends a write whose answer carries the saved view, drawn at once by
   * `draw`; without one it is a change only the home can judge, and `working`
   * names its place until the answer. Resolves false when it was not made:
   * dependent writes (such as selecting a saved key) stop. `after` is an
   * earlier press this one means nothing without: it is drawn with it, and
   * never sent when that one was not made.
   */
  save = (
    write: () => Promise<T>,
    draw?: SettingDraw<T>,
    at = SECTION,
    after?: Promise<boolean>,
  ): Promise<boolean> => this.press(async () => ({ view: await write() }), draw, at, after);

  /** As `save`, for a write whose answer says only that it was done: the press stands for the view until it is read again. */
  send = (write: () => Promise<unknown>, draw?: SettingDraw<T>, at = SECTION): Promise<boolean> =>
    this.press(
      async () => {
        await write();
        return null;
      },
      draw,
      at,
    );

  /**
   * A press for a form that stays open until it is saved: rejects with why it
   * was not made, which the form says itself, so `at` names a place nothing else draws.
   */
  orSay = async (made: Promise<boolean>, at: string): Promise<void> => {
    if (!(await made)) throw new Error(this.words.get(at) ?? m.settingsSaveFailed());
  };

  private press(
    write: () => Promise<{ view: T } | null>,
    draw: SettingDraw<T> | undefined,
    at: string,
    after?: Promise<boolean>,
  ): Promise<boolean> {
    const { off, drops } = linkNow();
    if (off !== null) {
      this.refuseUnsent(at, off);
      this.tell();
      return Promise.resolve(false);
    }
    ++this.revision;
    const id = ++this.ids;
    this.words.delete(at);
    this.lastAt.set(at, id);
    this.queued.set(id, { at, drawn: draw !== undefined });
    const made = new Promise<boolean>((settled) => {
      this.step({ kind: "pressed", presses: [{ id, state: "sent", at, draw, drops, settled }] });
    });
    this.tell();
    this.tail = this.tail.then(() => this.turn(id, write, after));
    return made;
  }

  private refuseUnsent(at: string, words: string) {
    this.words.set(at, words);
    const stop = onLinkBack(() => {
      stop();
      if (this.words.get(at) !== words) return;
      this.words.delete(at);
      this.tell();
    });
  }

  private async turn(
    id: number,
    write: () => Promise<{ view: T } | null>,
    after?: Promise<boolean>,
  ): Promise<void> {
    const press = this.presses.find((one) => one.id === id);
    if (!press) return;
    if (after && !(await after)) {
      // The one it follows has already said why, at its own place.
      this.settle(id, "refused");
      this.over(press);
      return;
    }
    if (linkNow().drops !== press.drops || id <= this.cutAt) {
      // It waited through a drop behind another write: sent now, it would land long after its press.
      this.settle(id, "refused");
      this.words.set(press.at, m.settingsSaveNotSent());
      this.over(press);
      return;
    }
    const asked = ++this.readings;
    const { answered, request } = sendWatched(write);
    try {
      const answer = await answered;
      ++this.answers;
      this.readAgain = answer === null;
      if (answer) this.hear(answer.view);
      else if (this.home !== null && press.draw) this.home = { view: press.draw(this.home.view) };
      this.queued.delete(id);
      this.settle(id, "accepted", answer ? asked : undefined);
      this.tell();
      if (this.readAgain && !this.busy()) void this.refresh();
    } catch (caught) {
      // Made and then failed: what it read next is what went missing.
      if (request.outcome === "lost" || request.outcome === "accepted") this.cutAt = this.ids;
      if (press.draw && request.outcome === "lost") {
        this.queued.delete(id);
        this.settle(id, "lost");
        this.tell();
        void this.confirm();
        return;
      }
      const message = caught instanceof Error ? caught.message : m.settingsSaveFailed();
      this.settle(id, "refused");
      this.words.set(press.at, message);
      this.tell();
      const reading = ++this.readings;
      try {
        this.hear(await this.read());
        ++this.answers;
        this.words.set(press.at, message);
        this.step({ kind: "heard" }, reading);
      } catch {
        this.cutAt = this.ids;
        // Do not pretend a failed recovery confirmed the old value.
        this.words.set(press.at, m.settingsSaveReloadFailed({ message, hint: this.recoveryHint }));
        this.readOnceBack();
      }
      this.over(press);
    }
  }

  private settle(id: number, outcome: "accepted" | "refused" | "lost", reading?: number) {
    this.step({ kind: "settled", id, outcome, readings: this.readings }, reading);
  }

  /** A press that was not made has said why, and the view it goes back to is as the home has it. */
  private over(press: SettingPress<T>) {
    this.queued.delete(press.id);
    this.tell();
    this.sayIfGone(press.at);
    press.settled(false);
    if (this.readAgain && !this.busy()) void this.refresh();
  }

  /** What was made before the link went is still to be read. */
  private readOnceBack() {
    this.stopReading?.();
    this.stopReading = onLinkBack(() => {
      this.stopReading?.();
      this.stopReading = undefined;
      this.readAgain = true;
      if (!this.busy()) void this.refresh();
    });
  }

  private sayIfGone(at: string) {
    const words = this.words.get(at);
    if (this.gone && words !== undefined) this.sayElsewhere(words);
  }

  /** The section is gone and the home cannot be read, so a lost press is left as not confirmed. */
  private giveUp() {
    const lost = this.presses.filter(({ state }) => state === "lost");
    this.presses = this.presses.filter(({ state }) => state !== "lost");
    for (const press of lost) this.finish(press, "unconfirmed");
  }

  /**
   * Reads the view for a press whose answer was lost, which stays drawn until
   * a reading asked for since says whether it was made. It never holds a later
   * write back: out of reach, that one is refused where it is made.
   */
  private async confirm(): Promise<void> {
    if (this.confirming) return;
    this.confirming = true;
    this.stopAsking();
    const lost = () => this.presses.some(({ state }) => state === "lost");
    try {
      while (lost()) {
        const reading = ++this.readings;
        const answers = this.answers;
        const value = await this.read();
        // A write answered meanwhile may be newer than this reading, which then says nothing.
        if (answers !== this.answers) continue;
        this.hear(value);
        this.step({ kind: "heard" }, reading);
        this.tell();
      }
      if (this.readAgain && !this.busy()) void this.refresh();
    } catch {
      if (this.gone) {
        this.giveUp();
        return;
      }
      this.stopWaiting = onLinkBack(() => void this.confirm());
      this.confirmAgain = setTimeout(() => void this.confirm(), PRESS_WAIT_MS);
    } finally {
      this.confirming = false;
    }
  }

  private stopAsking() {
    clearTimeout(this.confirmAgain);
    this.stopWaiting?.();
    this.stopWaiting = undefined;
  }

  /**
   * Follows the section that shows it: once that is gone, why a press was not
   * made is said elsewhere, and nothing asks about a lost one again.
   */
  follow = (): (() => void) => {
    this.gone = false;
    return () => {
      this.gone = true;
      this.stopAsking();
      this.stopReading?.();
      // A reading under way still speaks for them.
      if (!this.confirming) this.giveUp();
    };
  };
}
