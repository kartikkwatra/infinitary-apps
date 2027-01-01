import { keymapSnapshot, presetKeymap } from "@shared/keymap";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import {
  handleCardCursorKey,
  selectCardWords,
  useCardVisual,
  useCardVisualStage,
} from "../../src/renderer/src/cards/cardVisual";
import { setInstalledKeymap } from "../../src/renderer/src/design/core/installedKeys";
import { FrameController } from "../../src/renderer/src/plugins/frames/frameController";
import { trackFrame } from "../../src/renderer/src/plugins/frames/frameFocus";
import { ReadExecutor } from "../../src/renderer/src/plugins/reads/executor";

/**
 * Rule (INF-19852; docs/keyboard.md, "Selecting words by keys"): in whatever
 * order keys, focus leaving, and a body's drawing, `load` and being drawn
 * again come, the strip names the mode the keys last asked for, the body
 * drawn is in that same mode, and only a body drawn again after it took the
 * mode ends it.
 *
 * Bounded check: every order of up to ORDER_LIMIT of the acts below that can
 * follow one another, each then let finish loading, through the window's real
 * cursor code and frame controller on real elements. The page is a stand-in
 * for the bridge, whose own part `card-cursor-while-loading.test.tsx` draws.
 */
const ORDER_LIMIT = 6;

type Mode = "off" | "cursor" | "visual";
const ACTS = ["w", "v", "escape", "leave", "redraw", "born", "laid out", "load"] as const;
type Act = (typeof ACTS)[number];

document.body.innerHTML = `
  <div data-card-presentation>
    <div data-stage-entry="shown" data-stage-entry-id="card" tabindex="-1">
      <div data-card-body tabindex="-1"><iframe title="card body"></iframe></div>
    </div>
  </div>
  <button type="button">elsewhere</button>
  <div id="stage"></div>`;
const need = <T extends HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`The page has no ${selector}`);
  return element;
};
const entry = need("[data-stage-entry]");
const frame = need<HTMLIFrameElement>("iframe");
const elsewhere = need("button");

function Stage() {
  useCardVisualStage("card");
  return null;
}

/** One order's card: the acts that can come next, and what they leave. */
class Loading {
  /** What the keys last asked for, from the acts alone. */
  private asked: Mode = "off";
  /** The document in the frame has taken what was asked. */
  private taken = false;
  /** A newer document waits for the first `load`. */
  private superseded = false;
  private firstLoaded = false;
  private births = 0;
  private page = { id: "", born: false, laidOut: false, loaded: false, mode: "off" as Mode };
  private readonly answers: Record<string, unknown>[] = [];
  private readonly controller: FrameController;
  private readonly untrack: () => void;

  constructor() {
    this.controller = new FrameController(
      { pluginId: "card", reads: [], actions: [], onAction: () => undefined },
      "dark",
      {
        executor: new ReadExecutor({
          read: async () => undefined,
          onEvent: () => () => {},
          onPush: () => () => {},
        }),
        fetch: async () => ({ ok: false, error: { code: "capability_not_granted", message: "" } }),
      },
      { post: (message) => this.hears(message) },
    );
    this.untrack = trackFrame({ current: frame }, this.controller);
    this.nextPage();
    entry.focus();
  }

  can(act: Act): boolean {
    const onCard = document.activeElement === entry;
    if (act === "w") return onCard;
    if (act === "escape") return onCard || this.page.mode === "visual";
    if (act === "leave") return onCard || document.activeElement === frame;
    if (act === "v") return onCard || document.activeElement === frame;
    if (act === "redraw") return !this.superseded;
    if (act === "born") return !this.page.born;
    if (act === "laid out") return this.page.born && !this.page.laidOut;
    return this.page.born && !this.page.loaded;
  }

  play(act: Act): void {
    if (act === "w") {
      this.press("w");
      this.ask("cursor");
    } else if (act === "v") {
      const next = this.asked === "visual" ? "cursor" : "visual";
      selectCardWords();
      this.ask(next);
    } else if (act === "escape") {
      const next = this.asked === "visual" ? "cursor" : "off";
      if (document.activeElement === entry) this.press("Escape");
      else this.leavesToCursor();
      this.ask(next);
    } else if (act === "leave") {
      elsewhere.focus();
      if (this.page.mode === "visual") this.ends();
      this.ask("off");
    } else if (act === "redraw") {
      if (this.firstLoaded) this.swap();
      else this.superseded = true;
      if (this.superseded) this.controller.setSuperseded(true);
    } else if (act === "born") {
      this.page.born = true;
      this.says({ type: "ready" });
    } else if (act === "laid out") {
      this.page.laidOut = true;
      this.says({ type: "resize", height: 60, width: 300, initialized: true });
    } else {
      this.page.loaded = true;
      this.firstLoaded = true;
      frame.dispatchEvent(new Event("load"));
      if (this.superseded) {
        this.superseded = false;
        this.swap();
        this.controller.setSuperseded(false);
      }
    }
    for (let answer = this.answers.shift(); answer; answer = this.answers.shift())
      this.says(answer);
    if (this.asked !== "off" && this.page.laidOut && !this.superseded) this.taken = true;
  }

  /** What the window and the page each say, beside what the keys asked for. */
  read() {
    const { frame: on, mode } = useCardVisual.getState();
    const strip = on === null ? "off" : mode;
    return {
      strip,
      page: this.taken || this.asked === "off" ? this.page.mode : "waiting",
      asked: this.asked,
      right: strip === this.asked && (!this.taken || this.page.mode === this.asked),
    };
  }

  end(): void {
    elsewhere.focus();
    this.untrack();
    this.controller.dispose();
  }

  private ask(mode: Mode): void {
    // A mode the drawn document is already in moves to the next there; from rest, or on a body being replaced, it starts.
    if (mode === "off" || this.asked === "off" || !this.taken) this.taken = false;
    else if (this.superseded && this.asked === "cursor" && mode === "visual") this.taken = false;
    this.asked = mode;
  }

  private press(key: string): void {
    handleCardCursorKey(entry, {
      key,
      code: "",
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      repeat: false,
    });
  }

  private nextPage(): void {
    this.controller.expectDocument();
    this.births += 1;
    const id = `document-${this.births}`;
    this.page = { id, born: false, laidOut: false, loaded: false, mode: "off" };
  }

  private swap(): void {
    if (this.taken) this.asked = "off";
    this.taken = false;
    this.nextPage();
  }

  private says(message: Record<string, unknown>): void {
    this.controller.receive({ fm: 2, document: this.page.id, ...message });
  }

  private moved(more: Record<string, unknown> = {}): void {
    this.answers.push({
      type: "visual-moved",
      top: 0,
      height: 20,
      mode: this.page.mode,
      options: 0,
      ...more,
    });
  }

  private ends(): void {
    this.page.mode = "off";
    this.answers.push({ type: "visual-exit" });
  }

  private leavesToCursor(): void {
    this.page.mode = "cursor";
    this.moved({ focus: "card" });
  }

  /** The bridge's part (`FRAME_VISUAL_SCRIPT`): a start finds words only once they are laid out. */
  private hears(message: object): void {
    if (!("type" in message) || message.type !== "visual" || !("on" in message)) return;
    if (!("document" in message) || message.document !== this.page.id) return;
    if (!message.on) {
      if (!("leaveToCursor" in message)) this.page.mode = "off";
      else if (this.page.mode === "visual") this.leavesToCursor();
    } else if (!this.page.laidOut) this.ends();
    else {
      this.page.mode = "mode" in message && message.mode === "cursor" ? "cursor" : "visual";
      this.moved();
    }
  }
}

test("every order of keys and a body's loading keeps the strip and the cursor together", async () => {
  const vim = { saved: presetKeymap("vim"), unreadable: false };
  setInstalledKeymap(keymapSnapshot(vim, 1));
  const stage = createRoot(need("#stage"));
  await act(async () => stage.render(<Stage />));

  const wrong: string[] = [];
  const ends = new Set<Mode>();
  const walk = (order: readonly Act[]) => {
    const card = new Loading();
    const check = (at: readonly Act[]) => {
      const { right, ...said } = card.read();
      if (!right) wrong.push(`${at.join(", ")}: ${JSON.stringify(said)}`);
    };
    for (const each of order) card.play(each);
    check(order);
    const next = order.length < ORDER_LIMIT ? ACTS.filter((each) => card.can(each)) : [];
    const finished = [...order];
    for (let each = left(card); each; each = left(card)) {
      card.play(each);
      finished.push(each);
      check(finished);
    }
    ends.add(card.read().asked);
    card.end();
    for (const each of next) walk([...order, each]);
  };
  const left = (card: Loading) =>
    (["born", "laid out", "load"] as const).find((each) => card.can(each));
  walk([]);

  expect(wrong.slice(0, 20)).toEqual([]);
  expect(ends).toEqual(new Set(["off", "cursor", "visual"]));
  stage.unmount();
});
