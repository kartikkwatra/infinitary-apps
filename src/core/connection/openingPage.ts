import { OPENING_COLORS } from "@shared/browserOpening";
import { COLOR_TOKENS } from "@shared/designTokens";
import { inLanguage } from "@shared/i18n/current";
import { SOURCE_LANGUAGE } from "@shared/i18n/languages";
import * as m from "@shared/i18n/messages.generated";

/**
 * The opening screen as the door's first answer carries it
 * (docs/browser-door.md, "The opening screen"): the first mate held still and
 * one line, whole with its styles before any script or file of the window
 * arrives. `src/web/openingScreen.ts` writes the words after.
 */

/** Edges of the first mate at rest: percent of the accent, opacity, path. */
const EDGES: readonly (readonly [number, number, string])[] = [
  [
    0,
    0.4,
    "M135.5 154.4L190.2 155.0M135.5 154.4L132.8 195.4M135.5 154.4L133.5 106.3M132.8 195.4L198.8 202.3M132.8 195.4L129.9 143.9M133.5 106.3L196.7 99.9M133.5 106.3L129.9 143.9",
  ],
  [23, 0.4, "M135.5 154.4L101.5 156.0M132.8 195.4L88.6 215.9M133.5 106.3L91.8 87.6"],
  [13, 0.4, "M190.2 155.0L198.8 202.3M190.2 155.0L196.7 99.9M196.7 99.9L208.6 142.8"],
  [77, 0.5, "M190.2 155.0L173.2 157.0M198.8 202.3L180.8 231.4M196.7 99.9L178.8 73.8"],
  [13, 0.5, "M198.8 202.3L208.6 142.8"],
  [0, 0.5, "M129.9 143.9L208.6 142.8"],
  [23, 0.5, "M129.9 143.9L72.1 140.4"],
  [77, 0.6, "M208.6 142.8L191.7 137.3"],
  [100, 0.5, "M101.5 156.0L173.2 157.0"],
  [87, 0.5, "M101.5 156.0L88.6 215.9M101.5 156.0L91.8 87.6"],
  [
    100,
    0.6,
    "M173.2 157.0L180.8 231.4M173.2 157.0L178.8 73.8M88.6 215.9L180.8 231.4M91.8 87.6L178.8 73.8M178.8 73.8L191.7 137.3",
  ],
  [87, 0.6, "M88.6 215.9L72.1 140.4M91.8 87.6L72.1 140.4"],
  [100, 0.7, "M180.8 231.4L191.7 137.3M72.1 140.4L191.7 137.3"],
];

/** Its corners: percent of the accent, center, radius. */
const CORNERS: readonly (readonly [number, number, number, number])[] = [
  [35, 135.5, 154.4, 2.3],
  [35, 190.2, 155.0, 2.4],
  [35, 132.8, 195.4, 2.3],
  [35, 198.8, 202.3, 2.4],
  [35, 133.5, 106.3, 2.3],
  [35, 196.7, 99.9, 2.4],
  [35, 129.9, 143.9, 2.3],
  [35, 208.6, 142.8, 2.4],
  [81, 101.5, 156.0, 2.9],
  [100, 173.2, 157.0, 3.0],
  [81, 88.6, 215.9, 2.9],
  [100, 180.8, 231.4, 3.0],
  [81, 91.8, 87.6, 2.9],
  [100, 178.8, 73.8, 3.0],
  [81, 72.1, 140.4, 2.9],
  [100, 191.7, 137.3, 3.0],
];

const shade = (accent: number) => `color-mix(in srgb,var(--accent) ${accent}%,var(--fg-3))`;

const FIRST_MATE = `<svg viewBox="0 0 300 300" aria-hidden="true" fill="none" stroke-width="1.4">${EDGES.map(
  ([accent, opacity, path]) =>
    `<path d="${path}" style="stroke:${shade(accent)}" stroke-opacity="${opacity}"/>`,
).join("")}${CORNERS.map(
  ([accent, x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" style="fill:${shade(accent)}"/>`,
).join("")}</svg>`;

const DARK = COLOR_TOKENS.filter(({ name }) => (OPENING_COLORS as readonly string[]).includes(name))
  .map(({ name, dark }) => `${name}:${dark};`)
  .join("");

/**
 * The screen draws with the design tokens' own names, set here to the dark
 * theme and, in a browser that opened the window before, to the colors it had
 * last. For its first second it waits for its script, which sets those before
 * the first paint; a script later than that finds the screen already speaking.
 */
const STYLE = `
.inf-opening{${DARK}
position:fixed;inset:0;z-index:2000;box-sizing:border-box;overflow:auto;display:flex;flex-direction:column;align-items:center;
padding:max(16px,calc(40dvh - 150px)) 28px 24px;background:var(--bg-0);color:var(--fg-1);
font:400 14px/20px "Space Grotesk",system-ui,sans-serif;text-align:center;animation:opening-late 1ms 1s backwards}
html[data-opening] .inf-opening{animation:none}
@keyframes opening-late{from{visibility:hidden}}
.inf-opening [hidden]{display:none!important}
.inf-opening svg{flex:none;width:300px;height:300px;max-width:100%}
.inf-opening[data-still] svg{opacity:.55}
.inf-opening-say,.inf-opening-said{display:flex;flex-direction:column;align-items:center;gap:12px}
.inf-opening-say{margin-top:-12px}
.inf-opening p{margin:0;max-width:340px;text-wrap:pretty}
.inf-opening-line{display:flex;align-items:center;justify-content:center;gap:8px;font-variant-numeric:tabular-nums}
.inf-opening-dot{flex:none;box-sizing:border-box;width:8px;height:8px;border-radius:50%;border:1.5px solid var(--accent)}
.inf-opening[data-still] .inf-opening-dot{border:0;background:var(--warn)}
.inf-opening[data-last] .inf-opening-dot{display:none}
.inf-opening-bar{width:220px;height:3px;border-radius:2px;background:color-mix(in srgb,var(--fg-3) 30%,transparent);overflow:hidden}
.inf-opening-bar span{display:block;width:0;height:100%;background:var(--accent)}
.inf-opening .inf-opening-why{max-width:290px;color:var(--fg-2)}
.inf-opening .inf-opening-note{color:var(--fg-3);font-size:12.5px;line-height:18px}
.inf-opening button{height:44px;padding:0 20px;border:0;border-radius:10px;background:var(--accent);color:var(--on-accent);font:inherit;font-weight:500;cursor:pointer}
.inf-opening :focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.inf-opening form,.inf-opening label{display:flex;flex-direction:column;gap:12px;max-width:340px}
.inf-opening form button{align-self:center}
.inf-opening form [role=alert]{color:var(--warn)}
.inf-opening input{box-sizing:border-box;min-height:44px;padding:10px;border:1px solid var(--fg-3);border-radius:10px;background:var(--bg-3);color:var(--fg-1);font:inherit;font-size:16px}
@media (max-height:560px){.inf-opening{padding-top:16px}.inf-opening svg{width:150px;height:150px}.inf-opening-say{margin-top:0}}
`;

export const OPENING_STYLE = `<style data-opening-style>${STYLE}</style>`;

const escaped = (words: string) =>
  words.replace(/[&<>"']/g, (letter) => `&#${letter.charCodeAt(0)};`);

/**
 * The screen, saying it reaches the computer, as it does until its script
 * knows more. Safari's Tab passes a button by unless it names its own tab stop.
 */
export function openingMarkup(): string {
  const line = inLanguage(SOURCE_LANGUAGE, () => m.devicesBrowserOpeningReaching());
  return `<main class="inf-opening" data-opening-screen>${FIRST_MATE}
      <div class="inf-opening-say" data-opening-part="words">
        <div class="inf-opening-said" role="status">
          <p class="inf-opening-line"><span class="inf-opening-dot" aria-hidden="true"></span><span data-opening-part="line">${escaped(line)}</span></p>
          <p class="inf-opening-why" data-opening-part="why" hidden></p>
        </div>
        <div class="inf-opening-bar" data-opening-part="bar" aria-hidden="true" hidden><span></span></div>
        <button type="button" tabindex="0" data-opening-part="again" hidden></button>
        <p class="inf-opening-note" data-opening-part="note" hidden></p>
      </div>
      <div data-opening-part="form"></div>
    </main>`;
}
