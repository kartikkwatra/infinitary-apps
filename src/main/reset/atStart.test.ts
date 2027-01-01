import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { askedResetMark, writeResetMark } from "@core/reset/mark";
import { homeSecretRunsDir, workSecretRunsDir } from "@core/secrets/runFolder";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { finishResetAtStart } from "./atStart";

vi.mock("electron", () => ({ app: {} }));
vi.mock("@core/platform", async (original) => ({
  ...(await original<typeof import("@core/platform")>()),
  hostPlatform: () => "darwin",
}));
afterEach(() => vi.unstubAllEnvs());

// Intent: docs/reset.md, "At the next start": a reset deletes all the app
// saved. A Mac keeps its Secrets runs outside the data folder (outside issue
// #2307), so deleting that folder alone would leave them.
it.skipIf(process.platform === "win32")(
  "a reset deletes the Secrets runs a Mac keeps outside the data folder",
  async () => {
    const home = scratchDir("reset-secret-runs-");
    vi.stubEnv("HOME", home);
    const dataDir = join(home, "Library", "Application Support", "infinitary");
    const runs = [homeSecretRunsDir(dataDir), workSecretRunsDir(join(dataDir, "work"))];
    for (const folder of [dataDir, ...runs]) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "saved.txt"), "saved\n");
    }
    expect(runs.filter((folder) => folder.startsWith(dataDir))).toEqual([]);
    writeResetMark(dataDir, askedResetMark([]));
    const choice = { kind: "isolated", dir: dataDir } as never;
    expect(await finishResetAtStart({ choice, dataDir })).toEqual({ kind: "done", left: [] });
    expect([dataDir, ...runs].filter(existsSync)).toEqual([]);
  },
);
