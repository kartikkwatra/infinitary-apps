import { setCurrentLanguage } from "@shared/i18n/current";
import { textDirection } from "@shared/i18n/languages";
import { expect } from "vitest";
import { type ScreenGroups, screenLedger } from "../../scripts/languageDebt";
import ledger from "../../scripts/languageSites.json?raw";

const { screens }: { screens: ScreenGroups } = JSON.parse(ledger);

export const languages = ["en-XA", "ar-XB", "pl"] as const;

/** Pseudo languages are preload overrides, not saved choices. The test setup has loaded every catalog. */
export function speak(tag: string) {
  document.documentElement.lang = tag;
  document.documentElement.dir = textDirection(tag);
  setCurrentLanguage(tag);
}

/** Mark the author's words, never the whole row that also carries app labels. */
export function inspectScreen(root: Element, authored: ReadonlySet<string> = new Set()) {
  const failures: string[] = [];
  const doc = root.ownerDocument;
  const checkWords = doc.documentElement.lang === "en-XA";
  const written = new WeakSet<Node>();
  // Mark only text nodes. The parent can also hold an app control, such as Chat.
  for (const node of root.querySelectorAll(
    [
      "[data-card-title]",
      "[data-card-meta]",
      "[data-last-turn-words]",
      "[data-last-turn] .status",
      "[data-card-choice]:not([data-note-done])",
      "[data-record-title]",
      "[data-record-card] > :nth-child(2)",
      "[data-card-files-names]",
      "[data-card-file-line] > span:first-child",
      ".fm-sent-gone-name",
      "[data-crew-model-name]",
      "[data-question-bubble-words]",
      "[data-voice-input-field]",
      "textarea",
      "[data-thread-message]:not([data-thread-message=host]) > div:nth-child(2) > span:first-child",
      "[data-revision-link]",
      // A key chord reads the same in every language.
      "[data-keyboard-call-mute-key]",
    ].join(","),
  )) {
    const walker = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let part = walker.nextNode(); part; part = walker.nextNode()) written.add(part);
  }
  for (const el of [root, ...root.querySelectorAll("*")]) {
    if (
      !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
      el.closest("[hidden], [inert]")
    )
      continue;
    const style = doc.defaultView?.getComputedStyle(el);
    if (!style) throw new Error("No layout window");
    // Accessible-only crew names are clipped to zero ink, even with a nonempty layout box.
    if (style.clipPath === "inset(50%)") continue;
    const key =
      Array.from(el.attributes).find((a) => a.name.startsWith("data-"))?.name ??
      el.classList.item(0) ??
      el.localName;
    if (el.clientWidth && el.scrollWidth > el.clientWidth)
      failures.push(`${key} horizontal overflow`);
    if (
      el.clientHeight &&
      el.scrollHeight > el.clientHeight &&
      !["scroll", "auto"].includes(style.overflowY)
    )
      failures.push(`${key} vertical overflow`);
    if (!checkWords) continue;
    const inspect = (value: string, kind: string) => {
      const text = value.trim();
      if (!text || authored.has(text)) return;
      // A catalog blank can itself hold a message. Only unbracketed runs count.
      let depth = 0;
      let raw = "";
      for (const ch of text) {
        if (ch === "[") depth++;
        else if (ch === "]" && depth) depth--;
        else if (!depth) raw += ch;
      }
      if (depth) raw = text;
      if (!/\p{L}/u.test(raw)) return;
      // A new scratch directory and a different wall clock are not new findings.
      // A run that crosses midnight draws an earlier time with its month and day.
      const valueKey =
        key === "data-projects-folder-path"
          ? "<project path>"
          : raw
              .trim()
              .replace(/(wait recorded )\d+:\d+ [AP]M [\w+:-]+$/, "$1<local time>")
              .replace(
                /^(?:· )?(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:, [A-Z][a-z]+ \d+,)? \d+:\d+ [AP]M(?: [A-Z]{2,5})?$|^(?:· )?(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d+, )?\d+:\d+ [AP]M$/,
                "<local time>",
              );
      failures.push(`${key} ${kind}: ${valueKey}`);
    };
    // One translated sentence around an element of its own: a duration's span, an offered version's link.
    if (el.matches("[data-time-whole], [data-update-line]")) {
      inspect(el.textContent ?? "", "text");
      continue;
    }
    for (const child of el.childNodes)
      if (child.nodeType === Node.TEXT_NODE && !written.has(child))
        inspect(child.textContent ?? "", "text");
    if (el.matches(":placeholder-shown"))
      inspect(el.getAttribute("placeholder") ?? "", "placeholder");
  }
  return failures.sort();
}

async function painted(root: Element) {
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!view) throw new Error("No view");
  const draw = () => new Promise<void>((resolve) => view.requestAnimationFrame(() => resolve()));
  await draw();
  await doc.fonts.ready;
  await draw();
  await Promise.all(
    root
      .getAnimations({ subtree: true })
      .filter(
        (a) => a.playState === "running" && a.effect?.getComputedTiming().endTime !== Infinity,
      )
      .map((a) => a.finished.catch(() => undefined)),
  );
  await draw();
}

export function sweep() {
  const findings: string[] = [];
  const visited = new Set<string>();
  return {
    async read(screen: string, root: Element, authored?: ReadonlySet<string>) {
      await painted(root);
      const lang = root.ownerDocument.documentElement.lang;
      visited.add(`${lang} ${screen}`);
      const issues = inspectScreen(root, authored);
      for (const failure of issues) findings.push(`${lang} ${screen}: ${failure}`);
    },
    verify() {
      const platform = navigator.platform.startsWith("Mac")
        ? "mac"
        : navigator.platform.startsWith("Win")
          ? "windows"
          : "linux";
      const expected = Object.values(screenLedger(screens, platform, visited)).flat();
      expect(findings.sort()).toEqual(expected.sort());
    },
  };
}
