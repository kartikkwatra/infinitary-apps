import {
  askToTry,
  OPENING_COLORS,
  type OpeningLook,
  type OpeningNews,
  onOpeningNews,
} from "@shared/browserOpening";
import { currentLanguage, inLanguage } from "@shared/i18n/current";
import { textDirection } from "@shared/i18n/languages";
import { CATALOG_LANGUAGES } from "@shared/i18n/messages.generated";
import {
  afterEvent,
  type OpeningHappening,
  type OpeningState,
  openingAt,
  openingView,
} from "./openingState";
import { openingWords } from "./openingWords";

/**
 * The opening screen in the page (docs/browser-door.md, "The opening
 * screen"): it draws over the markup the door's first answer carried, keeps
 * what the next opening starts with, and leaves once the window can be read.
 */

const KEPT = "infinitary-opening";
/** The door's smallest file, asked with no body: whether the computer answers at all. */
const PROBE_PATH = "/web/opening.js";
const PROBE_EVERY_MS = 3_000;
const PROBE_LIMIT_MS = 5_000;
const TICK_MS = 500;

type Kept = Partial<OpeningLook> & { name?: string };

function kept(): Kept {
  try {
    const read: unknown = JSON.parse(localStorage.getItem(KEPT) ?? "{}");
    return typeof read === "object" && read !== null ? (read as Kept) : {};
  } catch {
    return {};
  }
}

function keep(change: Kept): void {
  try {
    localStorage.setItem(KEPT, JSON.stringify({ ...kept(), ...change }));
  } catch {
    // A browser that keeps nothing opens the next page in the default look.
  }
}

const spoken = (saved: Kept): string =>
  CATALOG_LANGUAGES.find((tag) => tag === saved.language) ?? currentLanguage();

/** Runs `word` in the language the window last spoke here, which the bridge's own lines on the screen follow. */
export function inOpeningLanguage<T>(word: () => T): T {
  return inLanguage(spoken(kept()), word);
}

/** The page's files the door named with their sizes, from its facts block. */
function pageFiles(): Map<string, number> {
  try {
    const facts = JSON.parse(document.getElementById("inf-browser-page")?.textContent ?? "{}") as {
      files?: { path: string; bytes: number }[];
    };
    return new Map((facts.files ?? []).map(({ path, bytes }) => [path, bytes]));
  } catch {
    return new Map();
  }
}

const onLoopback = () => ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

/**
 * Starts the screen, once: its own script does before the first paint, and
 * the bridge does where that script never arrived, since a screen nothing
 * follows would cover the window for good.
 */
export function startOpening(): void {
  if (document.documentElement.dataset.opening !== undefined) return;
  const found = document.querySelector<HTMLElement>("[data-opening-screen]");
  const style = document.querySelector<HTMLElement>("[data-opening-style]");
  if (!found || !style) return;
  new OpeningScreen(found, style).start();
}

class OpeningScreen {
  private state: OpeningState = openingAt(Date.now(), pageFiles());
  private drawn = "";
  private lastWords = false;
  private form: HTMLElement | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private probing = false;
  private probedAt = Date.now();

  constructor(
    private readonly screen: HTMLElement,
    private readonly style: HTMLElement,
  ) {}

  start(): void {
    const saved = kept();
    for (const name of OPENING_COLORS) {
      const color = saved.colors?.[name];
      if (typeof color === "string" && CSS.supports("color", color))
        this.screen.style.setProperty(name, color);
    }
    onOpeningNews((news) => this.hears(news));
    this.watchFiles();
    window.addEventListener("offline", () => void this.offline());
    window.addEventListener("online", () => {
      this.feed({ t: "online" });
      if (openingView(this.state) !== null && this.state.contact !== "in-reach") askToTry();
    });
    if (!navigator.onLine) void this.offline();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.draw();
    // Only now is the screen in the saved look (the style's `opening-late`).
    document.documentElement.dataset.opening = "";
  }

  private feed(event: OpeningHappening): void {
    this.state = afterEvent(this.state, { ...event, at: Date.now() });
    if (this.state.startsOver === "now") {
      clearInterval(this.timer);
      location.reload();
      return;
    }
    this.draw();
  }

  private hears(news: OpeningNews): void {
    if (news.t === "look") {
      keep(news.look);
      return;
    }
    if (news.t === "forget") {
      keep({ name: undefined });
      return;
    }
    if (news.t === "asks") {
      this.form = news.form;
      this.feed({ t: "asks" });
      return;
    }
    if (news.t === "contact") {
      if (news.name) keep({ name: news.name });
      this.feed({ t: "contact", contact: news.contact });
      return;
    }
    this.feed(news);
  }

  /** Counts each file as the browser finishes it, so none is asked for twice to be counted. */
  private watchFiles(): void {
    const seen = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
        const at = new URL(entry.name);
        // A file that failed or was refused is timed too, with no body.
        if (at.origin === location.origin && entry.decodedBodySize > 0)
          this.feed({ t: "arrived", path: at.pathname });
      }
    });
    seen.observe({ type: "resource", buffered: true });
    // Safari times a file it kept from an earlier visit with no body, as it does one that failed.
    document.addEventListener(
      "load",
      ({ target }) => {
        const address =
          target instanceof HTMLLinkElement
            ? target.href
            : target instanceof HTMLScriptElement
              ? target.src
              : "";
        if (address) this.feed({ t: "arrived", path: new URL(address).pathname });
      },
      { capture: true },
    );
    // A script's or a style sheet's own error never bubbles, so it is caught on its way down.
    window.addEventListener(
      "error",
      (event) => {
        const at = event.target;
        const part =
          at instanceof HTMLScriptElement ||
          (at instanceof HTMLLinkElement && at.rel === "stylesheet");
        if (part) this.feed({ t: "failed" });
      },
      { capture: true },
    );
  }

  /** A computer's own browser needs no network, so there only a door that keeps silent counts. */
  private async offline(): Promise<void> {
    if (onLoopback() && (await this.probe())) return;
    this.feed({ t: "offline" });
  }

  private tick(): void {
    this.feed({ t: "tick" });
    if (openingView(this.state) === null) return;
    if (Date.now() - this.probedAt >= PROBE_EVERY_MS) void this.probe();
  }

  private async probe(): Promise<boolean> {
    if (this.probing) return false;
    this.probing = true;
    this.probedAt = Date.now();
    const answered = await fetch(PROBE_PATH, {
      method: "HEAD",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(PROBE_LIMIT_MS),
    }).then(
      (answer) => answer.ok,
      () => false,
    );
    this.probing = false;
    this.probedAt = Date.now();
    this.feed({ t: answered ? "heard" : "missed" });
    return answered;
  }

  private readonly pressed = (): void => {
    this.feed({ t: "pressed" });
    askToTry();
    void this.probe();
  };

  private draw(): void {
    const view = openingView(this.state);
    if (view === null) {
      clearInterval(this.timer);
      this.screen.remove();
      this.style.remove();
      return;
    }
    if (this.state.ends !== null) this.takeThePage();
    const { name = null, ...saved } = kept();
    const tag = spoken(saved);
    const says =
      view.say === "form" ? null : inLanguage(tag, () => openingWords(view, name, onLoopback()));
    const drawn = `${tag} ${JSON.stringify(says)}`;
    if (drawn === this.drawn) return;
    this.drawn = drawn;
    this.screen.lang = tag;
    this.screen.dir = textDirection(tag);
    this.screen.toggleAttribute("data-still", says?.still ?? false);
    this.screen.toggleAttribute("data-last", says?.last ?? false);
    this.part("words").hidden = says === null;
    this.part("form").replaceChildren(...(says === null && this.form ? [this.form] : []));
    if (says === null) return;
    this.write("line", says.line);
    this.write("why", says.why);
    this.write("again", says.again?.press);
    this.write("note", says.again?.note);
    this.part("again").onclick = this.pressed;
    const bar = this.part("bar");
    bar.hidden = says.bar === undefined;
    const filled = bar.firstElementChild as HTMLElement;
    filled.style.inlineSize = `${says.bar ?? 0}%`;
  }

  /**
   * The place the window draws in goes with everything else: its scripts may
   * still be loading, and would draw over the last words.
   */
  private takeThePage(): void {
    if (this.lastWords) return;
    this.lastWords = true;
    clearInterval(this.timer);
    document.head.append(this.style);
    document.body.replaceChildren(this.screen);
  }

  private part(name: string): HTMLElement {
    const found = this.screen.querySelector<HTMLElement>(`[data-opening-part="${name}"]`);
    if (!found) throw new Error(`the opening screen has no ${name}`);
    return found;
  }

  /** Writes only what changed, so a screen reader hears a line once. */
  private write(name: string, words = ""): void {
    const part = this.part(name);
    part.hidden = words === "";
    if (part.textContent !== words) part.textContent = words;
  }
}
