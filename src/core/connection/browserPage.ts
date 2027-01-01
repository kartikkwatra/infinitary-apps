import { BROWSER_FRAME_PATH } from "@shared/browserFrames";
import { admitSwipes } from "@shared/browserSwipes";
import { type BrowserPageFacts, browserPageFactsSchema } from "@shared/browsers";
import { APP_FRAME_SCHEME, APP_MODEL_SCHEME, PRODUCTION_CSP } from "@shared/csp";
import { BROWSER_COPY_BRIDGE } from "./browserCopy";
import { OPENING_STYLE, openingMarkup } from "./openingPage";

/**
 * The window's built page, read once: the module script and style sheets it
 * loads, and the scripts those import at once, which the page asks for
 * beforehand.
 */
export type PageEntry = { scripts: string[]; imports: string[]; styles: string[] };

const SCRIPT = /<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"[^>]*>/g;
const IMPORT = /<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"]+)"[^>]*>/g;
const STYLE = /<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"[^>]*>/g;

/** Where a built file sits under the door's root, from the page's own relative name. */
function rooted(path: string): string | null {
  const bare = path.replace(/^\.\//, "").replace(/^\//, "");
  // Only the build's own files: never another origin, never a step out of its folder.
  if (!/^[A-Za-z0-9_./-]+$/.test(bare) || bare.split("/").includes("..")) return null;
  return `/${bare}`;
}

/** Reads the built `index.html` for what it loads. */
export function pageEntryOf(html: string): PageEntry {
  const scripts = [...html.matchAll(SCRIPT)].flatMap((match) => rooted(match[1] ?? "") ?? []);
  const styles = [...html.matchAll(STYLE)].flatMap((match) => rooted(match[1] ?? "") ?? []);
  const imports = [...html.matchAll(IMPORT)].flatMap((match) => rooted(match[1] ?? "") ?? []);
  if (scripts.length === 0) throw new Error("the window's page names no module script");
  return { scripts, imports, styles };
}

/** Every file the page loads before the window can draw, by its name in the copy, which its opening screen counts. */
export function filesOf(entry: PageEntry): string[] {
  return [`/${BROWSER_COPY_BRIDGE}`, ...entry.imports, ...entry.scripts, ...entry.styles];
}

/**
 * The page's policy: the window's own (docs/architecture.md section 4), with
 * the frame scheme's sources at the door's frame paths, since a browser
 * cannot load the scheme (docs/browser-door.md, "Frames"); the socket's address named, which
 * Safari does not read into 'self'; the manifest a Home Screen reads; the voice model's scheme gone; and no
 * other page may frame it, give it a base or take a form from it.
 */
export function browserPageCsp(origin: string): string {
  const socket = origin.replace(/^http/, "ws");
  // The desktop's frame scheme is the door's frame paths here, which answer a paired browser's key alone.
  const frames = `${origin}${BROWSER_FRAME_PATH}`;
  // i18n-exempt: the page's Content-Security-Policy, which no person reads
  return `${admitSwipes(PRODUCTION_CSP)
    .replace(`connect-src 'self' ${APP_MODEL_SCHEME}:`, `connect-src 'self' ${socket}`)
    .replace(`media-src 'self' ${APP_FRAME_SCHEME}://media`, `media-src 'self' ${frames}`)
    .replaceAll(
      ` ${APP_FRAME_SCHEME}:`,
      ` ${frames}`,
    )}; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
}

/**
 * The door's page: the opening screen, and the bridge, which pairs or proves this browser and
 * connects before it loads the window's own scripts, named in a data block
 * no policy runs. The page asks for those files beforehand, so they travel
 * together, and none of them runs until the bridge loads it. The window's
 * facts the bridge says in its hello come with it, from this home's own build.
 *
 * `base` is where the door serves the copy the browser keeps
 * (`browserCopy.ts`), `/app/<id>`. The opening screen's script is named before
 * every other file, so a slow connection brings it first.
 */
export function browserPage(
  read: PageEntry,
  base: string,
  origin: string,
  facts: Omit<BrowserPageFacts, "scripts" | "styles" | "origin">,
): { html: string; csp: string } {
  const kept = (paths: string[]) => paths.map((path) => `${base}${path}`);
  const scripts = kept(read.scripts);
  const styles = kept(read.styles);
  const files = facts.files.map(({ path, bytes }) => ({ path: `${base}${path}`, bytes }));
  const data = browserPageFactsSchema.parse({ ...facts, files, scripts, styles, origin });
  // As the bridge asks for them, with no `crossorigin`: a differing request would load a file twice.
  const ahead = [
    ...[...scripts, ...kept(read.imports)].map(
      (path) => `<link rel="modulepreload" href="${path}" />`,
    ),
    ...styles.map((path) => `<link rel="preload" as="style" href="${path}" />`),
  ].join("\n    ");
  // `<` is written as its escape, so nothing in the facts closes the block.
  const json = JSON.stringify(data).replaceAll("<", "\\u003c");
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="referrer" content="no-referrer" />
    <title>Infinitary</title>
    <meta name="color-scheme" content="dark light" />
    <link rel="manifest" href="/web/app.webmanifest" />
    <link rel="apple-touch-icon" href="/web/icon-apple.png" />
    <script type="application/json" id="inf-browser-page">${json}</script>
    ${OPENING_STYLE}
  </head>
  <body>
    <div id="root"></div>
    ${openingMarkup()}
    <script src="/web/opening.js"></script>
    <script type="module" src="${base}/${BROWSER_COPY_BRIDGE}"></script>
    ${ahead}
  </body>
</html>
`;
  return { html, csp: browserPageCsp(origin) };
}
