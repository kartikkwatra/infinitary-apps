import type { BuildMenu } from "@shared/buildMenu";
import type { SwitchOptions } from "@shared/modelSwitch";
import type { ReviewModels } from "@shared/reviewModels";

/**
 * What each stack entry's menus last read (docs/task-graph.md, "Settings
 * picked at approval"): the rows a menu opens on while it reads them again.
 * They stay with the entry, since the stage unmounts a card that is not
 * shown, and leave with it (./predictedCards.ts). `../cards/useMenuRead.ts`
 * is the one reader and asker.
 */

/** What the first mate's computer answers each menu that lists what it says. */
export type MenuAnswers = { build: BuildMenu; review: ReviewModels; record: SwitchOptions };
export type MenuKind = keyof MenuAnswers;

type Answer = { ok: boolean };

/** One menu's reading about one thing, such as one picked computer. */
export type MenuReading<A extends Answer> = {
  /** The newest time it was asked for. */
  asked: number;
  /** The home's last word, and the time that asked for it. */
  answer?: { asked: number; said: A };
  /** Why the newest reading brought no answer. */
  failed?: string;
};

/** One menu's readings by what each is about. */
export type MenuReadings<A extends Answer> = Record<string, MenuReading<A>>;

/** A reading that brought no answer, with its raw error. */
export type FailedRead = { ok: false; error: string };

/** What a menu draws from. */
export type MenuView<A extends Answer> = {
  about: string;
  /** What was read about `about`; null while its first reading is under way. */
  read: A | FailedRead | null;
  /** The newest rows read about anything, for what does not depend on `about`. */
  latest: Extract<A, { ok: true }> | null;
};

const isListed = <A extends Answer>(answer: A): answer is Extract<A, { ok: true }> => answer.ok;

function readingAsked<A extends Answer>(
  readings: MenuReadings<A>,
  about: string,
  asked: number,
): MenuReadings<A> {
  const answer = readings[about]?.answer;
  return { ...readings, [about]: { asked, ...(answer ? { answer } : {}) } };
}

/** An earlier reading's answer still counts while no later one was answered. */
function readingAnswered<A extends Answer>(
  readings: MenuReadings<A>,
  about: string,
  asked: number,
  said: A,
): MenuReadings<A> {
  const reading = readings[about];
  if (!reading || (reading.answer && reading.answer.asked > asked)) return readings;
  return { ...readings, [about]: { ...reading, answer: { asked, said } } };
}

function readingFailed<A extends Answer>(
  readings: MenuReadings<A>,
  about: string,
  asked: number,
  error: string,
): MenuReadings<A> {
  const reading = readings[about];
  if (reading?.asked !== asked) return readings;
  return { ...readings, [about]: { ...reading, failed: error } };
}

/** What was read about `about`: the last answer, whatever became of the readings since. */
function menuView<A extends Answer>(
  readings: MenuReadings<A> | undefined,
  about: string,
): MenuView<A> {
  const reading = readings?.[about];
  let latest: { asked: number; said: Extract<A, { ok: true }> } | null = null;
  for (const { answer } of Object.values(readings ?? {}))
    if (answer && isListed(answer.said) && answer.asked > (latest?.asked ?? 0))
      latest = { asked: answer.asked, said: answer.said };
  return {
    about,
    read:
      reading?.answer?.said ??
      (reading?.failed === undefined ? null : { ok: false, error: reading.failed }),
    latest: latest?.said ?? null,
  };
}

export type MenuDrawing<A extends Answer> = {
  /** The menu opens: what came since it closed shows. */
  opened: () => void;
  /** The pointer came onto a row. */
  pointed: () => void;
  /** What it draws now. */
  draw: (readings: MenuReadings<A> | undefined, about: string) => MenuView<A>;
};

/**
 * One menu's drawing, opening after opening. Rows a newer reading changed
 * change in place until the pointer comes onto one; from there every row
 * already drawn stands still until the menu closes, and only what was not
 * read yet comes in. Rows about something else never stand in for these.
 */
export function menuDrawing<A extends Answer>(): MenuDrawing<A> {
  let still = false;
  let drawn: MenuView<A> | null = null;
  return {
    opened: () => {
      still = false;
    },
    pointed: () => {
      still = true;
    },
    draw: (readings, about) => {
      const now = menuView(readings, about);
      drawn =
        still && drawn
          ? {
              about,
              read: drawn.about === about && drawn.read?.ok ? drawn.read : now.read,
              latest: drawn.latest ?? now.latest,
            }
          : now;
      return drawn;
    },
  };
}

export type MenuReadSlice = {
  /** Each entry's menus and what they last read. */
  menuReads: Record<string, { [K in MenuKind]?: MenuReadings<MenuAnswers[K]> }>;
  /** Reads a menu's rows again behind the ones it has. */
  askMenu: <K extends MenuKind>(
    menu: { entry: string; kind: K; about: string },
    /** Undefined where this window's app cannot ask. */
    send: () => Promise<MenuAnswers[K]> | undefined,
  ) => void;
};

/** `set` asks for no more of the store than this slice, so a check can run it on a store of its own. */
export function menuReadSlice(
  set: (change: (s: MenuReadSlice) => Partial<MenuReadSlice>) => void,
): MenuReadSlice {
  let asks = 0;
  return {
    menuReads: {},
    askMenu: ({ entry, kind, about }, send) => {
      const sent = send();
      if (!sent) return;
      const asked = ++asks;
      type Readings = MenuReadings<MenuAnswers[typeof kind]>;
      const step = (move: (readings: Readings) => Readings, left: boolean) =>
        set((s) => {
          const menus = s.menuReads[entry];
          const readings: Readings | undefined = menus?.[kind];
          // An answer that comes after its entry left finds nothing to fill.
          if (left && !readings) return s;
          return {
            menuReads: { ...s.menuReads, [entry]: { ...menus, [kind]: move(readings ?? {}) } },
          };
        });
      step((readings) => readingAsked(readings, about, asked), false);
      sent.then(
        (said) => step((readings) => readingAnswered(readings, about, asked, said), true),
        (caught: unknown) =>
          step(
            (readings) =>
              readingFailed(
                readings,
                about,
                asked,
                caught instanceof Error ? caught.message : String(caught),
              ),
            true,
          ),
      );
    },
  };
}
