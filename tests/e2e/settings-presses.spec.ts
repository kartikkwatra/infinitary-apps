import { expect, type Locator, type Page, test } from "@playwright/test";
import { Scheduler } from "../../src/core/orchestrator/scheduler";
import { openDatabase } from "../../src/core/storage/db";
import { ScheduleStore } from "../../src/core/storage/scheduleStore";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { seedRepo } from "./githubStub";
import type { LaunchedApp } from "./launch";
import { measured, PERF_TAG } from "./perf";
import { seedProject } from "./projectSeed";
import { projectLine } from "./projects";
import { seedQuotaFixture } from "./quotaFixtures";
import { settingRow, settingsSection } from "./settings";
import { HOME_NAME, type LinkSpeed, timesBack, twoComputers } from "./twoComputers";
import { pressKey } from "./windowKeys";

/**
 * Settings presses show at once (primitives/predicted-changes.md). The
 * captain's ask: "when i use my macbook to control my first mate on mac mini
 * and i'm on a slow network, almost every action i take has a delay ... many
 * other interactions throughout the app as well."
 *
 * Two apps on this Mac, each with its own data, as two of the captain's Macs;
 * Settings is worked on the second, over a link this journey holds, cuts and
 * slows. A press is made while the link carries nothing, so what the window
 * then shows can only be its own drawing.
 *
 * Promised result: a switch, a choice and a row show their change with nothing
 * yet at the first mate's computer, which then has it; a refused or lost press
 * goes back with the words beside it, and nothing is sent after a drop. Data:
 * one account, one project with tags and one automation, each made here.
 * Completion signal: the control's own state, and the saved value read on the
 * first mate's computer. Platform prerequisites: none beyond a desktop. Shared
 * resources: none.
 */

const ACCOUNT = "acct_harbour";
const PROJECT = "repo-harbour";
const AUDIT = "Weekly dependency audit";
const TIDES = "tides";
const CHARTS = "charts";
const HARBOUR = "harbour";
/** Two built-in runbooks, each its own switch on the one saved list. */
const FIRST_BOOK = "clean-ui";
const SECOND_BOOK = "sequences";

function seed(tags: readonly string[]) {
  const userDataDir = scratchDir("infinitary-settings-presses-");
  const quota = scratchDir("infinitary-settings-presses-quota-");
  seedAccountStore(userDataDir, "openai-codex", ACCOUNT, { recursive: true });
  seedAccountAuth(
    userDataDir,
    "openai-codex",
    ACCOUNT,
    {
      "openai-codex": {
        type: "oauth",
        access: "fake-access",
        refresh: "fake-refresh",
        expires: Date.now() + 86_400_000,
      },
    },
    {},
  );
  seedAccountRegistry(
    userDataDir,
    [
      {
        id: ACCOUNT,
        providerId: "openai-codex",
        label: "Personal",
        kind: "subscription_oauth",
        enabled: true,
        createdAt: 1,
      },
    ],
    {},
    {},
  );
  seedQuotaFixture(
    quota,
    {
      generatedAt: new Date().toISOString(),
      fetchedAt: Date.now(),
      providers: [
        {
          provider: "codex",
          label: "Codex",
          accountId: ACCOUNT,
          accountLabel: "Personal",
          status: "ok",
          stale: false,
          windows: [],
        },
      ],
    },
    { generatedAt: new Date().toISOString(), models: [] },
  );
  const { repoDir } = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  try {
    seedProject(db, { id: PROJECT, path: repoDir, name: HARBOUR, key: "HAR", runsOn: null });
    new Scheduler({
      store: new ScheduleStore(db),
      notify: () => null,
      broadcastEvent: () => {},
    }).create(
      {
        kind: "weekly",
        days: [(new Date().getDay() + 3) % 7],
        hour: 9,
        minute: 0,
        timeZone: "UTC",
      },
      "Audit the dependencies and report anything out of date.",
      true,
      AUDIT,
    );
  } finally {
    db.close();
  }
  return {
    userDataDir,
    env: { INFINITARY_QUOTA_FIXTURE_DIR: quota },
    /** The project's tags, made on the first mate's own window. */
    tags: async (home: LaunchedApp) => {
      for (const name of tags) await addTag(home, name);
    },
  };
}

async function addTag({ page }: LaunchedApp, name: string): Promise<void> {
  await page.evaluate(
    async ({ repo, name }) => {
      const project = (await window.infinitary.projects.list()).find(
        (one) => one.repo?.id === repo,
      );
      if (!project) throw new Error("The seeded project is missing");
      await window.infinitary.projects.tags({
        projectId: project.id,
        op: "add",
        name,
        description: `Work about the ${name}.`,
      });
    },
    { repo: PROJECT, name },
  );
}

async function distantSettings(tags: readonly string[], link?: LinkSpeed) {
  const seeded = seed(tags);
  const two = await twoComputers(seeded.userDataDir, link, seeded.env);
  await seeded.tags(two.home);
  await two.page.getByRole("button", { name: "Settings", exact: true }).click();
  return two;
}

const open = async (page: Page, id: string): Promise<Locator> => {
  await page.locator(`[role="tab"][id$="-tab-${id}"]`).click();
  const section = settingsSection(page, id);
  await expect(section).toBeVisible();
  return section;
};

const costLimit = (page: Page) => settingRow(page, "cost-limit").getByRole("switch");
const summaryPoint = (page: Page) => settingRow(page, "summary-point").getByRole("combobox");
const otherPoint = async (page: Page): Promise<string> => {
  const points = await summaryPoint(page)
    .locator("option")
    .evaluateAll((all) => all.map((one) => (one as HTMLOptionElement).value));
  const now = await summaryPoint(page).inputValue();
  return points.find((one) => one !== now) as string;
};
const book = (page: Page, id: string) => settingRow(page, `runbook-${id}`);
const bookSwitch = (page: Page, id: string) => book(page, id).getByRole("switch");
const tagRow = (page: Page, name: string) =>
  page.locator("[data-project-tag]").filter({ hasText: name });

/** Settings covers the line that names the other computer, so its reach is asked, not read. */
const contact = (page: Page) =>
  page.evaluate(async () => {
    const mac = await window.infinitary.devices.thisMac();
    return mac.role === "view" ? mac.contact : mac.role;
  });
/** In reach, and one answer has come over the link since. */
const backInReach = async (page: Page) => {
  await expect.poll(() => contact(page), { timeout: 30_000 }).toBe("in-reach");
  await page.evaluate(() => window.infinitary.settings.getRunbooks());
};

/** What the first mate's computer holds, asked on it. */
const atHome = (home: LaunchedApp) =>
  home.page.evaluate(
    async ({ books, account, repo }) => {
      const { settings, automation, accounts, projects } = window.infinitary;
      const runbooks = await settings.getRunbooks();
      const project = (await projects.list()).find((one) => one.repo?.id === repo);
      return {
        costLimit: "usd" in (await settings.getCostLimit()).limit,
        summaryPoint: String((await settings.getSummaryPoint()).point),
        books: books.map((id) => runbooks.find((one) => one.id === id)?.enabled),
        automation: (await automation.list()).rules.map(({ state }) => state),
        account: (await accounts.list()).find(({ id }) => id === account)?.label,
        tags: (project?.tags ?? []).map(({ name }) => name).sort(),
      };
    },
    { books: [FIRST_BOOK, SECOND_BOOK], account: ACCOUNT, repo: PROJECT },
  );

async function openProjectTags(page: Page): Promise<void> {
  await open(page, "projects");
  await projectLine(page, PROJECT).getByRole("button").click();
  await expect(page.locator("[data-project-tags]")).toBeVisible();
}

async function renameTag(page: Page, from: string, to: string): Promise<void> {
  await tagRow(page, from).locator("[data-tag-edit]").click();
  const field = page
    .locator("[data-project-tag-form]")
    .getByLabel(m.settingsProjectsTagsName(), { exact: true });
  await field.fill(to);
  await field.press("Enter");
}

test("a change in Settings shows before the link carries it, and is saved once it does", async () => {
  test.setTimeout(240_000);
  const { home, page, link, close } = await distantSettings([TIDES, CHARTS]);
  /** Runs `press` with nothing on its way, then lets the link carry it and waits for `saved`. */
  const held = async (
    press: () => Promise<void>,
    saved: Partial<Awaited<ReturnType<typeof atHome>>>,
  ) => {
    const before = await atHome(home);
    link.hold("to the home");
    await press();
    expect(await atHome(home)).toEqual(before);
    link.release();
    await expect.poll(() => atHome(home)).toEqual({ ...before, ...saved });
  };
  try {
    await test.step("a switch pressed three times and a choice made between them all show, and are saved in order", async () => {
      await open(page, "subscriptions");
      await expect(costLimit(page)).toBeEnabled();
      const was = await costLimit(page).isChecked();
      const point = await otherPoint(page);
      await held(
        async () => {
          await costLimit(page).click();
          await expect(costLimit(page)).toBeChecked({ checked: !was });
          await costLimit(page).press("Space");
          await expect(costLimit(page)).toBeChecked({ checked: was });
          await summaryPoint(page).selectOption(point);
          await expect(summaryPoint(page)).toHaveValue(point);
          await costLimit(page).click();
          await expect(costLimit(page)).toBeChecked({ checked: !was });
        },
        { costLimit: !was, summaryPoint: point },
      );
      await expect(costLimit(page)).toBeChecked({ checked: !was });
      await expect(summaryPoint(page)).toHaveValue(point);
    });

    await test.step("an account's new name stands in its row", async () => {
      const section = await open(page, "subscriptions");
      await section
        .locator("[data-account-row]")
        .getByRole("button", { name: /actions$/ })
        .click();
      await page
        .getByRole("menuitem", { name: m.settingsSubscriptionsMenuRename(), exact: true })
        .click();
      await held(
        async () => {
          const field = section.getByPlaceholder("Account name");
          await field.fill("North basin");
          await field.press("Enter");
          await expect(section.locator("[data-account-row]")).toContainText("North basin");
        },
        { account: "North basin" },
      );
    });

    await test.step("an automation pauses in one press", async () => {
      const section = await open(page, "automation");
      await section.locator("[data-automation-row]").getByRole("button").first().click();
      await held(
        async () => {
          await section.getByRole("button", { name: "Pause", exact: true }).click();
          await expect(section.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
        },
        { automation: ["paused"] },
      );
    });

    await test.step("a project's tag is renamed and another removed by keys, and a new one reads as working", async () => {
      await openProjectTags(page);
      await held(
        async () => {
          await renameTag(page, TIDES, "currents");
          await expect(tagRow(page, "currents")).toBeVisible();
          await pressKey(tagRow(page, CHARTS).locator("[data-tag-remove]"), "Enter");
          await pressKey(page.locator("[data-tag-remove-confirm]"), "Enter");
          await expect(tagRow(page, CHARTS)).toHaveCount(0);
          await page.locator("[data-tag-add]").click();
          const form = page.locator("[data-project-tag-form]");
          await form.getByLabel(m.settingsProjectsTagsName(), { exact: true }).fill("moorings");
          const about = form.getByLabel(m.settingsProjectsTagsDescription(), { exact: true });
          await about.fill("Work about the moorings.");
          await about.press("Enter");
          await expect(form.getByRole("button", { name: m.uiButtonPending() })).toBeVisible();
          await expect(tagRow(page, "moorings")).toHaveCount(0);
        },
        { tags: ["currents", "moorings"] },
      );
      await expect(tagRow(page, "moorings")).toBeVisible();
    });
  } finally {
    await close();
  }
});

test("a change that was not made goes back with the words beside it, and nothing is sent after a drop", async () => {
  test.setTimeout(240_000);
  const two = await distantSettings([TIDES, CHARTS]);
  const { page, link, close } = two;
  const [first, second] = (await atHome(two.home)).books as [boolean, boolean];
  try {
    await test.step("a name taken meanwhile is refused in its row, and the press beside it is still saved", async () => {
      await openProjectTags(page);
      link.hold("to the home");
      await renameTag(page, TIDES, "moorings");
      await expect(tagRow(page, "moorings")).toBeVisible();
      await tagRow(page, CHARTS).locator("[data-tag-remove]").click();
      await page.locator("[data-tag-remove-confirm]").click();
      await expect(tagRow(page, CHARTS)).toHaveCount(0);
      await addTag(two.home, "moorings");
      link.release();
      await expect(page.locator("[data-project-tags]")).toContainText(
        m.settingsProjectsTagsNameTaken({ name: "moorings" }),
      );
      await expect.poll(async () => (await atHome(two.home)).tags).toEqual(["moorings", TIDES]);
      await expect(tagRow(page, TIDES)).toBeVisible();
      await expect(tagRow(page, CHARTS)).toHaveCount(0);
    });

    await test.step("a change whose answer was lost stays, and says nothing", async () => {
      await open(page, "subscriptions");
      await expect(costLimit(page)).toBeEnabled();
      const was = await costLimit(page).isChecked();
      link.hold("from the home");
      await costLimit(page).click();
      await expect.poll(async () => (await atHome(two.home)).costLimit).toBe(!was);
      const back = await timesBack(page);
      link.cut();
      link.release();
      await expect.poll(() => timesBack(page), { timeout: 30_000 }).toBeGreaterThan(back);
      await backInReach(page);
      // A press made and answered later: by then the window knows what became of the lost one.
      const point = await otherPoint(page);
      await summaryPoint(page).selectOption(point);
      await expect.poll(async () => (await atHome(two.home)).summaryPoint).toBe(point);
      await page.evaluate(() => window.infinitary.settings.getCostLimit());
      await expect(costLimit(page)).toBeChecked({ checked: !was });
      await expect(settingRow(page, "cost-limit").getByRole("alert")).toHaveCount(0);
      expect((await atHome(two.home)).costLimit).toBe(!was);
    });

    await test.step("one the drop took goes back unconfirmed, and one waiting behind it is not sent", async () => {
      await open(page, "runbooks");
      await expect(bookSwitch(page, FIRST_BOOK)).toBeVisible();
      link.hold("to the home");
      await bookSwitch(page, FIRST_BOOK).click();
      await bookSwitch(page, SECOND_BOOK).click();
      await expect(bookSwitch(page, FIRST_BOOK)).toBeChecked({ checked: !first });
      await expect(bookSwitch(page, SECOND_BOOK)).toBeChecked({ checked: !second });
      link.cut();
      link.release();
      await expect(book(page, FIRST_BOOK)).toContainText(m.phoneJoinUnconfirmed(), {
        timeout: 30_000,
      });
      await expect(book(page, SECOND_BOOK).getByRole("alert")).toBeVisible();
      await expect(bookSwitch(page, FIRST_BOOK)).toBeChecked({ checked: first });
      await expect(bookSwitch(page, SECOND_BOOK)).toBeChecked({ checked: second });
      expect((await atHome(two.home)).books).toEqual([first, second]);
    });

    await test.step("out of reach, a press is refused beside the switch, and nothing lands afterwards", async () => {
      await two.without(async () => {
        await expect.poll(() => contact(page), { timeout: 30_000 }).toMatch(/^(lost|closed)$/);
        await bookSwitch(page, SECOND_BOOK).click();
        await expect(book(page, SECOND_BOOK)).toContainText(HOME_NAME);
        await expect(bookSwitch(page, SECOND_BOOK)).toBeChecked({ checked: second });
      });
      await backInReach(page);
      // Settings are saved in the order pressed, so a refused press that was sent after all lands before this one.
      await bookSwitch(page, FIRST_BOOK).click();
      await expect.poll(async () => (await atHome(two.home)).books).toEqual([!first, second]);
      await expect(bookSwitch(page, SECOND_BOOK)).toBeChecked({ checked: second });
    });
  } finally {
    await close();
  }
});

/**
 * INF-10343 read 1,335 ms from a press to its answer on a link of 190 ms and
 * 2% loss; the approved plan asks for 100 ms, by mouse and by keyboard.
 */
const PRESS_BUDGET_MS = 100;
const ROUNDS = 3;

/** Ms from the page hearing the press to the first frame where `reads` of `control` has changed. */
async function changesAfter(
  control: Locator,
  reads: "aria-checked" | "value" | "text",
  press: () => Promise<void>,
): Promise<number> {
  const changed = await control.evaluateHandle((node, reads) => {
    const read = () =>
      !node.isConnected
        ? "gone"
        : reads === "value"
          ? (node as HTMLSelectElement).value
          : reads === "text"
            ? node.textContent
            : node.getAttribute(reads);
    const before = read();
    const kinds = ["click", "keydown", "change"];
    return {
      after: new Promise<number>((resolve) => {
        const heard = (event: Event) => {
          for (const kind of kinds) removeEventListener(kind, heard, true);
          const look = () =>
            read() === before
              ? requestAnimationFrame(look)
              : resolve(performance.now() - event.timeStamp);
          requestAnimationFrame(look);
        };
        for (const kind of kinds) addEventListener(kind, heard, true);
      }),
    };
  }, reads);
  await press();
  return changed.evaluate(({ after }) => after);
}

test("a press in Settings shows within a tenth of a second on a distant link", {
  tag: PERF_TAG,
}, async () => {
  test.setTimeout(240_000);
  const { home, page, close } = await distantSettings([TIDES], { roundTripMs: 190, loss: 0.02 });
  try {
    const times: number[] = [];
    const time = async (
      name: string,
      control: Locator,
      reads: Parameters<typeof changesAfter>[1],
      press: () => Promise<void>,
    ) => {
      const ms = await changesAfter(control, reads, press);
      times.push(ms);
      test.info().annotations.push({ type: name, description: `${ms.toFixed(1)} ms` });
    };
    const before = await atHome(home);
    for (let round = 0; round < ROUNDS; round++) {
      await open(page, "subscriptions");
      await expect(costLimit(page)).toBeEnabled();
      const limit = costLimit(page);
      await time("cost limit, mouse", limit, "aria-checked", () => limit.click());
      await time("cost limit, key", limit, "aria-checked", () => limit.press("Space"));
      const point = summaryPoint(page);
      const points = await point
        .locator("option")
        .evaluateAll((all) => all.map((one) => (one as HTMLOptionElement).value));
      await time("summary point", point, "value", async () => {
        await point.selectOption({ index: (points.indexOf(await point.inputValue()) + 1) % 3 });
      });
      await open(page, "runbooks");
      const runbook = bookSwitch(page, FIRST_BOOK);
      await expect(runbook).toBeVisible();
      await time("runbook, mouse", runbook, "aria-checked", () => runbook.click());
      await time("runbook, key", runbook, "aria-checked", () => runbook.press("Space"));
      const automation = await open(page, "automation");
      const rule = automation.locator("[data-automation-row]").getByRole("button").first();
      await expect(rule).toBeVisible();
      const pause = automation.getByRole("button", { name: /^(Pause|Resume)$/ });
      if ((await pause.count()) === 0) await rule.click();
      await time("automation, mouse", pause, "text", () => pause.click());
      await time("automation, key", pause, "text", () => pressKey(pause, "Enter"));
    }
    measured("Settings press to drawn at 190 ms and 2% loss", times, PRESS_BUDGET_MS);
    // Fast, and done: every pair of presses put its setting back, at the first mate's computer too.
    await expect
      .poll(() => atHome(home), { timeout: 30_000 })
      .toMatchObject({
        costLimit: before.costLimit,
        books: before.books,
        automation: before.automation,
      });
  } finally {
    await close();
  }
});
