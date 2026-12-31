import type { Appearance, ShellPreferences } from "@shared/preferences";
import { DEFAULT_SHELL_PREFERENCES } from "@shared/preferences";
import { describe, expect, it } from "vitest";
import {
  followWindowMaterial,
  mainWindowMaterial,
  OPAQUE_VOID,
  setWindowSolid,
  windowMaterialOptions,
} from "./windowMaterial";

describe("mainWindowMaterial", () => {
  it("makes a shown macOS window the system material, lit while unfocused, and tells the page", () => {
    const material = mainWindowMaterial({ platform: "darwin", hidden: false });
    expect(material.kind).toBe("translucent");
    expect(windowMaterialOptions(material)).toEqual({
      backgroundColor: "#00000000",
      vibrancy: "under-window",
      visualEffectState: "active",
      additionalArguments: ["--fm-window-material=translucent"],
    });
  });

  it("keeps a hidden window opaque so pixel probes read the void", () => {
    const material = mainWindowMaterial({ platform: "darwin", hidden: true });
    expect(material.kind).toBe("opaque");
    expect(windowMaterialOptions(material)).toEqual({
      backgroundColor: OPAQUE_VOID,
      additionalArguments: ["--fm-window-material=opaque"],
    });
  });

  it("keeps every other platform opaque", () => {
    for (const platform of ["linux", "win32"] as const) {
      expect(mainWindowMaterial({ platform, hidden: false })).toEqual({
        kind: "opaque",
        backgroundColor: OPAQUE_VOID,
      });
    }
  });
});

// Intent: the captain's plan for Window wash at 100%: no vibrancy at all, over
// the same picture, and back in the running window (INF-21934's part 4).
describe("setWindowSolid", () => {
  /** A shown window as macOS keeps it: its material, and the color behind the page. */
  function shownWindow(look: Partial<Appearance> = {}) {
    let preferences: ShellPreferences = {
      ...DEFAULT_SHELL_PREFERENCES,
      appearance: { ...DEFAULT_SHELL_PREFERENCES.appearance, theme: "dark", ...look },
    };
    const is = { vibrancy: "under-window" as string | null, backgroundColor: "#00000000" };
    const followers = new Set<(value: ShellPreferences) => void>();
    const heard = new Map<string, () => void>();
    const win = {
      setVibrancy: (type: string | null) => {
        is.vibrancy = type;
      },
      setBackgroundColor: (color: string) => {
        is.backgroundColor = color;
      },
      once: (event: string, listener: () => void) => heard.set(event, listener),
      webContents: {
        on: (event: string, listener: () => void) => heard.set(event, listener),
      },
    };
    followWindowMaterial(win as unknown as Parameters<typeof followWindowMaterial>[0], {
      get: () => preferences,
      subscribe: (listener) => {
        followers.add(listener);
        return () => followers.delete(listener);
      },
    });
    return {
      win,
      is,
      followers,
      hear: (event: "did-navigate" | "closed") => heard.get(event)?.(),
      choose: (change: Partial<Appearance>) => {
        preferences = { ...preferences, appearance: { ...preferences.appearance, ...change } };
        for (const follow of followers) follow(preferences);
      },
    };
  }

  it("takes the material away over the page's own background, and puts it back", () => {
    const { win, is } = shownWindow();
    setWindowSolid(win, true);
    expect(is).toEqual({ vibrancy: null, backgroundColor: "#05070d" });
    setWindowSolid(win, false);
    expect(is).toEqual({ vibrancy: "under-window", backgroundColor: "#00000000" });
  });

  it("follows the theme while solid, and leaves a see-through window clear", () => {
    const { win, is, choose } = shownWindow();
    choose({ theme: "light" });
    expect(is.backgroundColor).toBe("#00000000");
    setWindowSolid(win, true);
    expect(is.backgroundColor).toBe("#eef1f7");
    choose({ theme: "dark" });
    expect(is).toEqual({ vibrancy: null, backgroundColor: "#05070d" });
  });

  // Intent: the picture at 100% never changes. The page draws plain Dark once a worn dark theme turns light.
  it("backs the page with a theme of one's own only while the page draws it", () => {
    const own = (background: string, text: string) => [
      {
        id: "own-harbor",
        name: "Harbor",
        colors: {
          background,
          text,
          accent: "#3fa7c4",
          hot: "#e08a3c",
          danger: "#d9534f",
          captain: "#8f7ae0",
        },
      },
    ];
    const { win, is, choose } = shownWindow({
      colorTheme: "own-harbor",
      ownColorThemes: own("#102030", "#e6eef5"),
    });
    setWindowSolid(win, true);
    expect(is.backgroundColor).toBe("#102030");
    choose({ ownColorThemes: own("#f4f1e8", "#23303a") });
    expect(is.backgroundColor).toBe("#05070d");
  });

  it("gives a page that starts over its see-through window back", () => {
    const { win, is, hear } = shownWindow();
    setWindowSolid(win, true);
    hear("did-navigate");
    expect(is).toEqual({ vibrancy: "under-window", backgroundColor: "#00000000" });
  });

  it("stops following the theme once closed", () => {
    const { followers, hear } = shownWindow();
    hear("closed");
    expect(followers.size).toBe(0);
  });
});
