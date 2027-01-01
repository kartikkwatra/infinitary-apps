import { beforeAll, describe, expect, it } from "vitest";
import packageJson from "../../package.json";
import { bundleForElectron } from "../../tests/helpers/electronBundle";
import { scratchDir } from "../../tests/helpers/scratchDirs";

/**
 * Issue #2693: in the app's Electron on Windows, Node's `rmSync` takes a
 * junction for the folder it leads to. A reset emptied a project folder
 * outside the data folder, which docs/reset.md ("Your projects") promises
 * keeps every file, and no changed personal set landed
 * (docs/personal-resources.md, "One set, kept on each computer"). Plain Node
 * does not do this, so each case runs inside the Electron the app ships.
 */
describe.runIf(process.platform === "win32")("deleting past links in the app's Electron", () => {
  let inElectron: Awaited<ReturnType<typeof bundleForElectron>>;

  beforeAll(async () => {
    inElectron = await bundleForElectron("tests/helpers/linkDeleteProcess.ts");
  }, 60_000);

  function run(what: string): unknown {
    const ran = inElectron(what, scratchDir("infinitary-link-delete-"));
    expect(ran.status, ran.stderr).toBe(0);
    const { electron, answer } = JSON.parse(ran.stdout);
    expect(electron).toBe(packageJson.devDependencies.electron);
    return answer;
  }

  const PROJECT = [".git/HEAD", "notes.txt", "src/work.txt"];
  const SET = [".claude/skills/rivets/SKILL.md", "AGENTS.md"];

  it("a finished reset leaves every file of a project its folders only link to", () => {
    expect(run("reset")).toEqual({
      finish: "done",
      left: ["my-other-project", "my-project"],
      adopted: PROJECT,
      linkedInOlder: PROJECT,
    });
  }, 60_000);

  it("every changed personal set lands whole and leaves nothing of the one before", () => {
    expect(run("personal-changes")).toEqual([
      { held: true, files: SET, rule: "one", leftOver: 0 },
      { held: true, files: SET, rule: "two", leftOver: 0 },
      { held: true, files: SET, rule: "three", leftOver: 0 },
    ]);
  }, 60_000);

  it("a set lands whole past links earlier failed sends left pointing at it", () => {
    expect(run("personal-left-overs")).toEqual([
      { held: true, files: SET, rule: "two", leftOver: 0 },
      { held: true, files: SET, rule: "three", leftOver: 0 },
    ]);
  }, 60_000);

  // Bounded: a junction at the top and one, two and three folders deep, to
  // five kinds of target, alone, beside files and beside read-only ones, which
  // that rmSync refuses (issue #2801).
  it("a delete takes every link and file, read-only ones too, and nothing they lead to", () => {
    expect(run("every-link")).toEqual({ cases: 60, wrong: [] });
  }, 60_000);
});
