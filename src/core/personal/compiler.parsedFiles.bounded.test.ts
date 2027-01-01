import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { compilePersonalModule, type ParsedFiles } from "./compiler";

const PANEL_TEXTS = [
  'import { word } from "./lib";\nexport default () => word;',
  'import { word } from "./lib";\nimport { useState } from "react";\nexport default () => useState(word);',
  "export default () => {",
];
const LIB_TEXTS = [
  null,
  'export const word = "one";',
  'import { deep } from "./deep";\nexport const word = deep;',
];
const INDEX_TEXTS = [null, 'export const word = "index";'];

type Version = { name: string; dir: string };

const root = realpathSync(scratchDir("infinitary-kept-files-"));
const versions: Version[] = PANEL_TEXTS.flatMap((panel, p) =>
  LIB_TEXTS.flatMap((lib, l) =>
    INDEX_TEXTS.map((index, i) => {
      const name = `panel ${p}, lib ${l}, index ${i}`;
      const dir = join(root, `${p}${l}${i}`, "clock");
      mkdirSync(join(dir, "lib"), { recursive: true });
      writeFileSync(join(dir, "panel.tsx"), panel);
      writeFileSync(join(dir, "deep.ts"), 'export const deep = "deep";');
      if (lib !== null) writeFileSync(join(dir, "lib.ts"), lib);
      if (index !== null) writeFileSync(join(dir, "lib", "index.ts"), index);
      return { name, dir };
    }),
  ),
);

let caches = 0;

async function answer(version: Version, kept?: ParsedFiles): Promise<string> {
  const cacheRoot = join(root, "cache", String(caches++));
  try {
    const { hash, outputDir } = await compilePersonalModule({
      extensionId: "clock",
      extensionDir: version.dir,
      kind: "panel",
      cacheRoot,
      parsed: kept,
    });
    const files = readdirSync(outputDir, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".mjs"))
      .sort()
      .map((file) => [file, readFileSync(join(outputDir, file), "utf8")]);
    return JSON.stringify({ hash, files });
  } catch (error) {
    return `refused: ${(error as Error).message}`;
  }
}

// Intent: https://github.com/infinitary-labs/infinitary-apps/issues/2705
describe("a panel compiled with the files parsed for its earlier versions", () => {
  const fromNothing = new Map<Version, string>();
  beforeAll(async () => {
    for (const version of versions) fromNothing.set(version, await answer(version));
  });

  it("answers as a compile from nothing does, in every order of three versions", async () => {
    const distinct = [...new Set(fromNothing.values())];
    const refusals = distinct.filter((each) => each.startsWith("refused: "));
    expect({ builds: distinct.length - refusals.length, refusals: refusals.length }).toEqual({
      builds: 6,
      refusals: 2,
    });
    const states = new Map<string, { kept: ParsedFiles; orders: string[] }>();
    for (const first of versions) {
      const afterFirst: ParsedFiles = new Map();
      await answer(first, afterFirst);
      for (const second of versions) {
        const kept: ParsedFiles = new Map(afterFirst);
        await answer(second, kept);
        const key = JSON.stringify([...kept].sort());
        const state = states.get(key) ?? { kept, orders: [] };
        states.set(key, state);
        state.orders.push(`${first.name} -> ${second.name}`);
      }
    }
    expect([...states.values()].flatMap((state) => state.orders)).toHaveLength(18 * 18);
    for (const { kept, orders } of states.values()) {
      for (const third of versions) {
        expect(await answer(third, new Map(kept)), `${orders[0]} -> ${third.name}`).toBe(
          fromNothing.get(third),
        );
      }
    }
  });
});
