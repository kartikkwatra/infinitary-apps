import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildFrameLib } from "../scripts/frame-lib";
import { scratchDir } from "./helpers/scratchDirs";

vi.setConfig({ testTimeout: 10_000 });

/** The output files that call a JSX function, with the calls each makes to React's development-only one. */
function devJsxCalls(dir: string): Record<string, number> {
  const calls: Record<string, number> = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".mjs")) continue;
    const path = join(entry.parentPath, entry.name);
    const found = readFileSync(path, "utf8").match(/\bjsxDEV\)?\(/g)?.length ?? 0;
    if (found) calls[path.slice(dir.length + 1)] = found;
  }
  return calls;
}

describe("the frame realm's library", () => {
  // The captain's ask on INF-5635's plan: fix pnpm dev, whose panels threw
  // "jsxDEV is not a function". electron-vite dev sets NODE_ENV=development
  // before the main build builds the library, which carries React's
  // production runtime, where jsxDEV is undefined.
  it("compiles production JSX calls when built under pnpm dev's NODE_ENV", async () => {
    const out = scratchDir("infinitary-frame-lib-");
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      await buildFrameLib(join(import.meta.dirname, ".."), out);
    } finally {
      if (before === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = before;
    }
    expect(readdirSync(out)).toContain("boot.mjs");
    expect(devJsxCalls(out)).toEqual({});
  });
});

describe("the frame realm's library in plain ASCII", () => {
  // INF-15586: each panel frame holds the lib's scripts, and a script with one
  // letter past ASCII is held at two bytes a letter.
  it("writes every script in ASCII, words included, pinned as written", async () => {
    const out = scratchDir("infinitary-frame-lib-ascii-");
    const pins = await buildFrameLib(join(import.meta.dirname, ".."), out);

    const wide: string[] = [];
    let words = "";
    for (const entry of readdirSync(out, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.[cm]?js$/.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      const text = readFileSync(path, "utf8");
      if (/[\u{80}-\u{10ffff}]/u.test(text)) wide.push(path.slice(out.length + 1));
      words += text.replace(/\\u([0-9a-f]{4})/g, (_, unit) =>
        String.fromCharCode(Number.parseInt(unit, 16)),
      );
    }
    expect(wide).toEqual([]);
    // A put-off step's status, which the library words itself: no other message holds its Japanese words.
    const japanese = JSON.parse(
      readFileSync(join(import.meta.dirname, "../src/shared/i18n/messages/ja/task.json"), "utf8"),
    ) as Record<string, string>;
    expect(words).toContain(japanese.taskStatusStepPutOff);

    const files = Object.keys(pins);
    expect(files).toEqual(expect.arrayContaining(["boot.mjs", "ui.mjs", "viewer/view.mjs"]));
    expect(files.some((file) => file.startsWith("builtin/"))).toBe(true);
    for (const [file, pin] of Object.entries(pins)) {
      const bytes = readFileSync(join(out, file));
      expect(`sha256-${createHash("sha256").update(bytes).digest("base64")}`, file).toBe(pin);
    }
  });
});
