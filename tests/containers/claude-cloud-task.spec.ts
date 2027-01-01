import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { launchClaudeCrew } from "../e2e/claudeCrew";
import { pressRow, recordBar } from "../e2e/rails";
import { secretsEntry } from "../e2e/secretsHarness";
import { pressKey, runFromSearch } from "../e2e/windowKeys";
import { cleanGitEnv } from "../helpers/gitHttpHost";
import { scratchDir } from "../helpers/scratchDirs";
import { CloudStandIn, KEY } from "../worker-environments/cloudStandIn";
import {
  CLAUDE_INSIDE_COMMIT,
  CLAUDE_INSIDE_PAGE,
  CLAUDE_INSIDE_REPORT,
  CLAUDE_INSIDE_TITLE,
  claudeInsideCrew,
  reading,
} from "./containerCrew";
import { allowCloud, reportedTask } from "./crewTask";
import { containers, RUNTIME, searchInside } from "./runtime";

/**
 * A Claude crewmate whose commands run at a cloud provider while its client
 * runs on the computer (docs/worker-environments.md, "Cloud sandboxes").
 * INF-24120's goal: "a Claude crewmate can take a task whose project runs in a
 * cloud sandbox ... with its Read, Edit, Write and Bash calls running inside,
 * while its conversation and sign-in stay on the computer". The app, Secrets'
 * own code, git and the client are real; E2B is its published requests
 * answered on this computer, each of its machines a container, and the model
 * and the keeping of secrets are stand-ins.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: cleanGitEnv() }).trim();

test("a Claude crewmate's own file and command tools work at a cloud provider, and its sign-in stays on the computer", async () => {
  test.setTimeout(8 * 60_000);
  const before = containers();
  const answered: string[] = [];
  /** What the copy on the computer held before each of the crewmate's steps. */
  const here: string[] = [];
  const standIn = new CloudStandIn(RUNTIME);
  const address = await standIn.open(scratchDir("infinitary-cloud-ssh-"));
  const launched = await launchClaudeCrew({
    entry: await secretsEntry(),
    scenarios: [
      claudeInsideCrew(answered, (folder) => {
        here.push(`${readdirSync(folder).sort()} ${git(folder, "rev-parse", "HEAD")}`);
      }),
    ],
    env: { INFINITARY_CLOUD_SANDBOX_URL: address },
  });
  const { app, page } = launched;
  try {
    const { repo } = await page.evaluate(() =>
      window.infinitary.repos.setup({ kind: "init", name: "website" }),
    );
    const base = git(repo.path, "rev-parse", "HEAD");
    const files = readdirSync(repo.path);
    await allowCloud(app, page, repo.id);
    const key = await reportedTask(page, CLAUDE_INSIDE_TITLE, CLAUDE_INSIDE_REPORT);

    const [machine, ...more] = [...standIn.machines.values()];
    if (!machine) throw new Error("No machine was made.");
    expect(more).toEqual([]);

    await test.step("its own tools' calls ran on the machine", () => {
      const [first = "", written = "", read = "", edited = "", shell = ""] = answered;
      expect(reading(first, "os")).toBe("Linux");
      expect(written).toContain("created successfully");
      expect(read).toContain("<p>Draft</p>");
      expect(edited).toContain("has been updated successfully");
      expect(reading(shell, "page")).toBe(CLAUDE_INSIDE_PAGE.trim());
      expect(searchInside(machine.name, "Changed inside")).toContain("page.html");
    });

    await test.step("nothing on the computer changed until the app fetched the commit", () => {
      // Before the write, the read, the edit, the commit and the report.
      expect(here.slice(0, 5)).toEqual(
        Array(5).fill(`${[...new Set([".git", ...files])].sort()} ${base}`),
      );
    });

    await test.step("neither the provider's key, the client's sign-in nor its conversation is there", () => {
      for (const kept of [KEY, "sk-ant-", "stub-login", CLAUDE_INSIDE_TITLE])
        expect(searchInside(machine.name, kept), kept).toBe("");
    });

    await test.step("its edit is a commit on the task's base in the project", async () => {
      const tips = () =>
        git(repo.path, "log", "--branches", `--grep=${CLAUDE_INSIDE_COMMIT}`, "--format=%H");
      await expect.poll(tips, { timeout: 30_000 }).toMatch(/^[0-9a-f]+$/);
      const tip = tips();
      expect(git(repo.path, "rev-parse", `${tip}~1`)).toBe(base);
      expect(git(repo.path, "show", `${tip}:page.html`)).toBe(CLAUDE_INSIDE_PAGE.trim());
    });

    await test.step("closing the task deletes the machine", async () => {
      await pressRow(page, key);
      await runFromSearch(app, page, "task.close-done");
      await pressKey(recordBar(page).locator("[data-record-close-done-confirm]"), "Enter");
      await expect.poll(() => standIn.machines.size, { timeout: 90_000 }).toBe(0);
      await expect.poll(containers, { timeout: 30_000 }).toEqual(before);
    });
  } finally {
    await launched.close();
    await launched.mockProvider?.close();
    await standIn.close();
  }
});
