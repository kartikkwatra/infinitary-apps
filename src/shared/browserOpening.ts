/**
 * What the page in a paired browser says to its opening screen
 * (docs/browser-door.md, "The opening screen"). The screen is a script of its
 * own (`src/web/opening.ts`), so the bridge and the window reach it only
 * through events on the document they share.
 */

export type OpeningContact = "reaching" | "in-reach";

/** The colors the screen draws with, by the design token each one is. */
export const OPENING_COLORS = [
  "--bg-0",
  "--bg-3",
  "--fg-1",
  "--fg-2",
  "--fg-3",
  "--accent",
  "--on-accent",
  "--warn",
] as const;

/** How the window looked last, which the next opening starts with. */
export type OpeningLook = {
  language: string;
  colors: Partial<Record<(typeof OPENING_COLORS)[number], string>>;
};

export type OpeningNews =
  | { t: "contact"; contact: OpeningContact; name?: string | null }
  /** The computer answered, and has not let this browser control the first mate yet. */
  | { t: "control-off" }
  /** The bridge's own line while it works, such as pairing. */
  | { t: "says"; words: string | null }
  /** A form of the bridge's in place of the line. */
  | { t: "asks"; form: HTMLElement }
  /** The page's last words, which take the window's place too. */
  | { t: "ends"; words: string }
  /** A part the window needed did not arrive, where no element's own error says so. */
  | { t: "failed" }
  /** The first card, or the empty stage, can be read. */
  | { t: "readable" }
  | { t: "look"; look: OpeningLook }
  /** This browser's key goes, and the computer's name kept beside it with it. */
  | { t: "forget" };

const NEWS = "inf-opening";
const TRY = "inf-opening-try";

export function tellOpening(news: OpeningNews): void {
  document.dispatchEvent(new CustomEvent(NEWS, { detail: news }));
}

export function onOpeningNews(listener: (news: OpeningNews) => void): void {
  document.addEventListener(NEWS, (event) => listener((event as CustomEvent<OpeningNews>).detail));
}

/** The screen asks the connection to try at once: Try again, or the network came back. */
export function askToTry(): void {
  document.dispatchEvent(new Event(TRY));
}

export function onAskedToTry(listener: () => void): void {
  document.addEventListener(TRY, listener);
}
