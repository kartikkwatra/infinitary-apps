import { beforeAll, describe, expect, it } from "vitest";
import packageJson from "../../../package.json";
import { bundleForElectron } from "../../../tests/helpers/electronBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

/**
 * Issue #2801: a pack Git wrote is read-only, Windows gives its staged copy
 * the same mark, and `rmSync` in the app's Electron refuses it there. Each
 * retry left one more copy, and the next start of the first mate failed on
 * them. Plain Node removes such a file, so each case runs inside the Electron
 * the app ships.
 */
describe.runIf(process.platform === "win32")("read-only files staged for a copy", () => {
  let inElectron: Awaited<ReturnType<typeof bundleForElectron>>;

  beforeAll(async () => {
    inElectron = await bundleForElectron("tests/helpers/standbyStagingProcess.ts");
  }, 60_000);

  function run(what: string): unknown {
    const ran = inElectron(what, scratchDir("infinitary-staged-read-only-"));
    expect(ran.status, ran.stderr).toBe(0);
    // The app's own code may print a line of its own before the answer.
    const { electron, answer } = JSON.parse(ran.stdout.trim().split("\n").at(-1) ?? "");
    expect(electron).toBe(packageJson.devDependencies.electron);
    return answer;
  }

  it("never stop a start, a copy, Stop keeping a copy or the quit, and none stays", () => {
    expect(run("keeping")).toEqual({
      afterStart: [],
      afterFullCopy: [],
      afterChange: [],
      afterStop: false,
      said: [],
    });
  }, 60_000);

  it("go at the next start with no computer named to keep a copy, and the record's own file stays", () => {
    expect(run("none-named")).toEqual({ left: false, mine: 10, readOnly: true, said: [] });
  }, 60_000);

  it("a staging folder Windows will not remove is said, never thrown", () => {
    expect(run("refused")).toEqual({ refusals: [1, 1, 1, 1], stayed: true });
  }, 60_000);

  it("cross in a move off this computer, and none stays", () => {
    expect(run("moving")).toEqual({ crossed: 5 * 1024 * 1024, staged: [] });
  }, 60_000);
});
