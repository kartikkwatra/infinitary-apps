/**
 * Which frame may hold the window's focus in a paired browser
 * (docs/browser-door.md, "Focus in a browser"). The app has Chromium refuse
 * a frame's script the focus (FRAME_ALLOW), so there a frame that holds
 * focus got it from the captain. Not every browser refuses it, and Chrome
 * and Edge allow it for about five seconds after a press in the frame, so
 * in every paired browser the window needs the captain's own press as proof.
 *
 * A press in a frame passes the page by, and a body's script can post any
 * message the bridge can. So the bridge hands the page one end of a channel
 * with its `ready`, before any other script of the document runs, and says
 * trusted presses there: the script never sees the other end. The bridge
 * says there too when its window gains and loses focus, since the page can
 * go on naming one frame while another holds it (docs/keyboard.md, "Cards
 * and frames"). And it says there each key it heard, though never which.
 *
 * Each word carries the time of the event it tells of, since it reaches the
 * page late and in no order with another frame's. They are wall-clock times:
 * each page's `performance` clock starts anew, and stops while the computer
 * sleeps. Two frames' clocks still differ, so a time says whether a move is
 * recent and never which of two frames moved first: `beganBefore` says that.
 */

/** How long a press in a frame explains its focus: Chromium's own activation lifespan. */
const PRESS_LIFESPAN_MS = 5_000;
/** How long after a Tab key its move into a frame may land. */
const TAB_MS = 500;
/** A frame that lost focus by a Tab and has it again this soon took it back: nobody tabs out and in so fast. */
const TAKEN_BACK_MS = 100;
/** WebKit stamps input that waited for a stalled page when it hands it out, all in one millisecond or the next. */
const SAME_MOMENT_MS = 2;
/**
 * How far apart two frames can date one moment. Each adds up three readings of its own clock, and a browser rounds each
 * reading by itself: by a millisecond as a rule, and by a sixtieth of a second under Firefox's strict privacy setting.
 */
const CLOCKS_APART_MS = 100;
/** How long a frame may take to say the presses it already began. */
export const ANSWER_LIMIT_MS = 1_000;
/** The same for a frame that already took focus, or still owes an answer: a press already on its way. */
export const DOUBTED_LIMIT_MS = 100;

/** A frame that got focus with no act of the captain's to explain it, from their last act before. */
type Doubt = {
  since: number;
  leftBy: LeftBy | null;
  /** When an act of theirs did put focus there. */
  until: number;
  /** The first key the frame heard between the two: one meant for what had focus before. */
  keyAt: number;
};

/** The frame that held focus before the page did, and the act that put it there: a Tab in it since moved focus out. */
type LeftBy = { frame: HTMLIFrameElement; after: number };

/**
 * One stay of focus, in the page or a frame. Its turns place it in the order the page itself heard and asked things,
 * which no clock's error touches.
 */
type Stay = {
  /** Null for the page's own. */
  frame: HTMLIFrameElement | null;
  gainedAt: number;
  lostAt: number;
  /** A script was running as it began, which is so for no Tab. */
  byScript: boolean;
  /** The latest press made while it lasted, or the one just before that began it. */
  pressedAt: number;
  /** A Tab pressed while it lasted, which may have ended it. */
  tabbedAt: number;
  begunTurn: number;
  endedTurn: number;
  /** The latest question its frame had answered before it began. */
  afterTurn: number;
  /** The latest question its frame answered while it lasted. */
  heldTurn: number;
};

type Channel = {
  port: MessagePort;
  /** A press made while the frame did not have focus, until the stay after it begins: it explains no later one. */
  pressedAt: number;
  /** The Tab that moved focus out of the frame, kept when focus then lands in it again. */
  tabbedOutAt: number;
  stay: Stay;
  keyAt: number;
  doubt: Doubt | null;
  /** Each question the frame has yet to answer, oldest first, and what waits for it. */
  asked: { turn: number; answered?: () => void }[];
  answeredTurn: number;
};

const channels = new WeakMap<HTMLIFrameElement, Channel>();
/** Documents whose script took focus from the captain's typing. */
const takers = new WeakSet<HTMLIFrameElement>();

let guarding = false;
let admitted: HTMLIFrameElement | null = null;
let heardFrame = () => {};
/** The page's own window holds focus: no frame does, whatever the page or a late word names. */
let pageHolds = false;
/** When focus last left the page or a frame, as far as either has said. */
let leftAt = Number.NEGATIVE_INFINITY;
/** Frames that said they gained focus and not yet that they lost it, the latest last. */
const holding = new Set<HTMLIFrameElement>();
let lastHeld: HTMLIFrameElement | null = null;
/** The frame the window itself last put focus on, which Chromium goes on naming when focus moves into another. */
let movedInto: HTMLIFrameElement | null = null;
/**
 * The captain's last act in the page, or the last move of focus that stood. A press or a Tab
 * explains the one move after it: a script that takes focus later cannot lean on it.
 */
let actedAt = Number.NEGATIVE_INFINITY;
let actedTurn = -1;
/** The stay it was made in, when that was the page's own. */
let actedIn: Stay | null = null;
let tabbedAt = Number.NEGATIVE_INFINITY;
/** The stays the page had heard of when a Tab was pressed in it, all from before that Tab. */
let heardBeforeTab: ReadonlySet<Stay> = new Set();
/**
 * From when a key a frame hears was not meant for it. It is `actedAt`, but for a press or a Tab that brought
 * focus to a page a frame had stalled: the captain may have typed between that act and the page hearing of it.
 */
let keysFrom = Number.NEGATIVE_INFINITY;
let leftBy: LeftBy | null = null;
/** A Tab pressed during `stay`: it never says where it went. */
type Tab = {
  at: number;
  stay: Stay;
  /** Stays from before it, whatever their clocks say. */
  before: ReadonlySet<Stay>;
  /** The stays that may have begun since, in the order heard: the Tab began one of them. */
  begun: Set<Stay>;
  /** The stay it led to, or the last of the Tabs pressed on from there did, once that is sure. */
  reached?: Stay;
  /** The frame that seems to have focus but has not said so. */
  unsaid?: HTMLIFrameElement;
};
/** The Tab that explains the admitted frame, or whose move is still open. */
let tabMove: Tab | null = null;
/** Stays that began lately, in the order heard, which is not the order they began in. */
let lately: Stay[] = [];
let turn = 0;
let askedSince: Stay | null = null;
let pageStay = newStay(null);

/**
 * Starts asking for proof; `heard` runs each time a frame says a press, a Tab or where focus is.
 *
 * Every move of the window's own into a frame is a `focus()` on the frame element, from many
 * places, and Firefox tells the page nothing of it: so each says itself here that it was one.
 */
export function startAdmitting(heard: () => void): () => void {
  guarding = true;
  heardFrame = heard;
  const { focus } = HTMLIFrameElement.prototype;
  HTMLIFrameElement.prototype.focus = function (options) {
    // Focusing the frame the page still names moves nothing: the page lets go of it first.
    if (document.activeElement === this && frameInFocus() !== this) this.blur();
    const named = document.activeElement === this;
    focus.call(this, options);
    // Focusing it again moves nothing, so a press in another frame since still counts.
    if (named || document.activeElement !== this) return;
    movedInto = this;
    admitFrame(this);
  };
  return () => {
    Reflect.deleteProperty(HTMLIFrameElement.prototype, "focus");
    guarding = false;
    heardFrame = () => {};
    pageTookFocus(Date.now());
    pageHolds = false;
    pageStay = newStay(null);
    lately = [];
  };
}

/** Whether frames must prove their focus here: a paired browser, never the app. */
export function provesFocus(): boolean {
  return guarding;
}

/** The page's own window took focus, by the captain's act (a press in the page at `pressedAt`), the window's or by itself. */
export function pageTookFocus(at: number, pressedAt?: number): void {
  const left = admitted && { frame: admitted, after: actedAt };
  // Presses from before focus left are old. A click in a frame can bring the browser's window
  // forward, and the page may take focus just after it: that press came after focus had left.
  notePageAct(holding.size > 0 ? at : Math.max(actedAt, leftAt));
  keysFrom = pressedAt === undefined ? actedAt : pressedAt - SAME_MOMENT_MS;
  leftBy = left;
  pageHolds = true;
  pageStay = newStay(null, at);
  actedIn = pageStay;
  admitted = null;
  lastHeld = null;
  holding.clear();
  askOthers();
}

/** The page's own window lost focus, to a frame or to another window. */
export function pageLostFocus(at: number): void {
  pageHolds = false;
  pageStay.endedTurn = turn++;
  leftAt = at;
}

/** The frame that holds the window's focus, by the frames' own word first and then by the page's. */
export function frameInFocus(): HTMLIFrameElement | null {
  const active = document.activeElement;
  const named = active instanceof HTMLIFrameElement ? active : null;
  if (pageHolds) return null;
  for (const frame of holding) if (!frame.isConnected) holding.delete(frame);
  const latest = [...holding].at(-1);
  if (latest) return latest;
  // No frame says so: the window is behind another, or a frame has yet to say it took focus.
  return named !== null && named === movedInto && lastHeld?.isConnected ? lastHeld : named;
}

/** The mount was pointed at a new document, whose bridge brings a channel of its own. */
export function expectPresses(at: { readonly current: HTMLIFrameElement | null }): void {
  const frame = at.current;
  if (!frame) return;
  channels.get(frame)?.port.close();
  channels.delete(frame);
  takers.delete(frame);
  holding.delete(frame);
  if (lastHeld === frame) lastHeld = null;
  if (admitted === frame) {
    admitted = null;
    tabMove = null;
  }
}

/** Takes the channel a document's bridge sent. Only the first counts: a script can send another. */
export function hearPresses(frame: HTMLIFrameElement, port: MessagePort): void {
  if (channels.has(frame)) return;
  const channel: Channel = {
    port,
    pressedAt: Number.NEGATIVE_INFINITY,
    tabbedOutAt: Number.NEGATIVE_INFINITY,
    // What the frame says before its first word of focus is of a stay nobody saw begin.
    stay: { ...newStay(frame), lostAt: Number.NEGATIVE_INFINITY },
    keyAt: Number.NEGATIVE_INFINITY,
    doubt: null,
    asked: [],
    answeredTurn: -1,
  };
  channels.set(frame, channel);
  port.onmessage = ({ data }) => {
    // The app asks for no proof, and nothing there would ever let go of the frames noted below.
    if (!guarding) return;
    const [word, at, byScript] = data as [string, number, boolean?];
    const { stay } = channel;
    if (word === "said") {
      const question = channel.asked.shift();
      if (!question) return;
      channel.answeredTurn = question.turn;
      if (lasts(stay)) stay.heldTurn = question.turn;
      question.answered?.();
      return;
    }
    if (word === "key") {
      const { doubt } = channel;
      channel.keyAt = at;
      if (doubt && at > doubtedSince(frame, doubt)) doubt.keyAt = Math.min(doubt.keyAt, at);
      settleDoubt(frame);
      return;
    }
    if (word === "press") (lasts(stay) ? stay : channel).pressedAt = at;
    else if (word === "tab") stay.tabbedAt = at;
    else if (word === "kept") stay.tabbedAt = Number.NEGATIVE_INFINITY;
    else if (word === "blur") {
      stay.lostAt = at;
      stay.endedTurn = turn++;
      if (stay.tabbedAt > Number.NEGATIVE_INFINITY) channel.tabbedOutAt = stay.tabbedAt;
      holding.delete(frame);
      // A frame can say both that it gained and lost focus after the one that holds it now spoke.
      lastHeld = [...holding].at(-1) ?? lastHeld;
      leftAt = Math.max(leftAt, at);
    } else {
      // Where the Tab moved focus may not have spoken yet, or be stalled.
      const tookBack = tabUnspent(stay) && at - stay.lostAt < TAKEN_BACK_MS;
      channel.stay = {
        ...newStay(frame, at),
        byScript: byScript === true,
        pressedAt: channel.pressedAt,
        afterTurn: channel.answeredTurn,
      };
      channel.pressedAt = Number.NEGATIVE_INFINITY;
      // A script's own is no Tab's, however many there are.
      if (!byScript) {
        // No Tab still to come can have begun an older one. A count would let a script push out the one that matters.
        const oldest = Date.now() - TAB_MS - CLOCKS_APART_MS;
        lately = [...lately.filter(({ gainedAt }) => gainedAt >= oldest), channel.stay];
      }
      if (frame === admitted && tookBack) {
        admitted = null;
        tabMove = null;
        keysFrom = channel.tabbedOutAt - SAME_MOMENT_MS;
      }
      holding.delete(frame);
      holding.add(frame);
      lastHeld = frame;
    }
    if (tabMove) {
      countBegun(tabMove, channel.stay);
      admitByTab(tabMove);
    }
    askOthers();
    heardFrame();
  };
  heardFrame();
}

/** A stay as it begins; one nobody saw begin has no time of its own. */
function newStay(frame: HTMLIFrameElement | null, gainedAt = Number.NEGATIVE_INFINITY): Stay {
  return {
    frame,
    gainedAt,
    lostAt: Number.POSITIVE_INFINITY,
    byScript: false,
    pressedAt: Number.NEGATIVE_INFINITY,
    tabbedAt: Number.NEGATIVE_INFINITY,
    begunTurn: turn++,
    endedTurn: Number.POSITIVE_INFINITY,
    afterTurn: -1,
    heldTurn: -1,
  };
}

/** Whether `stay` goes on, as far as its frame has said. */
function lasts(stay: Stay): boolean {
  return stay.lostAt === Number.POSITIVE_INFINITY;
}

/** Whether a Tab was pressed during `stay`, in the admitted frame, that explains no move yet. */
function tabUnspent(stay: Stay): boolean {
  return (
    stay.tabbedAt > Number.NEGATIVE_INFINITY &&
    ((stay.tabbedAt > actedAt && stay.endedTurn > actedTurn) ||
      (tabMove !== null && tabMove.reached === stay))
  );
}

/** The window itself, or the captain by an act at `at`, put focus in `frame`. */
export function admitFrame(frame: HTMLIFrameElement, at = Date.now()): void {
  if (!guarding) return;
  admit(frame, at);
  // Focus moved on from the frame that last said it held it, though its word of that is still to come.
  if (lastHeld !== frame) {
    holding.clear();
    lastHeld = null;
  }
}

function admit(frame: HTMLIFrameElement, at: number): void {
  admitted = frame;
  const doubt = channels.get(frame)?.doubt;
  if (doubt) doubt.until = Math.min(doubt.until, at);
  settleDoubt(frame);
  notePageAct(at);
  actedIn = null;
  askOthers();
}

export function admittedFrame(): HTMLIFrameElement | null {
  return admitted;
}

/** Whether focus in `frame` is the captain's: always in the app, where no script can take it. */
export function frameAdmitted(frame: HTMLIFrameElement): boolean {
  return !guarding || (admitted === frame && !takers.has(frame));
}

/** Whether `frame` holds the window's focus and the captain put it there. */
export function holdsAdmittedFocus(frame: HTMLIFrameElement | null): boolean {
  if (!guarding) return frame !== null && document.activeElement === frame;
  return frame !== null && frameInFocus() === frame && frameAdmitted(frame);
}

/** Whether the bridge of `frame` has given the page its channel. */
export function saysPresses(frame: HTMLIFrameElement): boolean {
  return channels.has(frame);
}

/** Admits `frame` if an act of the captain's since their last one explains its focus: a press there, or a Tab. */
export function explainFocus(frame: HTMLIFrameElement): boolean {
  const now = Date.now();
  const press = pressFor(frame);
  if (press?.sure) admitFrame(frame, press.at);
  // Tabs pressed one right after another: each moves on from the frame the last one reached.
  for (let from = undefined as typeof admitted | undefined; from !== admitted; ) {
    if (admitted === frame) return true;
    from = admitted;
    const stay = from && channels.get(from)?.stay;
    if (stay && stay !== tabMove?.stay && tabUnspent(stay) && now - stay.tabbedAt < TAB_MS)
      admitByTab(tabFrom(stay.tabbedAt, stay), frame);
    else if (now - tabbedAt < TAB_MS) admitByTab(tabFrom(tabbedAt, pageStay), frame);
    else if (tabMove && !tabMove.reached) admitByTab(tabMove, frame);
  }
  return admitted === frame;
}

/** The press that put focus in `frame`, if the captain made one since their last act, and whether that is sure. */
function pressFor(frame: HTMLIFrameElement): { at: number; sure: boolean } | null {
  const channel = channels.get(frame);
  if (!channel) return null;
  const { stay } = channel;
  const at = lasts(stay) ? stay.pressedAt : channel.pressedAt;
  if (at <= actedAt || Date.now() - at >= PRESS_LIFESPAN_MS) return null;
  // Two clocks cannot order a press and an act this close, but the act would have ended a stay from before it.
  const outlasts =
    Math.max(stay.afterTurn, stay.heldTurn) > actedTurn ||
    (actedIn !== null && surelyBefore(actedIn, stay));
  return { at, sure: at > actedAt + CLOCKS_APART_MS || (lasts(stay) && outlasts) };
}

function tabFrom(at: number, stay: Stay): Tab {
  const before = new Set(stay.frame ? tabMove?.before : heardBeforeTab).add(stay);
  if (stay.frame && tabMove) before.add(tabMove.stay);
  const tab: Tab = { at, stay, before, begun: new Set() };
  for (const each of lately) countBegun(tab, each);
  return tab;
}

/** Counts `stay` as one that may have begun since `tab`, unless it did not. */
function countBegun(tab: Tab, stay: Stay): void {
  if (
    !stay.byScript &&
    !tab.before.has(stay) &&
    !beganBefore(stay, tab.stay) &&
    stay.gainedAt >= tab.at - CLOCKS_APART_MS &&
    stay.gainedAt < tab.at + TAB_MS + CLOCKS_APART_MS
  )
    tab.begun.add(stay);
}

/**
 * Whether `one` surely began before `other`, by what the page heard and asked. A frame says its own in order. Of two
 * frames only one holds focus at a time: `other` still went on when asked after `one` was heard to end, or had yet to
 * begin when its frame answered a question asked after `one` was heard to begin.
 */
function beganBefore(one: Stay, other: Stay): boolean {
  if (one.frame === other.frame) return one.begunTurn < other.begunTurn;
  return one.endedTurn < other.heldTurn || one.begunTurn < other.afterTurn;
}

/** Whether `one` surely began before `other`, by turns or by times no clock's error reaches. */
function surelyBefore(one: Stay, other: Stay): boolean {
  return other.gainedAt > one.gainedAt + CLOCKS_APART_MS || beganBefore(one, other);
}

/**
 * Admits the frame `tab` moved focus into: the one that surely gained it since, and before any other that did.
 * No clock says which was first (docs/browser-door.md). Until it is sure, the Tab explains no frame's focus.
 * `frame` seems to have focus, and until it says so and no other has, the Tab is taken to have moved there.
 */
function admitByTab(tab: Tab, frame?: HTMLIFrameElement): void {
  const from = tab.stay.frame;
  // Such a stay may have come first: its own Tab then moved focus on from there.
  const tabbedOn = (each: Stay) => !lasts(each) && each.tabbedAt > Number.NEGATIVE_INFINITY;
  // The Tab led out of its frame, and only another Tab leads back into it.
  const begun = [...tab.begun].filter(
    (each, _at, all) => each.frame !== from || all.some(tabbedOn),
  );
  tab.reached = begun.find(
    (each) =>
      // Whatever began after the stay the Tab was pressed in began after that stay's end, and so after the Tab.
      surelyBefore(tab.stay, each) &&
      begun.every(
        (other) => other.frame === each.frame || tabbedOn(other) || beganBefore(each, other),
      ),
  );
  if (frame && frame !== from && Date.now() - tab.at < TAB_MS) tab.unsaid = frame;
  const spoken = tab.unsaid && channels.get(tab.unsaid);
  const unsaid = spoken && lasts(spoken.stay) ? undefined : tab.unsaid;
  const first = begun.length === 0 ? unsaid : tab.reached?.frame;
  // Its document may have gone since, and the next one is not where the Tab went.
  const reached = first?.isConnected && channels.has(first) ? first : null;
  // Focus the frame Tab was pressed in has again is its own taking, unless Tabs surely led back there.
  const stayed = from && channels.get(from)?.stay === tab.stay ? from : null;
  const to = reached ?? stayed;
  // Only `admit` ends a doubt about the frame's focus.
  if (!to) admitted = null;
  else if (to !== admitted) {
    if (to === frameInFocus()) admitFrame(to, tab.at);
    else admit(to, tab.at);
  }
  // A later word can still name an earlier frame.
  tabMove = tab;
}

/**
 * Asks every other frame as the page or the admitted frame begins a stay: once a frame has answered, whatever it says
 * next came after that beginning, as `beganBefore` needs to know of a Tab pressed there.
 */
function askOthers(): void {
  const stay = pageHolds ? pageStay : admitted && channels.get(admitted)?.stay;
  if (!stay || stay === askedSince) return;
  askedSince = stay;
  for (const each of otherFrames(admitted)) ask(each);
}

/** Whether the captain may have put focus in a frame `frame` then took it from, though nothing proves they did. */
export function mayHaveTakenFromFrame(frame: HTMLIFrameElement): boolean {
  if (tabMove && !tabMove.reached && [...tabMove.begun].some((stay) => stay.frame !== frame))
    return true;
  return otherFrames(frame).some((each) => {
    const pressedAt = channels.get(each)?.stay.pressedAt;
    return pressedAt !== undefined && pressedAt > actedAt;
  });
}

/** Whether a Tab pressed in the page may just have moved focus into a frame. */
export function tabPending(): boolean {
  return tabMove !== null || Date.now() - tabbedAt < TAB_MS;
}

/** Whether a press or a Tab may explain focus in `frame` once it answers again. */
export function mayExplain(frame: HTMLIFrameElement): boolean {
  return (
    pressFor(frame) !== null || (tabMove !== null && !tabMove.reached && tabMove.begun.size > 0)
  );
}

/** Runs the window's own give-back to the admitted frame, which says no more than the Tab that surely explains it did. */
export function keepTabMove<T>(giveBack: () => T): T {
  const kept = tabMove?.reached ? tabMove : null;
  // Focus goes back to where an unsure Tab was pressed, and from then on it explains nothing.
  if (!kept && tabMove) tabMove.stay.tabbedAt = Number.NEGATIVE_INFINITY;
  const frame = admitted;
  const given = giveBack();
  if (admitted === frame) tabMove = kept;
  return given;
}

/**
 * A control of the page took focus, so the page names no frame, and a Tab has made its one move.
 * Until then it can go on naming a frame the window moved into, also after the page itself had focus.
 */
export function controlTookFocus(): void {
  movedInto = null;
  tabStayed();
}

/** A Tab in the page moved focus within the page, or a control used it: its one move is made. */
export function tabStayed(): void {
  tabbedAt = Number.NEGATIVE_INFINITY;
}

/** The captain pressed or typed in the page itself, or focus moved, at `at`. */
export function notePageAct(at: number, tab = false): void {
  actedAt = at;
  actedTurn = turn++;
  actedIn = pageStay.endedTurn === Number.POSITIVE_INFINITY ? pageStay : null;
  keysFrom = at;
  leftBy = null;
  tabMove = null;
  tabbedAt = tab ? actedAt : Number.NEGATIVE_INFINITY;
  heardBeforeTab = new Set(tab ? lately : []);
}

function askLimit(frame: HTMLIFrameElement): number {
  const owes = channels.get(frame)?.asked.some(({ answered }) => answered) === true;
  return takers.has(frame) || owes ? DOUBTED_LIMIT_MS : ANSWER_LIMIT_MS;
}

function ask(frame: HTMLIFrameElement, answered?: () => void): void {
  const channel = channels.get(frame);
  if (!channel) return;
  channel.asked.push({ turn: turn++, answered });
  channel.port.postMessage("ask");
}

/** Every frame that can say where focus went, but `frame`: from the page, since a list here would keep frames long gone. */
export function otherFrames(frame: HTMLIFrameElement | null): HTMLIFrameElement[] {
  return [...document.querySelectorAll("iframe")].filter(
    (each) => each !== frame && channels.has(each),
  );
}

/**
 * Asks `frame` which presses it began before now. `soon` resolves once it has said them or has had
 * long enough, `limit`; `said` once it has, however late: whether it began one since the captain's
 * last act.
 */
export function askPresses(
  frame: HTMLIFrameElement,
  limit = askLimit(frame),
): {
  soon: Promise<void>;
  said: Promise<boolean>;
} {
  const channel = channels.get(frame);
  if (!channel) return { soon: Promise.resolve(), said: Promise.resolve(false) };
  const since = actedAt;
  const passed = lasts(channel.stay) ? null : channel.stay;
  const said = new Promise<boolean>((resolve) => {
    ask(frame, () => {
      const { stay, pressedAt } = channel;
      resolve(Math.max(pressedAt, stay === passed ? pressedAt : stay.pressedAt) > since);
    });
  });
  const soon = new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, limit);
    void said.then(() => {
      window.clearTimeout(timer);
      resolve();
    });
  });
  return { soon, said };
}

/** `frame` got focus and no act explains it yet. A doubt no act has ended since goes on. */
export function doubtFrame(frame: HTMLIFrameElement): void {
  const channel = channels.get(frame);
  if (!channel || channel.doubt?.until === Number.POSITIVE_INFINITY) return;
  const tab = tabMove && admitted !== tabMove.stay.frame ? tabMove : null;
  const doubt = {
    since: tab ? tab.at - clocksApart(frame, tab.stay.frame) : keysFrom,
    leftBy,
    until: Number.POSITIVE_INFINITY,
    keyAt: Number.POSITIVE_INFINITY,
  };
  // Its word can come before the page hears that it lost focus.
  if (channel.keyAt > doubtedSince(frame, doubt)) doubt.keyAt = channel.keyAt;
  channel.doubt = doubt;
}

/** The frame says its Tab later than the page hears that focus moved, so this looks each time. */
function doubtedSince(frame: HTMLIFrameElement, { since, leftBy }: Doubt): number {
  const tabbed = leftBy && channels.get(leftBy.frame)?.tabbedOutAt;
  if (!leftBy || !tabbed || tabbed <= leftBy.after) return since;
  return Math.min(since, tabbed - clocksApart(frame, leftBy.frame));
}

/** How far apart `frame` and the page or frame a Tab was pressed in can date it. */
function clocksApart(frame: HTMLIFrameElement, from: HTMLIFrameElement | null): number {
  return from === frame ? SAME_MOMENT_MS : CLOCKS_APART_MS;
}

/**
 * The word of a key can come long after focus went back, so each word and each move settles it anew.
 * Until an act puts focus in the frame nothing it asks for counts, so nothing is settled before.
 */
function settleDoubt(frame: HTMLIFrameElement): void {
  const doubt = channels.get(frame)?.doubt;
  if (doubt && doubt.until < Number.POSITIVE_INFINITY && doubt.keyAt < doubt.until)
    noteTaker(frame);
}

/** From here until its next document, nothing `frame` asks for counts as the captain's own press. */
export function noteTaker(frame: HTMLIFrameElement): void {
  takers.add(frame);
}
