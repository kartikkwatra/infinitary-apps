import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeBrowserCopy } from "../../scripts/browser-copy";
import type { BrowserDoorFiles } from "../../src/core/connection/browserDoor";

const FONT = "src/renderer/src/design/assets/fonts/spacegrotesk-vietnamese.woff2";

/** What a build's files say, each replaced by a test that changes one. */
export type DoorBuildText = { index: string; styles: string; sheet: string; bridge: string };

const TEXT: DoorBuildText = {
  index: `import { berthsFor, HarbourCard } from "./styles-Dk7.js";
/* The window's entry. */
export function drawFirstCard(harbour) {
  const freeBerths = berthsFor(harbour);
  if (freeBerths.length === 0) throw new Error("no berth is free");
  return HarbourCard.type(freeBerths);
}
export const german = () => import("./de.generated-Ab3.js");
`,
  styles: `export function berthsFor(harbour) {
  // Each berth by its number.
  return harbour.berths.filter((berth) => berth.free).map((berth) => berth.number);
}
const memo = (type) => ({ type });
export const HarbourCard = memo(function HarbourCard2(berths) {
  if (berths.length === 0) throw new Error("no berth is free");
  return berths.join(", ");
});
`,
  sheet: `@font-face {
  font-family: "Space Grotesk";
  src: url(./spacegrotesk-vietnamese-Zl6.woff2) format("woff2");
}
.card {
  margin: 0px;
  color: #ffffff;
}
`,
  bridge: 'const page="inf-browser-page";document.getElementById(page);\n',
};

/**
 * The files a browser door serves, in the shape the build writes them: the
 * window's page as electron-vite writes it, with a second script it imports,
 * a language, a style sheet and a real typeface, the page's entry and
 * worker, and the packed copy the build's own step makes of them.
 */
export async function writeDoorBuild(
  root: string,
  text: Partial<DoorBuildText> = {},
): Promise<BrowserDoorFiles> {
  const said = { ...TEXT, ...text };
  const files = {
    renderer: join(root, "renderer"),
    web: join(root, "web"),
    copy: join(root, "browser"),
  };
  const assets = join(files.renderer, "assets");
  mkdirSync(assets, { recursive: true });
  mkdirSync(files.web, { recursive: true });
  writeFileSync(
    join(files.renderer, "index.html"),
    '<!doctype html><html><head><script type="module" crossorigin src="./assets/index-Bx1.js"></script><link rel="modulepreload" crossorigin href="./assets/styles-Dk7.js"><link rel="stylesheet" crossorigin href="./assets/index-Cq2.css"></head><body><div id="root"></div></body></html>',
  );
  writeFileSync(join(assets, "index-Bx1.js"), said.index);
  writeFileSync(join(assets, "styles-Dk7.js"), said.styles);
  writeFileSync(join(assets, "de.generated-Ab3.js"), 'export const free = "Frei für heute";\n');
  writeFileSync(join(assets, "index-Cq2.css"), said.sheet);
  copyFileSync(join(__dirname, "../..", FONT), join(assets, "spacegrotesk-vietnamese-Zl6.woff2"));
  writeFileSync(join(files.web, "bridge.js"), said.bridge);
  writeFileSync(join(files.web, "notifications.js"), "/* the page's worker */\n");
  writeFileSync(join(files.web, "app.webmanifest"), '{ "name": "Infinitary" }\n');
  await writeBrowserCopy(files);
  return files;
}
