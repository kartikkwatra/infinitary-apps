import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * INF-23271's approved plan: a listing request sends exactly the reviewed files of the capture run it names. This runs
 * android-release.yml's own listing steps in bash, from clearing the checkout's listing to the publisher's call, over a
 * checkout that holds a newer title, a file and a picture the capture lacks. The download is played by writing files
 * into its folder, since actions/download-artifact adds files and removes none.
 */

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  "working-directory"?: string;
  with?: Record<string, string>;
};

it("hands the publisher exactly the capture's files, never the checkout's", () => {
  const { jobs } = loadYamlFile(".github/workflows/android-release.yml") as {
    jobs: Record<string, { steps?: Step[] }>;
  };
  const steps = jobs.listing?.steps ?? [];
  const root = scratchDir("infinitary-play-listing-job-");
  const put = (path: string, words: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), words);
  };
  const committed = "packaging/play-store/listings/en-US";
  put(`${committed}/title.txt`, "main's newer title");
  put(`${committed}/video-url.txt`, "main's own file");
  put(`${committed}/graphics/phone-screenshots/9.png`, "main's own picture");
  put("android/app/src/main/play/listings/fr-FR/title.txt", "an earlier listing");
  put("android/gradlew", "exit 0\n");
  const checkedOut = steps.findLastIndex((step) => step.uses?.startsWith("actions/checkout@"));
  const publish = steps.findIndex((step) => step.run?.includes(":app:publishListing"));
  let downloads = 0;
  for (const step of steps.slice(checkedOut + 1, publish + 1)) {
    if (step.uses?.startsWith("actions/download-artifact@")) {
      downloads++;
      const folder = `${step.with?.path}/en-US`;
      put(`${folder}/title.txt`, "the reviewed title");
      put(`${folder}/graphics/phone-screenshots/1.png`, "the reviewed picture");
      put(`${folder}/graphics/phone-screenshots/1.txt`, "its caption for the review");
      put(`${folder}/graphics/foldable-screenshots/1.png`, "a picture Play's API has no slot for");
    }
    // The script's own commands and Gradle's retry settings touch no listing file.
    if (!step.run || /android-release\.ts|GRADLE_USER_HOME/.test(step.run)) continue;
    const command = step.run.replace("./gradlew", "sh ./gradlew");
    const ran = spawnSync("bash", ["-e", "-o", "pipefail", "-c", command], {
      cwd: join(root, step["working-directory"] ?? "."),
      encoding: "utf8",
    });
    expect(ran.status, `${step.name}: ${ran.stderr}`).toBe(0);
  }
  expect(downloads).toBe(1);
  const published = join(root, "android/app/src/main/play/listings");
  const files = readdirSync(published, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(published.length + 1));
  expect(files.sort()).toEqual(["en-US/graphics/phone-screenshots/1.png", "en-US/title.txt"]);
  expect(readFileSync(join(published, "en-US/title.txt"), "utf8")).toBe("the reviewed title");
});
