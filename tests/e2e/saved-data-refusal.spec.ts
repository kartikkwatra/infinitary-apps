import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import {
  SAVED_DATA_REFUSAL_MESSAGE,
  SAVED_DATA_REFUSAL_TITLE,
} from "../../src/core/storage/savedDataCompatibility";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { recordNewerMigration } from "../helpers/database";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { seedProtectedProfile } from "./savedDataFixtures";

for (const reason of ["database", "persisted-format"] as const) {
  test(`${reason} incompatibility visibly protects saved work`, async () => {
    const userDataDir = scratchDir("fm-refusal-journey-");
    const db = openDatabase(userDataDir);
    seedTask(new TaskService({ db }), {
      id: "protected-task",
      title: "Keep my saved work",
      status: "queued",
      startPolicy: "on-request",
    });
    if (reason === "database") recordNewerMigration(db);
    db.close();
    seedProtectedProfile(userDataDir, reason === "persisted-format");
    const protectedFiles = [
      "firstmate.db",
      "saved-data-format.json",
      "accounts/sentinel.json",
      "firstmate/conversation.jsonl",
    ];
    const before = protectedFiles.map((file) => readFileSync(join(userDataDir, file)));
    const homeDir = scratchDir("fm-refusal-home-");
    const launched = await launchApp({
      userDataDir,
      homeDir,
      env: { CFFIXED_USER_HOME: homeDir },
      shell: false,
    });
    try {
      await expect(
        launched.page.getByRole("heading", { name: SAVED_DATA_REFUSAL_TITLE }),
      ).toBeVisible();
      await expect(launched.page.getByRole("main")).toContainText(SAVED_DATA_REFUSAL_MESSAGE);
      expect(await launched.page.evaluate(() => typeof window.infinitary)).toBe("undefined");
      await launched.page.screenshot({
        path: test.info().outputPath(`${reason}.png`),
      });
    } finally {
      await launched.close();
    }
    for (const [index, file] of protectedFiles.entries())
      expect(readFileSync(join(userDataDir, file))).toEqual(before[index]);
  });
}

for (const throughVersion of [1, undefined]) {
  test(`supported ${throughVersion === 1 ? "older" : "current"} saved data opens normally`, async () => {
    const userDataDir = scratchDir("fm-supported-journey-");
    openDatabase(userDataDir, throughVersion).close();
    const homeDir = scratchDir("fm-supported-home-");
    const launched = await launchApp({
      userDataDir,
      homeDir,
      env: { CFFIXED_USER_HOME: homeDir },
      shell: false,
    });
    try {
      await expect
        .poll(() => launched.page.evaluate(() => window.infinitary.app.healthcheck()))
        .toMatchObject({ ok: true });
      await expect(
        launched.page.getByRole("heading", { name: SAVED_DATA_REFUSAL_TITLE }),
      ).toHaveCount(0);
      const health = await launched.page.evaluate(() => window.infinitary.app.healthcheck());
      writeFileSync(
        test.info().outputPath(`supported-${throughVersion === 1 ? "older" : "current"}.json`),
        JSON.stringify(health, null, 2),
      );
    } finally {
      await launched.close();
    }
  });
}

/** Saved work with one task on the board, which this build opens. */
function healthyFolder(): string {
  const userDataDir = scratchDir("fm-path-fault-journey-");
  const db = openDatabase(userDataDir);
  seedTask(new TaskService({ db }), {
    id: "kept-task",
    title: "Keep my saved work",
    status: "queued",
    startPolicy: "on-request",
  });
  db.close();
  return userDataDir;
}

// INF-19546 points 4 and 5, for outside issue #2897: a TMPDIR that does not work neither reads as
// unsupported saved work nor, on Linux, as Infinitary already open.
test("saved work opens when the temporary folder does not work", async () => {
  const notAFolder = join(scratchDir("fm-path-fault-temp-"), "temp");
  // e2e-fixture: mutation -- a file where TMPDIR names a folder, which no user can write into.
  writeFileSync(notAFolder, "");
  const homeDir = scratchDir("fm-path-fault-home-");
  const launched = await launchApp({
    userDataDir: healthyFolder(),
    homeDir,
    env: { CFFIXED_USER_HOME: homeDir, TMPDIR: notAFolder },
    shell: false,
  });
  try {
    await expect
      .poll(() => launched.page.evaluate(() => window.infinitary.app.healthcheck()))
      .toMatchObject({ ok: true });
  } finally {
    await launched.close();
  }
});

// INF-19546 points 1 to 3, for outside issue #2897: a file the check cannot read is named, and
// the work it holds is not offered for deletion.
test("a saved file that cannot be read is named, with no reset offered", async () => {
  const userDataDir = healthyFolder();
  const record = join(userDataDir, "firstmate.db");
  const before = readFileSync(record);
  const homeDir = scratchDir("fm-path-fault-home-");
  // e2e-fixture: mutation -- the account may not read the saved work's file.
  chmodSync(record, 0o000);
  try {
    const launched = await launchApp({
      userDataDir,
      homeDir,
      env: { CFFIXED_USER_HOME: homeDir },
      shell: false,
    });
    try {
      const main = launched.page.getByRole("main");
      await expect(main).toContainText(
        m.pathFaultFileMessage({ file: record, cause: m.pathFaultDenied() }),
      );
      // Reset is the one button this page ever draws, so none at all is the claim.
      await expect(launched.page.getByRole("button")).toHaveCount(0);
      await launched.page.screenshot({ path: test.info().outputPath("unreadable-file.png") });
    } finally {
      await launched.close();
    }
  } finally {
    // e2e-fixture: mutation -- readable again, to compare it and remove the scratch folder.
    chmodSync(record, 0o600);
  }
  expect(readFileSync(record)).toEqual(before);
});
