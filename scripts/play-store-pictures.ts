/**
 * Draws the Google Play phone pictures (docs/android/store-capture.md, "The phone pictures"): each language's headlines
 * (packaging/play-store/headlines.json) above a real screen of the app, with the App Store pictures' look.
 *
 *   node scripts/play-store-pictures.ts <folder>
 *
 * The folder holds the screens scripts/android-play-capture.ts kept under `screens/<locale>`; each picture goes to
 * `listings/<locale>/graphics/phone-screenshots` beside them, as an opaque PNG of 1080 by 1920.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { LISTING_LANGUAGES, PLAY_SHAPES, pngFacts } from "./android-release.ts";
import type { StoreWords } from "./app-store-pictures.ts";

const ROOT = resolve(import.meta.dirname, "..");
const DESIGN = join(ROOT, ".claude/skills/infinitary-design");

/** The pictures in the listing's order; Play orders a folder's files by name, so each carries its place. */
export const PLAY_PICTURES = ["hero", "crew", "deck", "rigor", "vendor", "automation", "panels", "close"] as const;
export type PlayPicture = (typeof PLAY_PICTURES)[number];
export const playPictureFile = (picture: PlayPicture) =>
  `0${PLAY_PICTURES.indexOf(picture) + 1}-${picture}.png`;

export type Headlines = Record<string, Record<PlayPicture, StoreWords>>;
export const playHeadlines = () =>
  JSON.parse(readFileSync(join(ROOT, "packaging/play-store/headlines.json"), "utf8")) as Headlines;

/** Points of a picture drawn at three pixels a point. The words take the top fifth and the screen, whole, the rest. */
const WIDTH = 360;
const HEIGHT = 640;
const WORDS = { top: 14, height: 98, width: 328 };
const WINDOW = { top: 126, height: 500, radius: 20 };

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The headline's sentences, each kept on one line where it fits, so a break falls between them first. */
const sentences = (headline: string) =>
  headline
    .split(/(?<=。)|(?<=[.!?؟]) /)
    .map((sentence) => `<span>${escape(sentence)}</span>`)
    .join(" ");

/** The design tokens' faces with each file inline, since a page set from a string may load no file. */
const faces = () =>
  readFileSync(join(DESIGN, "tokens/fonts.css"), "utf8").replace(
    /url\(["']?([^"')]+\.woff2)["']?\)/g,
    (_, file: string) =>
      `url("data:font/woff2;base64,${readFileSync(join(DESIGN, "tokens", file)).toString("base64")}")`,
  );

export function playPicturePage(words: StoreWords, screen: string, language: string, style: string): string {
  const window = { width: (WINDOW.height * 9) / 16, left: (WIDTH - (WINDOW.height * 9) / 16) / 2 };
  // Chinese, Japanese, Korean and Arabic take no tracking (docs/i18n.md, "Typefaces for every language").
  const tracked = !/^(zh|ja|ko|ar)/.test(language);
  return `<!doctype html><html lang="${language}" dir="${language === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><style>${style}
html,body{margin:0;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden;background:#05070d}
body{position:relative;font-family:var(--font-ui);-webkit-font-smoothing:antialiased;--fit:1}
.glow{position:absolute;inset:0;background:radial-gradient(ellipse 70% 48% at 50% 64%,rgba(127,220,255,.11),rgba(127,220,255,0) 70%)}
.band{position:absolute;left:${(WIDTH - WORDS.width) / 2}px;top:${WORDS.top}px;width:${WORDS.width}px;height:${WORDS.height}px;display:flex;align-items:center;justify-content:center}
.words{display:flex;flex-direction:column;align-items:center;text-align:center;max-width:100%;word-break:${language === "ko" ? "keep-all" : "auto-phrase"}}
.no{font-family:var(--font-mono);color:#7fdcff;font-size:calc(12.5px * var(--fit));line-height:1.3;margin-bottom:calc(8px * var(--fit));white-space:nowrap}
.headline{font-weight:600;letter-spacing:${tracked ? "-.04em" : "0"};line-height:1.12;color:#e9eef8;font-size:calc(27px * var(--fit));text-wrap:balance}
.headline span{display:inline-block;max-width:100%;text-wrap:balance}
.under{color:#7fdcff;font-weight:500;letter-spacing:${tracked ? "-.02em" : "0"};line-height:1.25;font-size:calc(14.5px * var(--fit));margin-top:calc(8px * var(--fit));text-wrap:balance}
.window{position:absolute;left:${window.left}px;top:${WINDOW.top}px;width:${window.width}px;height:${WINDOW.height}px;border-radius:${WINDOW.radius}px;overflow:hidden;background:#05070d;
  box-shadow:0 0 0 1px rgba(150,180,255,.30),0 24px 70px rgba(0,0,0,.65),0 0 90px rgba(127,220,255,.10)}
.window img{display:block;width:100%;height:100%}
</style></head><body><div class="glow"></div><div class="band"><div class="words">${words.no ? `<div class="no">${escape(words.no)}</div>` : ""}<div class="headline">${sentences(words.headline)}</div>${words.under ? `<div class="under">${escape(words.under)}</div>` : ""}</div></div>
<div class="window"><img src="data:image/png;base64,${readFileSync(screen).toString("base64")}" alt=""></div></body></html>`;
}

/** Draws every picture whose screen `folder` holds a language for, and answers how many. */
export async function drawPlayPictures(folder: string, headlines = playHeadlines()): Promise<number> {
  const shape = PLAY_SHAPES["phone-screenshots"];
  const style = `${faces()}\n${readFileSync(join(DESIGN, "tokens/typography.css"), "utf8")}`;
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch();
  let drawn = 0;
  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: shape.width / WIDTH });
    for (const [locale, , language] of LISTING_LANGUAGES) {
      const screens = join(folder, "screens", locale);
      if (!existsSync(screens)) continue;
      const words = headlines[locale];
      if (!words) throw new Error(`packaging/play-store/headlines.json has no ${locale}`);
      const out = join(folder, "listings", locale, "graphics", "phone-screenshots");
      mkdirSync(out, { recursive: true });
      for (const picture of PLAY_PICTURES) {
        const screen = join(screens, `${picture}.png`);
        const { width, height } = pngFacts(readFileSync(screen));
        if (width !== shape.width || height !== shape.height)
          throw new Error(`${screen} is ${width} by ${height}, not ${shape.width} by ${shape.height}`);
        await page.setContent(playPicturePage(words[picture], screen, language, style), { waitUntil: "load" });
        const fits = await page.evaluate(async (band) => {
          await document.fonts.ready;
          const block = document.querySelector(".words") as HTMLElement;
          const headline = document.querySelector(".headline") as HTMLElement;
          // A longer language's words shrink together until they fit the band in at most two headline lines.
          for (let fit = 1; fit >= 0.7; fit -= 0.02) {
            document.body.style.setProperty("--fit", String(fit));
            await document.fonts.ready;
            const lines = headline.offsetHeight / Number.parseFloat(getComputedStyle(headline).lineHeight);
            if (block.offsetHeight <= band.height && block.scrollWidth <= band.width && lines < 2.5) return true;
          }
          return false;
        }, WORDS);
        if (!fits) throw new Error(`${locale}'s words for ${picture} do not fit above its screen`);
        await page.screenshot({ path: join(out, playPictureFile(picture)) });
        drawn += 1;
      }
    }
  } finally {
    await browser.close();
  }
  return drawn;
}

async function main() {
  const [folder] = process.argv.slice(2);
  if (!folder) throw new Error("Usage: node scripts/play-store-pictures.ts <folder>");
  const drawn = await drawPlayPictures(resolve(folder));
  if (drawn === 0) throw new Error(`${folder} holds no phone screens`);
  console.log(`Drew ${drawn} phone pictures`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
