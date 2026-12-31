import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { launchClaudeCrew } from "../e2e/claudeCrew";
import type { LaunchedApp } from "../e2e/launch";
import { SPAWN_PROMPT_MARKER } from "../e2e/mockProvider";
import { promptInput } from "../e2e/prompt";
import { pressRow, recordBar, reportLine, taskKey } from "../e2e/rails";
import { pressKey, runFromSearch } from "../e2e/windowKeys";
import { cleanGitEnv } from "../helpers/gitHttpHost";
import {
  CLAUDE_INSIDE_COMMIT,
  CLAUDE_INSIDE_PAGE,
  CLAUDE_INSIDE_REPORT,
  CLAUDE_INSIDE_TITLE,
  claudeInsideCrew,
  reading,
} from "./containerCrew";
import { containers, mountCount, RUNTIME, runtimeEnv } from "./runtime";

/**
 * A Claude crewmate whose working copy is inside its container while its
 * client runs on the computer (docs/claude-client.md, "A working copy inside
 * its environment"). INF-18981's goal: "a journey with no mount in which a
 * Claude crewmate on a stand-in provider reads, edits and runs a command
 * inside, the edit returns as a commit, and no file on the computer changes".
 * The app, the runtime, git and the client are real: the client is the SDK's
 * own, so an update of the SDK runs this against the new client.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: cleanGitEnv() }).trim();

test("a Claude crewmate's own file and command tools work in a container that shares no folder", async () => {
  test.setTimeout(8 * 60_000);
  const before = containers();
  const answered: string[] = [];
  /** What the copy on the computer held before each of the crewmate's steps. */
  const here: string[] = [];
  let launched: LaunchedApp | undefined;
  try {
    launched = await launchClaudeCrew({
      scenarios: [
        claudeInsideCrew(answered, (folder) => {
          here.push(`${readdirSync(folder).sort()} ${git(folder, "rev-parse", "HEAD")}`);
        }),
      ],
      env: { ...runtimeEnv(), INFINITARY_WORKSPACE_INSIDE: "1" },
    });
    const { page } = launched;
    const repo = await page.evaluate(async (runsIn) => {
      const { repo } = await window.infinitary.repos.setup({ kind: "init", name: "website" });
      return window.infinitary.repos.configure(repo.id, { runsIn });
    }, RUNTIME);
    const base = git(repo.path, "rev-parse", "HEAD");
    const files = readdirSync(repo.path).sort();

    const input = promptInput(page);
    await expect(input).toBeEnabled({ timeout: 30_000 });
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CLAUDE_INSIDE_TITLE}`);
    await input.press("Enter");
    const key = await taskKey(page, CLAUDE_INSIDE_TITLE);
    const reported = reportLine(page, key).filter({ hasText: CLAUDE_INSIDE_REPORT });
    // A start the app refused says why here, where a report that never comes would not.
    const refusal = () =>
      page.evaluate(async (key) => {
        const { tasks } = await window.infinitary.tasks.board();
        return tasks.find((task) => task.key === key)?.startNotice?.reason ?? "no report yet";
      }, key);
    await expect
      .poll(async () => ((await reported.isVisible()) ? CLAUDE_INSIDE_REPORT : refusal()), {
        timeout: 4 * 60_000,
      })
      .toBe(CLAUDE_INSIDE_REPORT);

    await test.step("its calls ran in a container with no folder of this computer", () => {
      expect(
        containers()
          .filter((name) => !before.includes(name))
          .map(mountCount),
      ).toEqual([0]);
      const [first = "", read = "", edited = "", shell = ""] = answered;
      expect(reading(first, "os")).toBe(RUNTIME === "tart-macos" ? "Darwin" : "Linux");
      expect(read).toContain("<p>Draft</p>");
      expect(edited).toContain("has been updated successfully");
      expect(reading(shell, "page")).toBe(CLAUDE_INSIDE_PAGE.trim());
    });

    await test.step("nothing on the computer changed until the app fetched the commit", () => {
      // Before the read, the edit, the commit and the report.
      expect(here.slice(0, 4)).toEqual(
        Array(4).fill(`${[".git", ...files.filter((name) => name !== ".git")].sort()} ${base}`),
      );
    });

    await test.step("its edit is a commit on the task's base in the project", async () => {
      const tips = () =>
        git(repo.path, "log", "--branches", `--grep=${CLAUDE_INSIDE_COMMIT}`, "--format=%H");
      await expect.poll(tips, { timeout: 30_000 }).toMatch(/^[0-9a-f]+$/);
      const tip = tips();
      expect(git(repo.path, "rev-parse", `${tip}~1`)).toBe(base);
      expect(git(repo.path, "show", `${tip}:page.html`)).toBe(CLAUDE_INSIDE_PAGE.trim());
      expect(git(repo.path, "rev-parse", "HEAD")).toBe(base);
    });

    // INF-18976's goal: "close removes only that container". A quit of the app keeps it.
    await test.step("closing the task removes its container", async () => {
      const { app, page } = launched as LaunchedApp;
      await pressRow(page, key);
      await runFromSearch(app, page, "task.close-done");
      await pressKey(recordBar(page).locator("[data-record-close-done-confirm]"), "Enter");
      await expect.poll(containers, { timeout: 90_000 }).toEqual(before);
    });
  } finally {
    await launched?.close();
    await launched?.mockProvider?.close();
  }
});
