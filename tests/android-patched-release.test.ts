import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * The fork's own Android release (docs/android/patched-releases.md): the
 * version it gives a build, run in bash as a runner runs it, and the order of
 * its steps, since a hosted runner alone can build the app.
 */

type Step = { id?: string; uses?: string; run?: string };
const workflow = loadYamlFile(".github/workflows/android-patched-release.yml") as {
  env: { STABLE_VERSION: string; STABLE_CODE: number };
  jobs: { release: { steps: Step[] } };
};
const { steps } = workflow.jobs.release;

function number(build: string, ref = "refs/heads/main") {
  const output = join(scratchDir("infinitary-patched-release-"), "output");
  const ran = spawnSync("bash", ["-c", steps.find(({ id }) => id === "version")?.run ?? "false"], {
    env: {
      PATH: process.env.PATH,
      STABLE_VERSION: workflow.env.STABLE_VERSION,
      STABLE_CODE: String(workflow.env.STABLE_CODE),
      BUILD: build,
      GITHUB_REF: ref,
      GITHUB_OUTPUT: output,
    },
    encoding: "utf8",
  });
  return ran.status === 0 ? readFileSync(output, "utf8").trim().split("\n") : ran.stderr.trim();
}

it("numbers a build after the stable release it is based on, above every earlier build", () => {
  const { STABLE_VERSION: version, STABLE_CODE: code } = workflow.env;
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  expect(code).toBe(major * 1_000_000 + minor * 1000 + patch);
  expect(number("1")).toEqual([`name=${version}.1`, `code=${code}001`]);
  expect(number("08")).toEqual([`name=${version}.8`, `code=${code}008`]);
});

it("refuses a branch other than main and a number that is no build", () => {
  expect(number("1", "refs/heads/topic")).toContain("Publish from main only");
  for (const build of ["", "0", "1000", "1.2", "-1"])
    expect(number(build), build).toContain("The build number must be");
});

it("writes the phone's generated files before Gradle reads them", () => {
  const at = (found: (step: Step) => boolean) => steps.findIndex(found);
  const written = at(({ uses }) => uses === "./.github/actions/phone-files");
  expect(written).toBeGreaterThan(at(({ uses }) => uses?.startsWith("actions/checkout@") ?? false));
  expect(written).toBeLessThan(at(({ run }) => run?.includes("./gradlew") ?? false));
});
