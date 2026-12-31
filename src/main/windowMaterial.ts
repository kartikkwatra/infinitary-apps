import { shippedTokens, shownTheme, themeOf } from "@shared/colorThemes";
import type { Appearance } from "@shared/preferences";
import { type WindowMaterialKind, windowMaterialArgument } from "@shared/windowMaterial";
import type { BrowserWindow } from "electron";
import type { PreferenceSource } from "./windowSize";

/**
 * What the main window is made of (docs/translucent-window.md): on macOS a
 * shown window uses under-window vibrancy, with no backing color of its own - the
 * renderer paints `--material-tint` over it, and has it taken away while it
 * covers the window whole (`setWindowSolid`). Every other window keeps the
 * opaque void and the renderer paints `--bg-0`: other platforms have no
 * such material, and the hidden windows the e2e runs use stay opaque so
 * their pixel probes read the same frames they always did.
 */
export type WindowMaterial =
  | { kind: "opaque"; backgroundColor: "#05070d" }
  | {
      kind: "translucent";
      backgroundColor: "#00000000";
      vibrancy: "under-window";
      visualEffectState: "active";
    };

export const OPAQUE_VOID = "#05070d";

export function mainWindowMaterial(input: {
  platform: NodeJS.Platform;
  hidden: boolean;
}): WindowMaterial {
  if (input.platform === "darwin" && !input.hidden) {
    return {
      kind: "translucent",
      backgroundColor: "#00000000",
      vibrancy: "under-window",
      visualEffectState: "active",
    };
  }
  return { kind: "opaque", backgroundColor: OPAQUE_VOID };
}

/** The BrowserWindow options a material asks for, and the argument that tells the page. */
export function windowMaterialOptions(material: WindowMaterial): {
  backgroundColor: string;
  vibrancy?: "under-window";
  visualEffectState?: "active";
  additionalArguments: string[];
} {
  const kind: WindowMaterialKind = material.kind;
  const additionalArguments = [windowMaterialArgument(kind)];
  return material.kind === "translucent"
    ? {
        backgroundColor: material.backgroundColor,
        vibrancy: material.vibrancy,
        visualEffectState: material.visualEffectState,
        additionalArguments,
      }
    : { backgroundColor: material.backgroundColor, additionalArguments };
}

/** The page's own opaque background under this look, `--bg-0`. */
function solidBackground(appearance: Appearance): string {
  const { colorTheme, theme, ownColorThemes: own } = appearance;
  const tokens = themeOf(shownTheme(colorTheme, theme, own), own)?.tokens ?? shippedTokens(theme);
  return tokens["--bg-0"] ?? OPAQUE_VOID;
}

type MaterialWindow = Pick<BrowserWindow, "setVibrancy" | "setBackgroundColor" | "once"> & {
  webContents: { on: (event: "did-navigate", listener: () => void) => unknown };
};

const switches = new WeakMap<object, (solid: boolean) => void>();

/**
 * Lets a see-through window's page turn it truly solid and back
 * (docs/translucent-window.md, "Truly solid"). Only the page knows when it
 * covers the window, so it asks (src/renderer/src/app/windowSolid.ts).
 */
export function followWindowMaterial(
  win: MaterialWindow,
  preferences: Pick<PreferenceSource, "get" | "subscribe">,
): void {
  let solid = false;
  // What a resize shows before the page draws there, so it follows the theme.
  const paintBacking = () => win.setBackgroundColor(solidBackground(preferences.get().appearance));
  const turn = (next: boolean) => {
    if (next === solid) return;
    solid = next;
    if (solid) {
      win.setVibrancy(null);
      paintBacking();
    } else {
      win.setBackgroundColor("#00000000");
      win.setVibrancy("under-window");
    }
  };
  switches.set(win, turn);
  // A page that starts over takes its window for see-through.
  win.webContents.on("did-navigate", () => turn(false));
  const unsubscribe = preferences.subscribe(() => {
    if (solid) paintBacking();
  });
  win.once("closed", unsubscribe);
}

/** Does nothing for a window that was never see-through. */
export function setWindowSolid(win: object, solid: boolean): void {
  switches.get(win)?.(solid);
}
