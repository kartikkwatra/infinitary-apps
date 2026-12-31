import { createRequire } from "node:module";
import { basename, join } from "node:path";
import type TypeScript from "typescript";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  commitAll,
  disposeRuntimes,
  harness,
  PANEL,
} from "../../../tests/helpers/personalExtensionsHarness";
import { seedTask } from "../tasks/seedTask";
import { PersonalExtensions } from "./personalExtensions";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The compiler requires TypeScript at its first compile, so it gets this
// counting copy. TypeScript's own exports are getters nothing can redefine,
// which rules a spy out.
const require = createRequire(import.meta.url);
const typescript = require("typescript") as typeof TypeScript;
const entry = require.cache[require.resolve("typescript")] as NodeJS.Module;
let parsed: string[] = [];
Object.assign(entry, {
  exports: Object.create(typescript, {
    transpileModule: {
      value: (...[text, options]: Parameters<typeof TypeScript.transpileModule>) => {
        parsed.push(basename(options.fileName ?? ""));
        return typescript.transpileModule(text, options);
      },
    },
  }),
});
afterAll(() => {
  Object.assign(entry, { exports: typescript });
});
afterEach(disposeRuntimes);

async function parsedDuring(run: () => Promise<unknown>): Promise<string[]> {
  parsed = [];
  await run();
  return parsed.sort();
}

// Intent: https://github.com/infinitary-labs/infinitary-apps/issues/2705
describe("a rescan of the panels", () => {
  async function started() {
    const h = await harness();
    h.write("clock/manifest.json", JSON.stringify({ api: 2, title: "Clock" }));
    h.write("clock/panel.tsx", 'import { word } from "./word";\nexport default () => word;');
    h.write("clock/word.ts", 'export const word = "one";');
    h.write(
      "clock/server.ts",
      'import { word } from "./word";\nexport const actions = { word: () => word };',
    );
    h.write("notes/panel.tsx", PANEL);
    h.write("../plugins/added/manifest.json", JSON.stringify({ name: "Added", version: "1.0.0" }));
    h.write("../plugins/added/panel.tsx", PANEL);
    const service = await PersonalExtensions.start({
      ...h,
      watch: false,
      installed: {
        dir: join(h.workspaceDir, "..", "plugins"),
        cacheRoot: join(h.cacheRoot, "installed"),
        list: () => [{ id: "added", name: "Added", capabilities: {}, fromFolder: false }],
      },
    });
    commitAll(h.workspaceDir);
    expect(service.snapshot().extensions.map(({ id, error }) => [id, error])).toEqual([
      ["clock", null],
      ["notes", null],
      ["added", null],
    ]);
    return { ...h, service };
  }

  it("parses nothing when no panel changed, and a saved file once for the panel and once for its server", async () => {
    const { service, write } = await started();
    try {
      expect(await parsedDuring(() => service.refresh())).toEqual([]);
      write("clock/word.ts", 'export const word = "two";');
      expect(await parsedDuring(() => service.refresh())).toEqual(["word.ts", "word.ts"]);
      expect(await service.invoke("clock", "word", null)).toEqual({ ok: true, result: "two" });
    } finally {
      service.dispose();
    }
  });

  it("parses only the saved file when a crewmate starts building a panel", async () => {
    const { service, write, tasks } = await started();
    try {
      seedTask(tasks, { id: "t-a", title: "Change the clock", status: "running" });
      service.beginLiveTask("t-a");
      service.wrote("t-a", "clock/word.ts");
      write("clock/word.ts", 'export const word = "two";');
      expect(await parsedDuring(() => service.refresh())).toEqual(["word.ts", "word.ts"]);
      expect(service.snapshot().drafts?.map(({ id, error }) => [id, error])).toEqual([
        ["clock", null],
      ]);
    } finally {
      service.dispose();
    }
  });
});
