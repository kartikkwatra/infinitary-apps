import {
  broughtOverCleared,
  type CardDraft,
  type CardDraftChange,
  type CardDraftChanged,
} from "@shared/cardDrafts";
import type { Card } from "@shared/cards";
import { PUT_OFF_BY_REPLY_ACTION_ID } from "@shared/endedCard";
import type { FrameAnswer } from "@shared/plugins/bridge";
import { describe, expect, it } from "vitest";
import { CardDrafts } from "../src/core/orchestrator/cardDrafts";
import { EndedCards } from "../src/core/orchestrator/endedCards";
import { CardStore } from "../src/core/storage/cardStore";
import { openInMemoryDatabase } from "../src/core/storage/db";
import {
  DRAFT_QUIET_MS,
  type DraftBase,
  type DraftLocal,
  type DraftParts,
  DraftSync,
} from "../src/renderer/src/app/draftSync";

// Intent (INF-5446): the captain's ask, "it would be cool if the answers you
// selected on cards showed up on other devices too (like if you don't finish
// the card completely)", and their added words, "make sure the words are not
// literally resending on every keystroke". Two windows run against the
// first mate's real draft store; only the clock and the link are stand-ins.

const card: Card = {
  id: "card-1",
  taskId: "task-1",
  author: "crewmate",
  priority: 30,
  title: "Choose how the export runs",
  meta: "crewmate 1",
  body: "<fieldset><legend>Format</legend></fieldset>",
  actions: [{ id: "go", label: "Approve and build", variant: "primary" }],
  status: "ready",
  createdAt: 1000,
  lifecycleId: "opening-1",
};

const pick = (name: string, value: string): FrameAnswer => ({
  name,
  values: [value],
  labels: [value],
  changed: true,
});

/** One clock both windows share; `advance` runs each timer that comes due. */
function clock() {
  let now = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 1;
  return {
    later: (run: () => void, ms: number) => {
      const id = next++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    cancel: (id: unknown) => void timers.delete(id as number),
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at);
        const first = due[0];
        if (!first) break;
        timers.delete(first[0]);
        now = first[1].at;
        first[1].run();
        await settle();
      }
      now = until;
      await settle();
    },
  };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function home() {
  const db = openInMemoryDatabase();
  new CardStore(db).upsert(card);
  const windows: Window[] = [];
  const drafts = new CardDrafts(db, (draft) => {
    // A live frame reaches only the windows in reach.
    for (const w of windows) {
      if (!w.reachable) continue;
      if (w.liveAfterAnswer) setTimeout(() => w.sync.heardLive(draft), 0);
      else w.sync.heardLive(draft);
    }
  });
  return { db, drafts, windows };
}

type Home = ReturnType<typeof home>;
type Clock = ReturnType<typeof clock>;

class Window {
  local: DraftLocal = { answers: null, words: null, notes: null, allow: null };
  reachable = true;
  /** Live frames reach this window after the answer to its own request, as two routes over the link may. */
  liveAfterAnswer = false;
  requests: CardDraftChange[] = [];
  /** The captain is typing here: another window's changes wait, the newest last, as the window holds them. */
  typing = false;
  readonly waiting: DraftParts[] = [];
  /** Every change this window handed its body. */
  readonly applied: DraftParts[] = [];
  /** Answers held back until `release`, to show one request in flight. */
  hold = false;
  private held: { arrives: () => void; lost: () => void }[] = [];
  readonly bases = new Map<string, DraftBase>();
  /** The card's opening as this window's stack holds it. */
  lifecycle: string | null | undefined = card.lifecycleId;
  /** Whether this window's stack shows the card as ended. */
  ended = false;
  unsentPicks: number | undefined;
  /** The questions whose pick this window says was brought over from an ended card. */
  broughtOver: readonly string[] = [];
  readonly sync: DraftSync;

  constructor(
    private readonly at: Home,
    time: Clock,
  ) {
    this.sync = new DraftSync({
      local: () => this.local,
      lifecycle: () => this.lifecycle,
      ended: () => this.ended,
      unsentPicks: (_cardId, picks) => {
        this.unsentPicks = picks;
      },
      broughtOver: (_cardId, names) => {
        this.broughtOver = names;
      },
      apply: (_cardId, parts: DraftParts) => {
        this.applied.push(parts);
        if (this.typing) {
          this.waiting.push(parts);
          return;
        }
        const answers = new Map((this.local.answers ?? []).map((a) => [a.name, a]));
        for (const answer of parts.answers ?? []) answers.set(answer.name, answer);
        this.local = {
          answers: [...answers.values()],
          words: parts.words ?? this.local.words,
          notes: parts.notes ?? this.local.notes,
          allow: parts.allow === undefined ? this.local.allow : parts.allow,
        };
      },
      send: (cardId, change) => {
        this.requests.push(change);
        if (!this.reachable) return Promise.reject(new Error("out of reach"));
        return new Promise<CardDraftChanged>((resolve, reject) => {
          const arrives = () => resolve(at.drafts.change(cardId, change));
          if (this.hold) this.held.push({ arrives, lost: () => reject(new Error("link lost")) });
          else arrives();
        });
      },
      canSend: () => this.reachable,
      loadBase: (cardId) => this.bases.get(cardId) ?? null,
      saveBase: (cardId, base) => {
        if (base === null) this.bases.delete(cardId);
        else this.bases.set(cardId, base);
      },
      later: time.later,
      cancel: time.cancel,
    });
    at.windows.push(this);
  }

  welcome() {
    this.sync.welcome(this.at.drafts.read(), [card.id]);
  }

  /** The captain changes something in this window. */
  edit(next: Partial<DraftLocal>) {
    const before = this.local;
    this.local = { ...before, ...next };
    this.sync.changed(card.id, before, this.local);
  }

  release() {
    this.hold = false;
    for (const request of this.held.splice(0)) request.arrives();
  }

  /** The link drops while a request held back is on its way, so it never arrives. */
  lose() {
    this.hold = false;
    for (const request of this.held.splice(0)) request.lost();
  }

  answer(name: string): string[] | undefined {
    return this.local.answers?.find((a) => a.name === name)?.values;
  }
}

function twoWindows() {
  const at = home();
  const time = clock();
  const desk = new Window(at, time);
  const laptop = new Window(at, time);
  desk.welcome();
  laptop.welcome();
  return { at, time, desk, laptop };
}

/** Its author ends the card while it is in front of the captain, through the first mate's real ending. */
function withdraw(at: Home, putOff = false) {
  const store = new CardStore(at.db);
  const ended = new EndedCards(
    store,
    { snapshot: () => [{ ...card, seen: true }], scheduleBroadcast: () => {} },
    undefined,
    { tasks: { together: (write) => write() }, endedDrafts: at.drafts },
  );
  const left = ended.leaving(card.id);
  const draft = at.drafts.kept(card.id);
  const kept = at.db.transaction(() => {
    store.resolve(card.id, "withdrawn");
    if (putOff)
      store.keepPutOff(card.id, {
        action: PUT_OFF_BY_REPLY_ACTION_ID,
        until: { kind: "word" },
        at: 2000,
        ...(draft ? { draft } : {}),
      });
    return ended.end(
      left,
      putOff
        ? { by: "crewmate", putOff: { line: "Put off by your reply." } }
        : { by: "crewmate", reason: "Asked again elsewhere." },
      2000,
    );
  })();
  ended.hold(card.id, kept);
  for (const w of at.windows) w.ended = true;
  return ended;
}

const stored = (at: Home): CardDraft | undefined => at.drafts.read()[0];

describe("DraftSync", () => {
  it("sends words typed key by key as one request once the captain pauses", async () => {
    const { at, time, desk, laptop } = twoWindows();
    const words = "Keep the header row";
    for (let i = 1; i <= words.length; i++) {
      desk.edit({ words: words.slice(0, i) });
      await time.advance(80);
    }
    expect(desk.requests).toEqual([]);
    await time.advance(DRAFT_QUIET_MS);
    expect(desk.requests).toHaveLength(1);
    expect(stored(at)?.words).toBe(words);
    expect(laptop.local.words).toBe(words);
    expect(laptop.requests).toEqual([]);
  });

  it("shows a pick in the other window and merges two windows' picks by question", async () => {
    const { at, time, desk, laptop } = twoWindows();
    desk.edit({ answers: [pick("format", "csv")] });
    laptop.edit({ answers: [pick("when", "nightly")] });
    await time.advance(DRAFT_QUIET_MS);
    expect(desk.answer("when")).toEqual(["nightly"]);
    expect(laptop.answer("format")).toEqual(["csv"]);
    expect(
      stored(at)
        ?.answers.map((a) => a.name)
        .sort(),
    ).toEqual(["format", "when"]);
  });

  it("keeps one request in flight and sends the newest change after it", async () => {
    const { at, time, desk } = twoWindows();
    desk.hold = true;
    desk.edit({ answers: [pick("format", "csv")] });
    await time.advance(DRAFT_QUIET_MS);
    desk.edit({ answers: [pick("format", "json")] });
    await time.advance(DRAFT_QUIET_MS);
    expect(desk.requests).toHaveLength(1);
    desk.release();
    await settle();
    await settle();
    expect(desk.requests).toHaveLength(2);
    expect(stored(at)?.answers[0]?.values).toEqual(["json"]);
    expect(desk.answer("format")).toEqual(["json"]);
  });

  it("never overwrites a pick changed here and not yet sent", async () => {
    const { at, time, desk, laptop } = twoWindows();
    desk.edit({ answers: [pick("format", "csv")] });
    await time.advance(DRAFT_QUIET_MS - 100);
    laptop.edit({ answers: [pick("format", "json")] });
    // The desk's pick goes and reaches the laptop, whose own pick is still waiting.
    await time.advance(100);
    expect(stored(at)?.answers[0]?.values).toEqual(["csv"]);
    expect(laptop.answer("format")).toEqual(["json"]);
    // The laptop's pick is the later change, so it goes and every window shows it.
    await time.advance(DRAFT_QUIET_MS);
    expect(stored(at)?.answers[0]?.values).toEqual(["json"]);
    expect(desk.answer("format")).toEqual(["json"]);
  });

  it("sends a pick made out of reach on return, unless another window changed that question", async () => {
    const { at, time, desk, laptop } = twoWindows();
    laptop.reachable = false;
    laptop.edit({ answers: [pick("format", "csv"), pick("when", "weekly")] });
    await time.advance(DRAFT_QUIET_MS);
    expect(laptop.requests).toEqual([]);
    desk.edit({ answers: [pick("format", "json")] });
    await time.advance(DRAFT_QUIET_MS);
    laptop.reachable = true;
    laptop.welcome();
    await settle();
    const draft = stored(at);
    expect(draft?.answers.find((a) => a.name === "format")?.values).toEqual(["json"]);
    expect(draft?.answers.find((a) => a.name === "when")?.values).toEqual(["weekly"]);
    expect(laptop.answer("format")).toEqual(["json"]);
    expect(desk.answer("when")).toEqual(["weekly"]);
  });

  it("sends a restarted window's kept picks with the revision it last took", async () => {
    const { at, time, desk, laptop } = twoWindows();
    desk.edit({ answers: [pick("format", "csv")] });
    await time.advance(DRAFT_QUIET_MS);
    // The laptop restarts holding its saved picks and the revision it took, then
    // changes a question while it is closed.
    const restarted = new Window(at, time);
    const kept = laptop.bases.get(card.id);
    if (kept) restarted.bases.set(card.id, kept);
    restarted.local = {
      answers: [pick("format", "csv"), pick("when", "monthly")],
      words: null,
      notes: null,
      allow: null,
    };
    restarted.welcome();
    await settle();
    expect(restarted.requests).toHaveLength(1);
    expect(restarted.requests[0]?.answers?.map((a) => a.name)).toEqual(["when"]);
    expect(desk.answer("when")).toEqual(["monthly"]);
  });

  it("lets go of a card's draft when the card closes", async () => {
    const { at, time, desk } = twoWindows();
    desk.edit({ words: "half a thought" });
    await time.advance(DRAFT_QUIET_MS);
    expect(desk.bases.has(card.id)).toBe(true);
    new CardStore(at.db).resolve(card.id, "go");
    desk.edit({ words: "half a thought, and more" });
    await time.advance(DRAFT_QUIET_MS);
    expect(at.drafts.read()).toEqual([]);
    expect(desk.bases.has(card.id)).toBe(false);
  });
  // Intent (INF-19801's approved plan, "The window"): words being typed as the
  // card ends are saved to the ended card's draft, and no window blanks them.
  it("saves words typed as the card ends to its draft, and shows both windows the picks not sent", async () => {
    const { at, time, desk, laptop } = twoWindows();
    desk.edit({ answers: [pick("format", "csv")] });
    await time.advance(DRAFT_QUIET_MS);
    desk.edit({ words: "Keep the header row" });
    withdraw(at);
    desk.welcome();
    await time.advance(DRAFT_QUIET_MS);
    expect(desk.local.words).toBe("Keep the header row");
    expect(stored(at)).toMatchObject({ words: "Keep the header row", unsentPicks: 1 });
    expect(laptop.local.words).toBe("Keep the header row");
    expect([desk.unsentPicks, laptop.unsentPicks]).toEqual([1, 1]);
  });

  // Intent (same plan): what is entered on an ended card stays until it is sent, whatever its put-off holds.
  it("keeps what is entered on a card their reply put off, beside what it held, and counts the newer pick", async () => {
    const { at, time, desk, laptop } = twoWindows();
    desk.edit({ words: "Ask me tomorrow" });
    await time.advance(DRAFT_QUIET_MS);
    desk.edit({ answers: [pick("format", "csv")], words: "Keep the header row" });
    await time.advance(DRAFT_QUIET_MS);
    withdraw(at, true);
    desk.edit({ answers: [pick("format", "json")] });
    await time.advance(DRAFT_QUIET_MS);
    for (const window of [desk, laptop]) {
      expect(window.answer("format")).toEqual(["json"]);
      expect(window.local.words).toBe("Keep the header row");
      expect(window.unsentPicks).toBe(1);
    }
    desk.edit({ words: "Keep the header row, please" });
    await time.advance(DRAFT_QUIET_MS);
    expect(desk.local.words).toBe("Keep the header row, please");
    expect(stored(at)).toMatchObject({
      answers: [{ values: ["json"] }],
      words: "Keep the header row, please",
    });
  });

  // Intent (same plan): a home without the change leaves the window's own picks as today.
  it("keeps this window's own picks and words when the first mate's computer keeps no ended card's draft", async () => {
    const { at, time, desk } = twoWindows();
    desk.edit({ answers: [pick("format", "csv")], words: "Keep the header row" });
    await time.advance(DRAFT_QUIET_MS);
    // An older home resolves the card and drops its draft, and still shows it ended.
    new CardStore(at.db).resolve(card.id, "withdrawn");
    desk.ended = true;
    expect(at.drafts.read()).toEqual([]);
    desk.applied.splice(0);
    desk.welcome();
    desk.edit({ words: "Keep the header row, please" });
    await time.advance(DRAFT_QUIET_MS);
    desk.welcome();
    await time.advance(DRAFT_QUIET_MS);
    expect(desk.applied).toEqual([]);
    expect(desk.answer("format")).toEqual(["csv"]);
    expect(desk.local.words).toBe("Keep the header row, please");
    expect(desk.unsentPicks).toBeUndefined();
  });

  // Intent (INF-19801's approved plan, part carry-picks, and the captain's answer to it: "Filled with your earlier
  // picks, marked as brought over"): every window shows the mark, and Clear in one empties the question in all.
  it("shows picks brought over from an ended card as such in both windows until one clears them", async () => {
    const { at, time, desk, laptop } = twoWindows();
    const csv = pick("format", "csv");
    desk.edit({ answers: [pick("when", "nightly")] });
    await time.advance(DRAFT_QUIET_MS);
    at.drafts.giveBack(
      card.id,
      card.lifecycleId,
      { answers: [csv] },
      { from: "card-0", picks: [{ answer: csv, options: ["csv", "json"] }] },
    );
    for (const window of [desk, laptop]) {
      expect(window.answer("format")).toEqual(["csv"]);
      expect(window.broughtOver).toEqual(["format"]);
    }
    laptop.edit({ answers: [pick("when", "nightly"), ...broughtOverCleared(["format"])] });
    await time.advance(DRAFT_QUIET_MS);
    for (const window of [desk, laptop]) {
      expect(window.answer("format")).toEqual([]);
      expect(window.answer("when")).toEqual(["nightly"]);
      expect(window.broughtOver).toEqual([]);
    }
  });

  it("sends a change undone while the change before it is on its way", async () => {
    const { at, time, desk, laptop } = twoWindows();
    desk.hold = true;
    desk.edit({ words: "Keep the header row" });
    await time.advance(DRAFT_QUIET_MS);
    // The captain clears the field while those words are still on their way.
    desk.edit({ words: "" });
    desk.release();
    await time.advance(DRAFT_QUIET_MS);
    expect(desk.requests.map((change) => change.words)).toEqual(["Keep the header row", ""]);
    expect(stored(at)?.words).toBe("");
    expect(laptop.local.words).toBe("");
  });

  // A browser journey (tests/browser/card-cursor-chart.test.tsx) lost its second pick this way:
  // the first pick's answer arrived between the body's second pick and its reading.
  it("never hands the body back its own pick the draft kept, which would undo a newer pick", async () => {
    const { at, time, desk } = twoWindows();
    desk.liveAfterAnswer = true;
    desk.hold = true;
    desk.edit({ answers: [pick("format", "csv")] });
    await time.advance(DRAFT_QUIET_MS);
    // The body picks json now; its reading reaches the window only after the request comes back.
    desk.release();
    await settle();
    await settle();
    expect(desk.applied).toEqual([]);
    desk.edit({ answers: [pick("format", "json")] });
    await time.advance(DRAFT_QUIET_MS);
    expect(stored(at)?.answers[0]?.values).toEqual(["json"]);
  });

  it("waits for the pause after a request comes back or a welcome, never sending the next keys at once", async () => {
    const { at, time, desk } = twoWindows();
    desk.hold = true;
    desk.edit({ words: "Keep" });
    await time.advance(DRAFT_QUIET_MS);
    // A key goes in just before the answer comes back, then another just after.
    desk.edit({ words: "Keep t" });
    await time.advance(100);
    desk.release();
    await settle();
    desk.edit({ words: "Keep th" });
    // The link comes back mid-pause: its welcome sends nothing before the pause ends.
    await time.advance(100);
    desk.welcome();
    await settle();
    await time.advance(DRAFT_QUIET_MS - 101);
    expect(desk.requests).toHaveLength(1);
    await time.advance(1);
    expect(desk.requests.map((change) => change.words)).toEqual(["Keep", "Keep th"]);
    expect(stored(at)?.words).toBe("Keep th");
  });

  it("keeps the revision a change made out of reach goes against, through an answer and a restart", async () => {
    const { at, time, desk, laptop } = twoWindows();
    // The laptop's first change is on its way when it goes out of reach.
    laptop.hold = true;
    laptop.edit({ answers: [pick("format", "csv")] });
    await time.advance(DRAFT_QUIET_MS);
    laptop.reachable = false;
    laptop.edit({ answers: [pick("format", "csv"), pick("when", "weekly")] });
    // The desk picks a schedule meanwhile, which the laptop does not hear.
    desk.edit({ answers: [pick("when", "nightly")] });
    await time.advance(DRAFT_QUIET_MS);
    // The answer to the laptop's first change still comes back; then it restarts.
    laptop.release();
    await settle();
    expect(laptop.bases.get(card.id)?.parts["answer:when"]).toBe(0);
    const restarted = new Window(at, time);
    const kept = laptop.bases.get(card.id);
    if (kept) restarted.bases.set(card.id, kept);
    restarted.local = laptop.local;
    restarted.welcome();
    await settle();
    // The desk's pick, which the laptop never saw, stays, and the laptop shows it.
    expect(stored(at)?.answers.find((a) => a.name === "when")?.values).toEqual(["nightly"]);
    expect(restarted.answer("when")).toEqual(["nightly"]);
  });

  it("shows another window's change that came while the first reading was on its way", async () => {
    const { at, time, desk } = twoWindows();
    const opening = new Window(at, time);
    const reading = at.drafts.read();
    desk.edit({ answers: [pick("format", "csv")] });
    await time.advance(DRAFT_QUIET_MS);
    opening.sync.welcome(reading, [card.id]);
    expect(opening.answer("format")).toEqual(["csv"]);
  });

  it("drops what an earlier opening of the card sent once the card opened anew", async () => {
    const { at, time, desk } = twoWindows();
    desk.hold = true;
    desk.edit({ words: "From the earlier offer" });
    await time.advance(DRAFT_QUIET_MS);
    // The card closes and opens again under its id while those words are on their way.
    const cards = new CardStore(at.db);
    cards.resolve(card.id, "go");
    cards.reopen(card.id);
    cards.upsert({ ...card, lifecycleId: "opening-2" });
    desk.sync.forget(card.id);
    desk.lifecycle = "opening-2";
    desk.release();
    await settle();
    expect(at.drafts.read()).toEqual([]);
    expect(desk.bases.has(card.id)).toBe(false);
  });
  it("keeps nothing of a change that comes back after the card left the window", async () => {
    const { at, time, desk } = twoWindows();
    desk.hold = true;
    desk.edit({ words: "Half a thought" });
    await time.advance(DRAFT_QUIET_MS);
    // The card leaves this window's stack, which then hears nothing more of it.
    desk.sync.forget(card.id);
    at.windows.splice(at.windows.indexOf(desk), 1);
    desk.release();
    await settle();
    expect(desk.bases.has(card.id)).toBe(false);
  });

  it("keeps another window's newer pick over a pick made out of reach on the same question", async () => {
    const { at, time, desk, laptop } = twoWindows();
    // The laptop's pick is on its way when the desk picks the same question.
    laptop.hold = true;
    laptop.edit({ answers: [pick("format", "csv")] });
    await time.advance(DRAFT_QUIET_MS);
    laptop.reachable = false;
    desk.edit({ answers: [pick("format", "json")] });
    await time.advance(DRAFT_QUIET_MS);
    // Out of reach, the laptop changes the same question again, having heard none of it.
    laptop.edit({ answers: [pick("format", "xml")] });
    // The answer to its first pick comes back: the desk's newer pick was kept over it.
    laptop.release();
    await settle();
    expect(stored(at)?.answers[0]?.values).toEqual(["json"]);
    laptop.reachable = true;
    laptop.welcome();
    await time.advance(DRAFT_QUIET_MS);
    expect(stored(at)?.answers[0]?.values).toEqual(["json"]);
    expect(laptop.answer("format")).toEqual(["json"]);
  });

  it("keeps another window's same pick, made first, over a later pick made out of reach", async () => {
    const { at, time, desk, laptop } = twoWindows();
    // The laptop's pick is on its way when the desk makes the same pick on its own.
    laptop.hold = true;
    laptop.edit({ answers: [pick("format", "csv")] });
    await time.advance(DRAFT_QUIET_MS);
    laptop.reachable = false;
    desk.edit({ answers: [pick("format", "csv")] });
    await time.advance(DRAFT_QUIET_MS);
    laptop.edit({ answers: [pick("format", "xml")] });
    // The answer to its first pick holds the same value, but the desk's change took it.
    laptop.release();
    await settle();
    laptop.reachable = true;
    laptop.welcome();
    await time.advance(DRAFT_QUIET_MS);
    expect(stored(at)?.answers[0]?.values).toEqual(["csv"]);
    expect(laptop.answer("format")).toEqual(["csv"]);
  });

  it("hands over another window's change back to what this window shows, so an older one never waits", async () => {
    const { time, desk, laptop } = twoWindows();
    desk.edit({ words: "Keep the header row" });
    await time.advance(DRAFT_QUIET_MS);
    // The desk's captain types on, so another window's changes wait there.
    desk.typing = true;
    laptop.edit({ words: "Drop the header row" });
    await time.advance(DRAFT_QUIET_MS);
    laptop.edit({ words: "Keep the header row" });
    await time.advance(DRAFT_QUIET_MS);
    // The newest change waiting is the words the desk already shows, not the older ones.
    expect(desk.waiting.at(-1)?.words).toBe("Keep the header row");
  });

  it("sends a first pick on an empty draft after a restart that came before the pause", async () => {
    const { at, time, desk } = twoWindows();
    desk.edit({ answers: [pick("format", "csv")] });
    // The window closes before the pause ends, so nothing went.
    at.windows.splice(at.windows.indexOf(desk), 1);
    const restarted = new Window(at, time);
    const kept = desk.bases.get(card.id);
    if (kept) restarted.bases.set(card.id, kept);
    restarted.local = desk.local;
    restarted.welcome();
    await settle();
    expect(restarted.requests.map((change) => change.answers?.[0]?.values)).toEqual([["csv"]]);
    expect(stored(at)?.answers[0]?.values).toEqual(["csv"]);
  });

  // INF-21585: a page "never sends its opening staged value over newer answers
  // from another window or phone", after a restart too, where its page opens
  // before this window has read the draft.
  it("sends a restarted window's own unsent setting while its page shows it, and never one its page set", async () => {
    const cases = [
      { left: "unsent here", shows: "45", home: ["45"] },
      { left: "unsent here", shows: "16", home: undefined },
      { left: "sent by the other window", shows: "16", home: ["72"] },
    ];
    for (const { left, shows, home } of cases) {
      const { at, time, desk, laptop } = twoWindows();
      if (left === "unsent here") laptop.edit({ answers: [pick("look", "45")] });
      else {
        desk.edit({ answers: [pick("look", "72")] });
        await time.advance(DRAFT_QUIET_MS);
      }
      at.windows.splice(at.windows.indexOf(laptop), 1);
      const restarted = new Window(at, time);
      const kept = laptop.bases.get(card.id);
      if (!kept) throw new Error("The window that closed saved nothing of the card's draft");
      restarted.bases.set(card.id, kept);
      restarted.local = laptop.local;
      restarted.edit({ answers: [pick("look", shows)], pageSet: ["look"] });
      restarted.welcome();
      await settle();
      expect(stored(at)?.answers[0]?.values).toEqual(home);
      expect(desk.answer("look")).toEqual(home);
      expect(restarted.answer("look")).toEqual(home ?? [shows]);
    }
  });

  // INF-21585: the same rule where the change that did not arrive was the
  // captain's own, and a page born since shows its own value in its place.
  it("sends a setting that did not arrive again only while the card still shows it", async () => {
    for (const reborn of [false, true]) {
      const { at, time, desk, laptop } = twoWindows();
      laptop.hold = true;
      laptop.edit({ answers: [pick("look", "45")] });
      await time.advance(DRAFT_QUIET_MS);
      if (reborn) laptop.edit({ answers: [pick("look", "16")], pageSet: ["look"] });
      laptop.lose();
      await settle();
      laptop.welcome();
      await time.advance(DRAFT_QUIET_MS);
      expect(stored(at)?.answers.map(({ values }) => values)).toEqual(
        reborn ? undefined : [["45"]],
      );
      expect(desk.answer("look")).toEqual(reborn ? undefined : ["45"]);
    }
  });

  it("still sends a card's later change when an older change is refused for its size", async () => {
    const { at, time, desk, laptop } = twoWindows();
    // Out of reach, the laptop fills the card past what one press may send.
    laptop.reachable = false;
    const long = "x".repeat(3000);
    laptop.edit({ answers: Array.from({ length: 30 }, (_, i) => pick(`q${i}`, long)) });
    desk.edit({ words: "From the desk" });
    await time.advance(DRAFT_QUIET_MS);
    laptop.reachable = true;
    laptop.welcome();
    await settle();
    // Back in reach, it types words, which go against the revision it now holds.
    laptop.edit({ words: "From the laptop" });
    await time.advance(DRAFT_QUIET_MS);
    expect(stored(at)?.words).toBe("From the laptop");
    expect(desk.local.words).toBe("From the laptop");
    // The refused picks went once and are not sent again unchanged.
    const sentPicks = laptop.requests.filter((change) => change.answers?.length);
    expect(sentPicks).toHaveLength(1);
  });

  it("takes no draft of an earlier opening that had none once the card holds an opening", async () => {
    const { at, desk } = twoWindows();
    // A late frame of the card from before openings were kept names none.
    desk.sync.heardLive({ ...emptyDraftOf(card.id), revision: 4, words: "From before" });
    expect(desk.local.words).toBeNull();
    // A window that knows the card as one with no opening refuses the opening's draft instead.
    desk.lifecycle = null;
    desk.sync.heardLive({
      ...emptyDraftOf(card.id),
      lifecycle: "opening-1",
      revision: 5,
      words: "x",
    });
    expect(desk.local.words).toBeNull();
    expect(at.drafts.read()).toEqual([]);
  });
});

describe("DraftSync.settle", () => {
  // Intent (INF-7063's plan, "Give control back"): "Drafts are kept on hide" -
  // the card overlay's page settles its words before it goes.
  it("sends words still waiting out the pause, and answers once they arrived", async () => {
    const { at, desk, laptop } = twoWindows();
    desk.hold = true;
    desk.edit({ words: "Use the nightly run" });
    let settled = false;
    const settling = desk.sync.settle().then(() => {
      settled = true;
    });
    await settle();
    expect(desk.requests).toHaveLength(1);
    expect(settled).toBe(false);
    desk.release();
    await settling;
    expect(stored(at)?.words).toBe("Use the nightly run");
    expect(laptop.local.words).toBe("Use the nightly run");
  });
});

function emptyDraftOf(cardId: string): CardDraft {
  return { cardId, revision: 0, answers: [], words: "", notes: [] };
}
