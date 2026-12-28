import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import batchesManifest from "../../resources/runbooks/batches/panel/manifest.json" with {
  type: "json",
};
import * as words from "../../resources/runbooks/batches/panel/messages.generated";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { RepoRegistry } from "../../src/core/workspace/repoRegistry";
import { BATCH_HOLD_WORDS } from "../../src/renderer/src/settings/projectsWords";
import type { BatchRecord } from "../../src/shared/batches";
import { panelCommandId } from "../../src/shared/keyboard";
import { scratchDir } from "../helpers/scratchDirs";
import { seedDelivery } from "../helpers/taskDelivery";
import { BRANCH, batchesPanel, CHANGES, HEAD, PANEL, REPO, RUNNING } from "./batchPanelFixtures";
import { panelBody } from "./frames";
import { seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { leaveSettings } from "./handoverCards";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { mockSpawnGoal } from "./mockProvider";
import { shownPanelCardBody } from "./panelCards";
import { heroShot, regionShot } from "./pictures";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { served } from "./providerRequest";
import { recordCard } from "./rails";
import { FILED_REPAIR_TITLE, filedRepair } from "./scenarios/filedRepair";
import { settingsSection } from "./settings";
import { focusOn, pressKey, pressKeyTakingFrame, runFromSearch } from "./windowKeys";

/**
 * The Batches panel (docs/forge.md, "The Batches panel"), the captain's ask
 * for a panel on the Batched pull requests runbook, "similar to my rolling
 * alpha panel but only scoped to batched PRs", built from the approved plan.
 *
 * - Promised result: while the runbook is on, the right rail shows the
 *   project's held batch with who has it, the change waiting and the change
 *   left out, and a closed Last day; by keys alone the arrows move through
 *   it, Enter on Open in Settings opens the held batch in Settings →
 *   Projects, and command search's Show your batches puts up the details
 *   card with the failed check, the members and the batch that merged in
 *   the last day, where Enter on a member opens its task.
 * - Data: a batched project whose saved record holds an open batch held on
 *   a failed check, a change in line, a change left out and a batch that
 *   merged two hours ago, written through the registry's own writer before
 *   the launch, with each change's task seeded; a disposable GitHub serves
 *   the batch's pull request at the held version and its failed check.
 * - Completion signal: the panel's rows as drawn, the Settings section
 *   holding the held batch with focus inside it, the details card's rows and
 *   table row, and the task record card of the member pressed there.
 * - Platform prerequisites: none beyond the hermetic launcher.
 * - Shared resources: none; its own userData, HOME and GitHub stand-in.
 */

const FAILED = [
  { name: "build", status: "completed", conclusion: "success" },
  { name: "unit-tests", status: "completed", conclusion: "failure" },
];
const PASSED = [
  { name: "build", status: "completed", conclusion: "success" },
  { name: "unit-tests", status: "completed", conclusion: "success" },
];

type Change = keyof typeof CHANGES;
/** Each change's approved version. */
const HEADS: Record<Change, string> = {
  parser: "1111111111111111111111111111111111111111",
  export: "2222222222222222222222222222222222222222",
  legend: "3333333333333333333333333333333333333333",
  axis: "4444444444444444444444444444444444444444",
};

/** The held batch's fix and the commit its checks run at before approval. */
const FIX_HEAD = "5555555555555555555555555555555555555555";
const TRIAL_HEAD = "6666666666666666666666666666666666666666";

/** The latest report line of the held batch's repair, as the board keeps it. */
const REPAIR_REPORT = "The parser change breaks the date tests; a fix is on its branch.";

/**
 * A batched project whose saved record holds batch #31 of two changes held on
 * a failed check, a change in line, a change left out and a batch that merged
 * two hours ago, each change's task seeded, and with `repair` a task recorded
 * as the hold's repair: `working` waits on a rerun it asked for, which the app
 * watches, and `stopped` is idle with nothing watched; launched against a disposable GitHub serving the
 * batch's pull request and its failed check. With `trial`, that repair
 * declared its change the hold's fix and the batch's checks run with it
 * before approval (`OpenBatch.trial`): the pull request sits at that run's
 * commit, its checks still running.
 */
async function launchHeld({
  repair,
  trial = false,
  refusal,
  passed,
}: {
  repair: false | "working" | "stopped";
  trial?: boolean;
  refusal?: { kind: "fix" | "member"; reason: string; notCarried?: boolean };
  /** The checks a rerun declaration at the held version names. */
  passed?: string[];
}) {
  const userDataDir = scratchDir("infinitary-batch-panel-");
  const { repoDir } = seedRepo(userDataDir);
  const github = await startGitHubStub();
  github.serveNumbered({
    number: 31,
    branch: BRANCH,
    title: "Batch of 2 changes",
    headSha: trial ? TRIAL_HEAD : HEAD,
  });
  github.setChecks(trial ? RUNNING : refusal?.notCarried ? PASSED : FAILED);
  seedGitHubSignIn(userDataDir);

  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: REPO,
    path: repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: "https://github.com/o/meterlab.git",
    runsOn: null,
    delivery: "queue-pr",
    rigor: "quick",
  });
  seedHostedOrigins(db, userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const now = Date.now();
  const keys = {} as Record<Change, string> & { repair?: string };
  for (const id of Object.keys(CHANGES) as Change[]) {
    keys[id] = seedTask(tasks, {
      id: `t-${id}`,
      title: CHANGES[id],
      repoId: REPO,
      repoDir,
      branch: `inf/${id}`,
      status: "idle",
      startPolicy: "on-request",
    }).key;
    // The captain's merge click kept each change's approval at its version, as the
    // batch's members and the change in line carry it; the left-out one's is spent.
    if (id !== "axis")
      seedDelivery(tasks, `t-${id}`, {
        mergeAuthorization: {
          version: 1,
          id: `approval-${id}`,
          generation: 1,
          issuer: "captain",
          at: now - 3 * 60 * 60_000,
          card: { id: `card-${id}`, offerId: `offer-${id}`, actionId: "merge" },
          target: {
            repoId: REPO,
            host: "github.com",
            owner: "o",
            name: "meterlab",
            branch: `inf/${id}`,
            delivery: "direct-pr",
            method: "squash",
          },
          approvedHead: HEADS[id],
          lineage: [],
          proceedWithOpen: false,
          status: "standing",
        },
      });
  }
  const repairCopy = join(userDataDir, "worktrees", "t-repair");
  if (repair) {
    mkdirSync(repairCopy, { recursive: true });
    keys.repair = seedTask(tasks, {
      id: "t-repair",
      title: "Repair the held batch",
      repoId: REPO,
      repoDir,
      branch: "inf/repair",
      status: "idle",
      startPolicy: "on-request",
      outcome: REPAIR_REPORT,
      // A crewmate without its working copy is put back to open at launch.
      worktreeDir: repairCopy,
    }).key;
    if (refusal?.notCarried)
      seedDelivery(tasks, "t-repair", {
        mergeAuthorization: {
          version: 1,
          id: "approval-repair",
          generation: 1,
          issuer: "captain",
          at: now - 2 * 60_000,
          card: { id: "card-repair", offerId: "offer-repair", actionId: "merge" },
          target: {
            repoId: REPO,
            host: "github.com",
            owner: "o",
            name: "meterlab",
            branch: "inf/repair",
            delivery: "direct-pr",
            method: "squash",
          },
          approvedHead: FIX_HEAD,
          lineage: [],
          proceedWithOpen: false,
          status: "standing",
        },
      });
  }
  // The rerun it asked for, which the app watches; the next read is past the journey's end.
  if (repair === "working")
    seedDelivery(tasks, "t-repair", {
      headSha: HEAD,
      runWatches: [
        {
          runId: 51,
          name: "unit-tests",
          attempt: 2,
          since: now - 2 * 60_000,
          nextAt: now + 60 * 60_000,
        },
      ],
    });
  const change = (id: Change) => ({
    taskId: `t-${id}`,
    branch: `inf/${id}`,
    head: HEADS[id],
    title: CHANGES[id],
    body: "",
    at: now - 3 * 60 * 60_000,
  });
  const record: BatchRecord = {
    line: [change("legend")],
    open: {
      branch: BRANCH,
      base: "0000000000000000000000000000000000000000",
      head: HEAD,
      since: now - 50 * 60_000,
      number: 31,
      url: "https://github.com/o/meterlab/pull/31",
      members: [
        { ...change("parser"), commit: "a".repeat(40) },
        { ...change("export"), commit: HEAD },
        ...(refusal?.notCarried
          ? [
              {
                taskId: "t-repair",
                branch: "inf/repair",
                head: FIX_HEAD,
                title: "Repair the held batch",
                body: "",
                at: now - 2 * 60_000,
                heldBase: HEAD,
                commit: HEAD,
              },
            ]
          : []),
      ],
      hold: refusal?.notCarried
        ? { reason: "checks", head: HEAD, checks: [], detail: refusal.reason, at: now - 4 * 60_000 }
        : { reason: "checks", head: HEAD, checks: ["unit-tests"], at: now - 4 * 60_000 },
      holds: 1,
      ...(repair ? { repair: "t-repair" } : {}),
    },
    repairSet: {
      held: [HEAD],
      members: [
        {
          taskId: "t-parser",
          head: HEADS.parser,
          ...(refusal?.kind === "member"
            ? {
                refusal: {
                  head: HEADS.parser,
                  reason: refusal.reason,
                  at: now - 60_000,
                  cause: "approval" as const,
                },
              }
            : {}),
        },
        { taskId: "t-export", head: HEADS.export },
      ],
      sentBack: [],
      fixes:
        trial || refusal?.kind === "fix"
          ? [
              {
                taskId: "t-repair",
                ...(trial
                  ? {
                      trial: {
                        task: "t-repair",
                        version: FIX_HEAD,
                        head: TRIAL_HEAD,
                        base: "0000000000000000000000000000000000000000",
                        members: [
                          { ...change("parser"), commit: "a".repeat(40) },
                          { ...change("export"), commit: HEAD },
                          {
                            taskId: "t-repair",
                            branch: "inf/repair",
                            head: FIX_HEAD,
                            title: "Repair the held batch",
                            body: "",
                            at: now - 2 * 60_000,
                            heldBase: HEAD,
                            commit: TRIAL_HEAD,
                          },
                        ],
                        at: now - 2 * 60_000,
                      },
                    }
                  : {}),
                ...(refusal?.kind === "fix"
                  ? {
                      refusal: {
                        head: FIX_HEAD,
                        reason: refusal.reason,
                        at: now - 60_000,
                        cause: "combine" as const,
                      },
                    }
                  : {}),
              },
            ]
          : [],
      ...(passed ? { passed: { head: HEAD, checks: passed } } : {}),
    },
    receipts: [],
    leftOut: [
      {
        taskId: "t-axis",
        head: HEADS.axis,
        reason: "it no longer combines with the default branch",
        at: now - 30 * 60_000,
      },
    ],
    finished: [
      {
        number: 30,
        url: "https://github.com/o/meterlab/pull/30",
        formed: now - 3 * 60 * 60_000,
        ended: now - 2 * 60 * 60_000,
        outcome: "merged",
        members: [{ taskId: "t-parser", title: "an earlier change" }],
        holds: 0,
      },
    ],
  };
  new RepoRegistry(db, userDataDir).recordBatch(REPO, record);
  db.close();

  const start = () =>
    launchApp({
      userDataDir,
      withMockProvider: true,
      scenarios: [filedRepair],
      env: { ...github.env, ...SHORT_TICK },
    });
  return { launched: await start(), relaunch: start, github, keys };
}

test("the Batches panel shows a held batch, its line and its last day, and points from each by keys", async () => {
  test.setTimeout(3 * 60_000);
  const { launched, github, keys } = await launchHeld({ repair: false });
  const { app, page } = launched;
  try {
    const panel = batchesPanel(page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    const body = panelBody(page, PANEL);

    await test.step("collapsed, its header says what it holds; open, it shows each group", async () => {
      if ((await panel.getAttribute("data-side-panel-collapsed")) !== null) {
        await expect(panel).toContainText(words.batchesPanelWaitingCount({ count: 1 }));
        await expect(panel).toContainText(words.batchesPanelLeftOutCount({ count: 1 }));
        await panel.getByRole("button", { name: `Expand ${batchesManifest.title}` }).click();
      }
      await expect(panel).not.toHaveAttribute("data-side-panel-collapsed", "");
      await expect(body.locator("[data-batches-open]")).toContainText(
        words.batchesPanelBatchTitle({ number: "31", count: 2 }),
      );
      // Held, not checking; how many minutes depends on when the launch finished. The row's
      // trailing datum keeps only the minutes, so its name carries the held state.
      await expect(
        body.getByRole("button", {
          name: `${words.batchesPanelBatchTitle({ number: "31", count: 2 })} · ${words.batchesPanelHeld({ duration: "" }).trim()}`,
        }),
      ).toBeVisible();
      // No repair is recorded, so the panel says no one has the hold yet and leads with Try again
      // and its effect line.
      await expect(body.locator('[data-batches-who="none"]')).toHaveText(
        words.batchesPanelWhoNone(),
      );
      await expect(body.locator("[data-batches-try-again-effect]")).toHaveText(
        words.batchesPanelTryAgainEffect(),
      );
      await expect(body.locator("[data-batches-line]")).toContainText(
        words.batchesPanelWaiting({ count: 1 }),
      );
      await expect(body.locator('[data-batches-left-out="t-axis"]')).toContainText(keys.axis);
      // The Last day starts closed.
      await expect(body.locator("[data-batches-finished]")).toHaveCount(0);
    });

    await test.step("the arrows move through it, from the batch to the waiting row", async () => {
      const first = body.locator('[data-batches-stop="open:repo-meterlab"] button');
      await focusOn(first);
      await pressKey(first, "ArrowDown");
      // With no one answering the hold, Try again leads, ahead of Open in Settings.
      const tryAgain = body.locator('[data-batches-stop="try-again:repo-meterlab"]');
      await expect(tryAgain).toBeFocused();
      await pressKey(tryAgain, "ArrowDown");
      const answer = body.locator('[data-batches-stop="answer:repo-meterlab"]');
      await expect(answer).toBeFocused();
      // The batch's members are the details card's, so the next stop is the waiting row.
      await pressKey(answer, "ArrowDown");
      await expect(
        body.locator('[data-batches-stop="line:repo-meterlab"] button').first(),
      ).toBeFocused();
    });

    await test.step("Enter on Open in Settings opens the held batch in Settings → Projects", async () => {
      const answer = body.locator('[data-batches-stop="answer:repo-meterlab"]');
      // The panel's frame stays, folded away behind Settings (outside request #2080).
      await pressKey(answer, "Enter");
      const projects = settingsSection(page, "projects");
      const held = projects.locator(`[data-batch-hold="${REPO}"]`);
      await expect(held).toBeVisible();
      await expect
        .poll(() => held.evaluate((node) => node.contains(node.ownerDocument.activeElement)))
        .toBe(true);
      // With no repair at work, Try again and Send back lead, unfolded, and no refusal line shows.
      await expect(held).toHaveAttribute("data-batch-hold-state", "none");
      await expect(held.locator("[data-batch-hold-answers]")).toHaveCount(0);
      await expect(held.locator("[data-batch-hold-refusal]")).toHaveCount(0);
      await expect(held.getByRole("button", { name: BATCH_HOLD_WORDS.tryAgain })).toBeVisible();
      await leaveSettings(page);
    });

    await test.step("Show your batches puts up the details card, where Enter on a member opens its task", async () => {
      await runFromSearch(app, page, panelCommandId(PANEL, "open"));
      const card = shownPanelCardBody(page, PANEL, "details");
      const open = card.locator("[data-batches-details-open]");
      await expect(open).toContainText(words.batchesPanelFailedNames({ names: "unit-tests" }));
      // The host's own reading of the batch's checks, once the app's pass read it.
      // Every word before the read time, which depends on when the pass ran.
      await expect(open).toContainText(
        words
          .batchesPanelChecksFull({ passed: "1", failed: "1", running: "0", time: "@" })
          .split("@")[0] as string,
      );
      await expect(card.locator('[data-batches-finished-row="30"]')).toContainText(
        words.batchesPanelMergedNumber({ number: "30" }),
      );
      await expect(card.locator("[data-batches-details-line]")).toContainText(keys.legend);
      const member = card.locator('[data-batches-stop="member:t-parser"]');
      await expect(member).toHaveText(keys.parser);
      await expect(card.locator('[data-batches-stop="member:t-export"]')).toHaveText(keys.export);
      await focusOn(member);
      await pressKey(member, "Enter");
      await expect(recordCard(page)).toHaveAttribute("data-task-record", "t-parser");
    });
  } finally {
    await launched.close();
    await github.close();
  }
});

// The captain's ask that the panel make a held batch's actual state clear "and don't
// mislead users into thinking they have to answer the hold": while a repair works on it,
// the panel names that repair and offers no answer, and Settings folds the answers away.
test("a held batch whose repair is working names it and asks nothing of the captain", async () => {
  test.setTimeout(3 * 60_000);
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  const { launched, github, keys } = await launchHeld({ repair: "working" });
  const { page } = launched;
  try {
    const panel = batchesPanel(page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    const body = panelBody(page, PANEL);
    if ((await panel.getAttribute("data-side-panel-collapsed")) !== null)
      await panel.getByRole("button", { name: `Expand ${batchesManifest.title}` }).click();
    const repairKey = keys.repair as string;

    await test.step("the panel says the repair is working, with its latest report, and no answer", async () => {
      await expect(
        body.getByRole("button", {
          name: `${words.batchesPanelBatchTitle({ number: "31", count: 2 })} · ${words.batchesPanelRepairing({ duration: "" }).trim()}`,
        }),
      ).toBeVisible();
      // The row says what is happening, as the collapsed header does, not only that it is held.
      await expect(body.locator("[data-batches-open]")).toContainText(
        words.batchesPanelRepairing({ duration: "" }).trim(),
      );
      await expect(body.locator('[data-batches-who="repairing"]')).toHaveText(
        words.batchesPanelWhoRepairing({ key: repairKey }),
      );
      await expect(body.locator("[data-batches-report]")).toHaveText(REPAIR_REPORT);
      await expect(body.locator('[data-batches-control="try-again"]')).toHaveCount(0);
      await expect(body.locator('[data-batches-stop="answer:repo-meterlab"]')).toHaveCount(0);
      if (evidence) {
        await regionShot(panel, join(evidence, "batches-panel-repairing-after.png"));
        await heroShot(launched.app, page, {
          region: panel,
          name: "batches-panel-says-what-happens",
        });
      }
    });

    await test.step("the arrows reach the repair's key, and Enter opens its task", async () => {
      const first = body.locator('[data-batches-stop="open:repo-meterlab"] button');
      await focusOn(first);
      await pressKey(first, "ArrowDown");
      const repair = body.locator('[data-batches-repair="t-repair"]');
      await expect(repair).toBeFocused();
      await pressKey(repair, "Enter");
      await expect(recordCard(page)).toHaveAttribute("data-task-record", "t-repair");
    });

    await test.step("Settings names the repair and folds Try again and Send back away", async () => {
      await runFromSearch(launched.app, page, panelCommandId(PANEL, "open"));
      const card = shownPanelCardBody(page, PANEL, "details");
      await expect(card.locator('[data-batches-details-who="repairing"]')).toHaveText(
        words.batchesPanelWhoRepairing({ key: repairKey }),
      );
      await pressKeyTakingFrame(
        card.getByRole("button", { name: words.batchesPanelOpenSettings() }),
        "Enter",
      );
      const held = settingsSection(page, "projects").locator(`[data-batch-hold="${REPO}"]`);
      await expect(held).toBeVisible();
      await expect(held).toHaveAttribute("data-batch-hold-state", "repairing");
      await expect(held).toContainText(BATCH_HOLD_WORDS.heldTitle("repairing"));
      await expect(held.locator("[data-batch-hold-who]")).toHaveText(
        BATCH_HOLD_WORDS.who("repairing", repairKey) as string,
      );
      await expect(held.locator("[data-batch-hold-report]")).toHaveText(
        BATCH_HOLD_WORDS.latestReport(REPAIR_REPORT),
      );
      await expect(held.locator("[data-batch-hold-refusal]")).toHaveCount(0);
      const answers = held.locator("[data-batch-hold-answers]");
      await expect(answers).not.toHaveAttribute("open", "");
      await expect(answers.locator("summary")).toHaveText(BATCH_HOLD_WORDS.answerYourself);
      await expect(held.getByRole("button", { name: BATCH_HOLD_WORDS.tryAgain })).toBeHidden();
      await pressKey(answers.locator("summary"), "Enter");
      await expect(held.getByRole("button", { name: BATCH_HOLD_WORDS.tryAgain })).toBeVisible();
      await leaveSettings(page);
    });
  } finally {
    await launched.close();
    await github.close();
  }
});

// INF-19750, from the captain's "why no one repairing this?" under batch #3016: the first mate had
// filed that batch's repair while a pass of the batch ran, and the app closed before the pass
// ended. Here one waits on the host from before the filing until after the restart.
test("a repair filed while a pass runs is named at once, and still after the app restarts", async () => {
  test.setTimeout(4 * 60_000);
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  const { launched: first, relaunch, github } = await launchHeld({ repair: false });
  let launched = first;
  const opened = async () => {
    const panel = batchesPanel(launched.page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    if ((await panel.getAttribute("data-side-panel-collapsed")) !== null)
      await panel.getByRole("button", { name: `Expand ${batchesManifest.title}` }).click();
    return { panel, body: panelBody(launched.page, PANEL) };
  };
  /** The panel and Settings name `key` as the repair, and neither says nobody is fixing it. */
  const named = async (key: string, when: string) => {
    const { panel, body } = await opened();
    await expect(body.locator('[data-batches-who="repairing"]')).toHaveText(
      words.batchesPanelWhoRepairing({ key }),
    );
    await expect(body.locator('[data-batches-who="none"]')).toHaveCount(0);
    await expect(body.locator('[data-batches-control="try-again"]')).toHaveCount(0);
    if (evidence) await regionShot(panel, join(evidence, `batches-panel-${when}.png`));
    await runFromSearch(launched.app, launched.page, panelCommandId(PANEL, "open"));
    await pressKeyTakingFrame(
      shownPanelCardBody(launched.page, PANEL, "details").getByRole("button", {
        name: words.batchesPanelOpenSettings(),
      }),
      "Enter",
    );
    const held = settingsSection(launched.page, "projects").locator(`[data-batch-hold="${REPO}"]`);
    await expect(held).toHaveAttribute("data-batch-hold-state", "repairing");
    await expect(held.locator("[data-batch-hold-who]")).toHaveText(
      BATCH_HOLD_WORDS.who("repairing", key) as string,
    );
    if (evidence) await regionShot(held, join(evidence, `batches-settings-${when}.png`));
    await leaveSettings(launched.page);
  };
  let reads: ReturnType<typeof github.holdPullReads> | undefined;
  try {
    await expect((await opened()).body.locator('[data-batches-who="none"]')).toHaveText(
      words.batchesPanelWhoNone(),
    );
    reads = github.holdPullReads(31);
    await expect.poll(reads.waiting, { timeout: 30_000 }).toBeGreaterThan(0);

    const key = await fileRepair(launched);
    await named(key, "repair-filed");

    await launched.close();
    launched = await relaunch();
    await named(key, "repair-after-restart");
  } finally {
    reads?.release();
    await launched.close();
    await github.close();
  }
});

/** The first mate starts the held batch's repair, its call answered; the task's key. */
async function fileRepair(launched: LaunchedApp): Promise<string> {
  if (!launched.mockProvider) throw new Error("Filing a repair needs the mock provider");
  const ask = "Get batch 31 fixed.";
  const answer = launched.mockProvider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(ask, false)) }),
    [
      {
        name: "spawn_crewmate",
        args: {
          title: FILED_REPAIR_TITLE,
          goal: mockSpawnGoal(FILED_REPAIR_TITLE),
          user_words: ask,
          repo_id: REPO,
          shape: { repairs_batch: true },
        },
      },
    ],
  );
  await askFirstmate(launched.page, ask);
  await expect.poll(answer.outcome).toMatchObject({ state: "closed" });
  const { tasks } = await launched.page.evaluate(() => window.infinitary.tasks.board());
  const filed = tasks.find((task) => task.title === FILED_REPAIR_TITLE);
  if (!filed) throw new Error(`No repair was filed: ${answer.outcome().results.join("\n")}`);
  return filed.key;
}

// INF-9564's approved part 2, from batch #611: a held batch whose repair stopped, with no check
// running, no fix joining and a rerun declaration that names another check than the one the hold
// names now, reads stuck in red, names the repair and leads with Try again, in the panel and
// Settings, instead of saying it merges once the other checks pass.
test("a held batch that nothing moves reads stuck and leads with Try again", async () => {
  test.setTimeout(3 * 60_000);
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  const { launched, github, keys } = await launchHeld({ repair: "stopped", passed: ["build"] });
  const { page } = launched;
  try {
    const panel = batchesPanel(page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    const body = panelBody(page, PANEL);
    if ((await panel.getAttribute("data-side-panel-collapsed")) !== null)
      await panel.getByRole("button", { name: `Expand ${batchesManifest.title}` }).click();
    const repairKey = keys.repair as string;

    await test.step("the panel says nothing moves it, marks the failure red and leads with Try again", async () => {
      await expect(body.locator('[data-batches-who="stalled"]')).toHaveText(
        words.batchesPanelWhoStalled({ key: repairKey }),
      );
      // The batch's dot is red, in the danger tone the row's name carries.
      await expect(body.locator("[data-batches-open] [data-tone]").first()).toHaveAttribute(
        "data-tone",
        "danger",
      );
      await expect(body.locator("[data-batches-try-again-effect]")).toHaveText(
        words.batchesPanelTryAgainEffect(),
      );
      await expect(
        body.getByRole("button", {
          name: `${words.batchesPanelBatchTitle({ number: "31", count: 2 })} · ${words.batchesPanelHeld({ duration: "" }).trim()}`,
        }),
      ).toBeVisible();
      if (evidence) {
        await regionShot(panel, join(evidence, "batches-panel-stalled-after.png"));
        await heroShot(launched.app, page, { region: panel, name: "batches-stuck-reads-stuck" });
      }
    });

    await test.step("the arrows reach Try again first, then Open in Settings", async () => {
      const first = body.locator('[data-batches-stop="open:repo-meterlab"] button');
      await focusOn(first);
      await pressKey(first, "ArrowDown");
      const repair = body.locator('[data-batches-repair="t-repair"]');
      await expect(repair).toBeFocused();
      await pressKey(repair, "ArrowDown");
      const tryAgain = body.locator('[data-batches-stop="try-again:repo-meterlab"]');
      await expect(tryAgain).toBeFocused();
      await pressKey(tryAgain, "ArrowDown");
      await expect(body.locator('[data-batches-stop="answer:repo-meterlab"]')).toBeFocused();
    });

    await test.step("Settings shows it stuck, in danger, with Try again and Send back unfolded", async () => {
      const answer = body.locator('[data-batches-stop="answer:repo-meterlab"]');
      // The panel's frame stays, folded away behind Settings (outside request #2080).
      await pressKey(answer, "Enter");
      const held = settingsSection(page, "projects").locator(`[data-batch-hold="${REPO}"]`);
      await expect(held).toBeVisible();
      await expect(held).toHaveAttribute("data-batch-hold-state", "stalled");
      await expect(held).toContainText(BATCH_HOLD_WORDS.heldTitle("stalled"));
      await expect(held.locator("[data-batch-hold-who]")).toHaveText(
        BATCH_HOLD_WORDS.who("stalled", repairKey) as string,
      );
      await expect(held.locator("[data-batch-hold-answers]")).toHaveCount(0);
      await expect(held.getByRole("button", { name: BATCH_HOLD_WORDS.tryAgain })).toBeVisible();
      if (evidence) await regionShot(held, join(evidence, "settings-batch-stalled-after.png"));
      await leaveSettings(page);
    });
  } finally {
    await launched.close();
    await github.close();
  }
});

// The captain's approved plan for a held batch's fix (docs/forge.md, "A held batch"): the
// Batches panel's details card and Settings say the fix is being checked before approval. The
// panel itself says only who has the hold: the approved plan for a calmer Batches panel moved the
// fix lines to the details card ("way too much information displayed in the batches panel").
test("a held batch whose checks run with its fix before approval says so in the details card and Settings", async () => {
  test.setTimeout(3 * 60_000);
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  const { launched, github, keys } = await launchHeld({ repair: "working", trial: true });
  const { page } = launched;
  try {
    const panel = batchesPanel(page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    const body = panelBody(page, PANEL);
    if ((await panel.getAttribute("data-side-panel-collapsed")) !== null)
      await panel.getByRole("button", { name: `Expand ${batchesManifest.title}` }).click();
    const repairKey = keys.repair as string;
    const said = words.batchesPanelCheckingFix({ key: repairKey });

    await test.step("the panel names the repair, and its details card the fix the checks run with", async () => {
      // The run with the fix is under way, so the panel says its checks run with it now and its
      // header counts that run (the captain's ask after INF-10855).
      await expect(body.locator('[data-batches-who="fixing"]')).toHaveText(
        words.batchesPanelWhoFixRunning({ key: repairKey }),
      );
      await expect(body.locator("[data-batches-open]")).toContainText(
        words.batchesPanelCheckingFixFor({ duration: "" }).trim(),
      );
      if (evidence) await regionShot(panel, join(evidence, "batches-panel-trial-after.png"));
      await runFromSearch(launched.app, page, panelCommandId(PANEL, "open"));
      const card = shownPanelCardBody(page, PANEL, "details");
      await expect(card.locator("[data-batches-details-trial]")).toHaveText(said);
      await expect(body.locator("[data-batches-panel]")).not.toContainText(said);
    });

    await test.step("Settings' held batch says the same", async () => {
      const card = shownPanelCardBody(page, PANEL, "details");
      await pressKeyTakingFrame(
        card.getByRole("button", { name: words.batchesPanelOpenSettings() }),
        "Enter",
      );
      const held = settingsSection(page, "projects").locator(`[data-batch-hold="${REPO}"]`);
      await expect(held).toBeVisible();
      await expect(held.locator("[data-batch-hold-trial]")).toHaveText(
        BATCH_HOLD_WORDS.checkingFix(repairKey, "running"),
      );
      if (evidence) await regionShot(held, join(evidence, "settings-batch-trial-after.png"));
      await leaveSettings(page);
    });
  } finally {
    await launched.close();
    await github.close();
  }
});

// INF-5323 / INF-9435 part 2: a held batch whose repair set recorded a refusal shows the
// refusal line inside Settings → Projects' hold box.
test("Settings hold box shows a repair-set refusal line when a fix could not be carried", async () => {
  test.setTimeout(3 * 60_000);
  const evidence = process.env.INFINITARY_E2E_EVIDENCE;
  const reason = "it conflicts with the held batch";
  const { launched, github, keys } = await launchHeld({
    repair: "stopped",
    refusal: { kind: "fix", reason, notCarried: true },
  });
  const { page } = launched;
  try {
    const panel = batchesPanel(page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    await runFromSearch(launched.app, page, panelCommandId(PANEL, "open"));
    const card = shownPanelCardBody(page, PANEL, "details");
    await pressKeyTakingFrame(
      card.getByRole("button", { name: words.batchesPanelOpenSettings() }),
      "Enter",
    );
    const held = settingsSection(page, "projects").locator(`[data-batch-hold="${REPO}"]`);
    await expect(held).toBeVisible();
    const notCarriedTail = BATCH_HOLD_WORDS.notCarried("SINCE", 3).split("SINCE: ")[1] as string;
    const checksFailedTail = BATCH_HOLD_WORDS.checks("SINCE", [], 3).split("SINCE: ")[1] as string;
    const unitTestsFailedTail = BATCH_HOLD_WORDS.checks("SINCE", ["unit-tests"], 3).split(
      "SINCE: ",
    )[1] as string;
    await expect(held).toContainText(notCarriedTail);
    await expect(held).not.toContainText(checksFailedTail);
    await expect(held).not.toContainText(unitTestsFailedTail);
    const refusalLine = held.locator('[data-batch-hold-refusal="t-repair"]');
    await expect(refusalLine).toHaveCount(1);
    await expect(refusalLine).toBeVisible();
    await expect(refusalLine).toHaveText(
      BATCH_HOLD_WORDS.fixRefused(keys.repair as string, reason),
    );
    if (evidence) await regionShot(held, join(evidence, "settings-hold-box-after.png"));
  } finally {
    await launched.close();
    await github.close();
  }
});
