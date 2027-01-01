import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { TaskStore } from "../../src/core/storage/taskRecords";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { GITLAB_STUB_PROJECT, seedGitLabSignIn, startGitLabStub } from "./gitlabStub";
import { launchApp, SHORT_TICK } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot, regionShot } from "./pictures";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { expandDock, noteLines } from "./rails";
import { readSavedData } from "./savedData";
import {
  GITHUB_CHANGE_PROMPT_MARKER,
  githubChange,
  MOCK_GITHUB_CHANGE,
} from "./scenarios/githubChange";
import { publishOverDraft } from "./scenarios/publishOverDraft";
import { REVIEWER_REPLY, REVIEWER_REPLY_ANSWER, reviewerReply } from "./scenarios/reviewerReply";
import { cardReply, expectNoCard, factsStrip, shownCard, shownEntry } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * INF-8759's approved plan, piece 2, from publication to merge: in a project
 * whose merges need a review, the crew's pull request opens as a draft, so
 * no teammate is asked before the captain's click; the strip reads "#42 ·
 * draft, your click marks it ready" and names who the click asks;
 * the button reads Send for review, and one click marks the draft ready and
 * keeps the approval; Activity names who the host asked; once a reviewer
 * approves, the kept approval merges that version, once.
 *
 * The crewmate commits, pushes and opens its change with its own tools
 * (`./scenarios/githubChange.ts`); each host is a local stand-in reached
 * through the app's real sign-in, forge and git, every push landing on a
 * bare repository here through git's own `insteadOf`.
 */

const git = (...args: string[]) => execFileSync("git", args, { stdio: "pipe" }).toString().trim();

/** A direct-pr project whose origin, through git's `insteadOf`, is a bare repository here. */
function seedPushedProject(userDataDir: string, name: string, origin: string, autonomy = false) {
  const bare = join(userDataDir, `${name}.git`);
  git("init", "--bare", "--initial-branch=main", bare);
  const dir = join(userDataDir, name);
  git("init", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  git("-C", dir, "commit", "--allow-empty", "-m", "chore: seed the project");
  git("-C", dir, "remote", "add", "origin", origin);
  git("-C", dir, "config", `url.${bare}.insteadOf`, origin);
  git("-C", dir, "push", "origin", "HEAD:refs/heads/main");
  git("-C", dir, "fetch", "origin");
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: `repo-${name}`,
    path: dir,
    name,
    setupKind: "clone",
    origin,
    runsOn: null,
    delivery: "direct-pr",
    rigor: "quick",
    autonomy,
    addedAt: 1,
  });
  seedHostedOrigins(db, userDataDir);
  db.close();
  return { bare, head: (branch: string) => git("-C", bare, "rev-parse", `refs/heads/${branch}`) };
}

async function send(page: Page, text: string) {
  const input = promptInput(page);
  await input.click();
  await input.fill(text);
  await input.press("Enter");
}

/** The project's review record, as the app saved it. */
function reviewGate(userDataDir: string, repoId: string): unknown {
  return readSavedData(userDataDir, (db) => {
    const row = db.prepare("SELECT review_gate_json FROM repos WHERE id = ?").get(repoId) as
      | { review_gate_json: string | null }
      | undefined;
    return row?.review_gate_json ? JSON.parse(row.review_gate_json) : undefined;
  });
}

async function taskOf(page: Page, title: string) {
  const task = (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
    (row) => row.title === title,
  );
  if (!task) throw new Error(`No task titled "${title}"`);
  return task;
}

test("github: the crew's draft goes for review on the click, a named reviewer is asked only on the captain's reply, and the approved version merges once (INF-8759)", async () => {
  const userDataDir = scratchDir("infinitary-review-draft-github-");
  const project = seedPushedProject(
    userDataDir,
    "meterlab",
    "https://github.com/octo/meterlab.git",
  );
  seedGitHubSignIn(userDataDir);
  const github = await startGitHubStub();
  github.headOf(project.head);
  github.onPutIn((sha) => git("-C", project.bare, "update-ref", "refs/heads/main", sha));
  // The default branch's rule set wants one approving review.
  github.setRulesets([
    {
      id: 7,
      name: "main",
      bypass: "never",
      rules: [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }],
    },
  ]);
  // Once ready, GitHub holds it for that review and asks Alice.
  github.setOpenedReview({ decision: "REVIEW_REQUIRED", requested: [{ login: "alice" }] });
  // Its code owners file names Alice for the file the change touches, so the
  // card names who the click asks.
  github.setOpenedFiles(["src/meter.ts"]);
  github.setCheckFiles({ ".github/CODEOWNERS": "/src/ @alice\n" });
  const scenarios = [reviewerReply, githubChange];
  let launched = await launchApp({
    withMockProvider: true,
    scenarios,
    userDataDir,
    env: { ...github.env, ...SHORT_TICK },
  });
  try {
    const { page } = launched;
    const title = `meterlab ${GITHUB_CHANGE_PROMPT_MARKER}`;
    await send(page, `${SPAWN_PROMPT_MARKER} ${title}`);
    const card = shownCard(page, MOCK_GITHUB_CHANGE.title);
    await expect(card).toBeVisible({ timeout: 45_000 });
    const task = await taskOf(page, title);
    const head = project.head(task.repo?.branch ?? "");

    // The app read the rules, recorded the project, and opened a draft.
    expect(github.requests()).toContain("GET /repos/octo/meterlab/rules/branches/main");
    expect(reviewGate(userDataDir, "repo-meterlab")).toMatchObject({ state: "on", from: "rules" });
    expect(github.pulls()).toMatchObject([{ number: 100, draft: true }]);
    const button = page.getByRole("button", { name: m.mergeButtonSendForReview(), exact: true });
    await expect(button).toBeVisible({ timeout: 30_000 });
    const strip = factsStrip(cardBody(page, MOCK_GITHUB_CHANGE.title));
    await expect(strip.cell("change")).toContainText(`#100\u2003${m.settleChangeDraft()}`);
    await expect(strip.approval).toContainText(m.settleApprovalDraftAsksOwners({ who: "@alice" }));
    await regionShot(card, test.info().outputPath("evidence", "github-draft-card.png"));
    await heroShot(launched.app, page, {
      region: card,
      anchors: [button],
      name: "merge-sends-draft-for-review",
      dir: test.info().outputPath("hero"),
    });
    // Nothing asked anyone for a review before the captain's word.
    expect(github.reviewRequests()).toEqual([]);
    expect(github.readied()).toEqual([]);

    // The captain names a reviewer in a reply: the crew asks that person, once.
    const reply = cardReply(page);
    await reply.field.fill(REVIEWER_REPLY);
    await reply.send.click();
    await expect
      .poll(() => github.reviewRequests(), { timeout: 30_000 })
      .toEqual([{ number: 100, reviewers: ["bob"] }]);
    await expect(
      page.locator('[data-thread-message="crewmate"]').filter({ hasText: REVIEWER_REPLY_ANSWER }),
    ).toBeVisible({ timeout: 30_000 });
    expect(github.readied()).toEqual([]);

    // The click marks the draft ready, once, and keeps the approval waiting on the review.
    await pressKey(button, "Enter");
    await expectNoCard(page, MOCK_GITHUB_CHANGE.title);
    await expect.poll(() => github.readied(), { timeout: 20_000 }).toEqual([100]);
    await expect
      .poll(() => readSavedData(userDataDir, (db) => new TaskStore(db).get(task.id)?.delivery), {
        timeout: 20_000,
      })
      .toMatchObject({
        mergeAuthorization: { status: "standing", waiting: { on: "review" } },
        reviewDraft: { number: 100, draft: false, sent: { head } },
      });
    expect(github.merges()).toEqual([]);
    await expandDock(page, "activity");
    await expect(
      noteLines(page, task.key).filter({
        hasText: m.mergeSentForReview({ change: "#100", place: "GitHub", who: "@alice" }),
      }),
    ).toHaveCount(1, { timeout: 20_000 });
    await page.screenshot({ path: test.info().outputPath("evidence", "github-draft-sent.png") });

    // Alice approves. The kept merge reads the review again on every start
    // (unit tests own its timed read); the start stands in for it.
    github.setReview(100, { decision: "APPROVED", approvedBy: ["alice"] });
    await launched.close();
    launched = await launchApp({
      withMockProvider: true,
      scenarios,
      userDataDir,
      env: { ...github.env, ...SHORT_TICK },
    });
    await expect
      .poll(() => github.merges().map((merge) => ({ number: merge.number, sha: merge.sha })), {
        timeout: 60_000,
      })
      .toEqual([{ number: 100, sha: head }]);
    expect(github.readied()).toEqual([100]);
    expect(github.reviewRequests()).toHaveLength(1);
  } finally {
    await launched.close();
    await github.close();
  }
});

// The captain's answer on the review of INF-8763: "Send automatically with
// autonomy on, without waiting for you". With autonomy on, the app takes the
// merge card at green itself: it sends the draft for review once, with no
// click, and merges only after the approval.
test("github, autonomy on: the app sends the crew's draft for review once with no click, and merges only once approved (INF-8759)", async () => {
  const userDataDir = scratchDir("infinitary-review-draft-autonomy-");
  const project = seedPushedProject(
    userDataDir,
    "meterlab",
    "https://github.com/octo/meterlab.git",
    true,
  );
  seedGitHubSignIn(userDataDir);
  const github = await startGitHubStub();
  github.headOf(project.head);
  github.onPutIn((sha) => git("-C", project.bare, "update-ref", "refs/heads/main", sha));
  github.setRulesets([
    {
      id: 7,
      name: "main",
      bypass: "never",
      rules: [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }],
    },
  ]);
  github.setOpenedReview({ decision: "REVIEW_REQUIRED", requested: [{ login: "alice" }] });
  github.setOpenedFiles(["src/meter.ts"]);
  github.setCheckFiles({ ".github/CODEOWNERS": "/src/ @alice\n" });
  const scenarios = [githubChange];
  let launched = await launchApp({
    withMockProvider: true,
    scenarios,
    userDataDir,
    env: { ...github.env, ...SHORT_TICK },
  });
  try {
    const { page } = launched;
    const title = `meterlab ${GITHUB_CHANGE_PROMPT_MARKER}`;
    await send(page, `${SPAWN_PROMPT_MARKER} ${title}`);
    await expect.poll(() => github.readied(), { timeout: 45_000 }).toEqual([100]);
    const task = await taskOf(page, title);
    const head = project.head(task.repo?.branch ?? "");
    expect(github.pulls()).toMatchObject([{ number: 100 }]);
    await expect
      .poll(() => readSavedData(userDataDir, (db) => new TaskStore(db).get(task.id)?.delivery), {
        timeout: 20_000,
      })
      .toMatchObject({
        mergeAuthorization: { status: "standing", waiting: { on: "review" } },
        reviewDraft: { number: 100, draft: false, sent: { head } },
      });
    expect(github.merges()).toEqual([]);
    expect(github.reviewRequests()).toEqual([]);

    // Alice approves; the start stands in for the kept merge's timed read.
    github.setReview(100, { decision: "APPROVED", approvedBy: ["alice"] });
    await launched.close();
    launched = await launchApp({
      withMockProvider: true,
      scenarios,
      userDataDir,
      env: { ...github.env, ...SHORT_TICK },
    });
    await expect
      .poll(() => github.merges().map((merge) => ({ number: merge.number, sha: merge.sha })), {
        timeout: 60_000,
      })
      .toEqual([{ number: 100, sha: head }]);
    expect(github.readied()).toEqual([100]);
  } finally {
    await launched.close();
    await github.close();
  }
});

test("gitlab: the crew's draft goes for review on the click, names who may approve, and the approved version merges once (INF-8759)", async () => {
  const userDataDir = scratchDir("infinitary-review-draft-gitlab-");
  const host = "gitlab.com";
  const project = seedPushedProject(
    userDataDir,
    "field-notes",
    `https://${host}/${GITLAB_STUB_PROJECT}.git`,
  );
  seedGitLabSignIn(userDataDir, host);
  const gitlab = await startGitLabStub(host);
  gitlab.headOf(project.head);
  // The project's rule wants one approval, from Alice.
  gitlab.setProjectApprovalRules([
    {
      id: 1,
      name: "Maintainers",
      rule_type: "regular",
      approvals_required: 1,
      eligible_approvers: [{ id: 3, username: "alice" }],
    },
  ]);
  const scenarios = [githubChange];
  let launched = await launchApp({
    withMockProvider: true,
    scenarios,
    userDataDir,
    env: { ...gitlab.env, ...SHORT_TICK },
  });
  try {
    const { page } = launched;
    const title = `field-notes ${GITHUB_CHANGE_PROMPT_MARKER}`;
    await send(page, `${SPAWN_PROMPT_MARKER} ${title}`);
    const card = shownCard(page, MOCK_GITHUB_CHANGE.title);
    await expect(card).toBeVisible({ timeout: 45_000 });
    const task = await taskOf(page, title);
    const head = project.head(task.repo?.branch ?? "");

    expect(reviewGate(userDataDir, "repo-field-notes")).toMatchObject({
      state: "on",
      from: "rules",
    });
    expect(gitlab.mergeRequests()).toMatchObject([
      { iid: 1, title: `Draft: ${MOCK_GITHUB_CHANGE.title}`, draft: true },
    ]);
    const button = page.getByRole("button", { name: m.mergeButtonSendForReview(), exact: true });
    await expect(button).toBeVisible({ timeout: 30_000 });
    const strip = factsStrip(cardBody(page, MOCK_GITHUB_CHANGE.title));
    await expect(strip.cell("change")).toContainText(`!1\u2003${m.settleChangeDraft()}`);
    // GitLab requests no one on ready: Alice is who may approve, never "asked".
    await expect(strip.approval).toContainText(m.settleApprovalDraftEligible({ who: "@alice" }));
    await regionShot(card, test.info().outputPath("evidence", "gitlab-draft-card.png"));
    expect(gitlab.readied()).toEqual([]);

    await pressKey(button, "Enter");
    await expectNoCard(page, MOCK_GITHUB_CHANGE.title);
    await expect.poll(() => gitlab.readied(), { timeout: 20_000 }).toEqual([1]);
    expect(gitlab.mergeRequests()[0]?.title).toBe(MOCK_GITHUB_CHANGE.title);
    await expect
      .poll(() => readSavedData(userDataDir, (db) => new TaskStore(db).get(task.id)?.delivery), {
        timeout: 20_000,
      })
      .toMatchObject({
        mergeAuthorization: { status: "standing", waiting: { on: "review" } },
        reviewDraft: { number: 1, draft: false, sent: { head } },
      });
    expect(gitlab.merges()).toEqual([]);
    await expandDock(page, "activity");
    await expect(
      noteLines(page, task.key).filter({
        hasText: /Sent !1 for review/,
      }),
    ).toHaveCount(1, { timeout: 20_000 });
    await page.screenshot({ path: test.info().outputPath("evidence", "gitlab-draft-sent.png") });

    gitlab.approve(1, "alice");
    await launched.close();
    launched = await launchApp({
      withMockProvider: true,
      scenarios,
      userDataDir,
      env: { ...gitlab.env, ...SHORT_TICK },
    });
    await expect
      .poll(() => gitlab.merges().map((merge) => ({ iid: merge.iid, sha: merge.sha })), {
        timeout: 60_000,
      })
      .toEqual([{ iid: 1, sha: head }]);
    expect(gitlab.readied()).toEqual([1]);
  } finally {
    await launched.close();
    await gitlab.close();
  }
});

// Outside issue #2536: one press of Send for review marked the draft ready and
// merged it at once wherever the host itself asked for no approval. Unit tests
// (projectReview.hosts.test.ts) own the rule on every host; this carries it
// through the real app where the project's one rule asks for no approval.
test("gitlab, no approval required: Send for review waits for an approval, and the card offers a merge without one (#2536)", async () => {
  const userDataDir = scratchDir("infinitary-review-draft-optional-");
  const host = "gitlab.com";
  const project = seedPushedProject(
    userDataDir,
    "field-notes",
    `https://${host}/${GITLAB_STUB_PROJECT}.git`,
  );
  seedGitLabSignIn(userDataDir, host);
  const gitlab = await startGitLabStub(host);
  gitlab.headOf(project.head);
  gitlab.setProjectApprovalRules([
    { id: 1, name: "All Members", rule_type: "any_approver", approvals_required: 0 },
  ]);
  const scenarios = [githubChange];
  const launch = () =>
    launchApp({
      withMockProvider: true,
      scenarios,
      userDataDir,
      env: { ...gitlab.env, ...SHORT_TICK },
    });
  let launched = await launch();
  try {
    const { page } = launched;
    // The person's own Merges need a review: these rules never turn it on.
    await page.evaluate(
      (id) => window.infinitary.repos.configure(id, { reviewGate: true }),
      "repo-field-notes",
    );
    const title = `field-notes ${GITHUB_CHANGE_PROMPT_MARKER}`;
    await send(page, `${SPAWN_PROMPT_MARKER} ${title}`);
    const card = shownCard(page, MOCK_GITHUB_CHANGE.title);
    await expect(card).toBeVisible({ timeout: 45_000 });
    const task = await taskOf(page, title);
    const head = project.head(task.repo?.branch ?? "");
    const button = page.getByRole("button", { name: m.mergeButtonSendForReview(), exact: true });
    await expect(button).toBeVisible({ timeout: 30_000 });
    const without = page.getByRole("button", {
      name: m.mergeButtonWithoutApproval(),
      exact: true,
    });
    await expect(without).toBeVisible();
    const strip = factsStrip(cardBody(page, MOCK_GITHUB_CHANGE.title));
    await expect(strip.approval).toContainText(m.settleApprovalDraftNoOneWaits());
    await regionShot(card, test.info().outputPath("evidence", "gitlab-optional-card.png"));
    await heroShot(launched.app, page, {
      region: card,
      anchors: [without, button],
      name: "send-for-review-waits-for-approval",
      dir: test.info().outputPath("hero"),
    });

    await pressKey(button, "Enter");
    await expectNoCard(page, MOCK_GITHUB_CHANGE.title);
    await expect.poll(() => gitlab.readied(), { timeout: 20_000 }).toEqual([1]);
    await expect
      .poll(() => readSavedData(userDataDir, (db) => new TaskStore(db).get(task.id)?.delivery), {
        timeout: 20_000,
      })
      .toMatchObject({ mergeAuthorization: { status: "standing", waiting: { on: "review" } } });
    expect(gitlab.merges()).toEqual([]);
    await expandDock(page, "activity");
    await expect(noteLines(page, task.key).filter({ hasText: m.keptReviewProject() })).toBeVisible({
      timeout: 20_000,
    });
    await page.screenshot({
      path: test.info().outputPath("evidence", "gitlab-optional-waits.png"),
    });

    // The start stands in for the kept merge's timed read, as above.
    gitlab.approve(1, "alice");
    await launched.close();
    launched = await launch();
    await expect
      .poll(() => gitlab.merges().map((merge) => ({ iid: merge.iid, sha: merge.sha })), {
        timeout: 60_000,
      })
      .toEqual([{ iid: 1, sha: head }]);
    expect(gitlab.readied()).toEqual([1]);
  } finally {
    await launched.close();
    await gitlab.close();
  }
});

// The review-only handoff must not spend merge authority, even on a project that merges
// automatically and requires no review. A skipped check is still pending, not passing.
test("an existing draft with skipped checks sends once from its card and never approves its merge", async () => {
  const userDataDir = scratchDir("infinitary-review-only-");
  const project = seedPushedProject(
    userDataDir,
    "meterlab",
    "https://github.com/octo/meterlab.git",
    true,
  );
  seedGitHubSignIn(userDataDir);
  const github = await startGitHubStub();
  github.headOf(project.head);
  github.setChecks([{ name: "linux-checks", status: "completed", conclusion: "skipped" }]);
  github.setCheckFiles({ ".github/CODEOWNERS": "/src/ @alice\n" });
  const draft = {
    number: 100,
    title: MOCK_GITHUB_CHANGE.title,
    draft: true,
    files: ["src/meter.ts"],
    readyReview: {
      decision: null,
      requested: [{ login: "alice", codeOwner: true }, { login: "bob" }],
    },
  };
  const scenarios = [reviewerReply, publishOverDraft(() => github.serveNext(draft))];
  const launch = () =>
    launchApp({
      withMockProvider: true,
      scenarios,
      userDataDir,
      env: { ...github.env, ...SHORT_TICK },
    });
  let launched = await launch();
  try {
    const { page } = launched;
    const title = `meterlab ${GITHUB_CHANGE_PROMPT_MARKER}`;
    await send(page, `${SPAWN_PROMPT_MARKER} ${title}`);
    const card = shownCard(page, MOCK_GITHUB_CHANGE.title);
    const button = shownEntry(page).getByRole("button", { name: m.draftOnlyButton(), exact: true });
    await expect(button).toBeVisible({ timeout: 45_000 });
    const task = await taskOf(page, title);
    const delivery = () =>
      readSavedData(userDataDir, (db) => new TaskStore(db).get(task.id)?.delivery);
    const strip = factsStrip(cardBody(page, MOCK_GITHUB_CHANGE.title));
    await expect(strip.approval).toContainText(m.draftOnlyAsks({ who: "@alice" }));
    await expect(strip.checks).toContainText("skipped");
    expect(delivery()?.ci).toBe("pending");
    await regionShot(card, test.info().outputPath("evidence", "review-only.png"));
    await heroShot(launched.app, page, {
      region: card,
      anchors: [button],
      name: "send-draft-without-merging",
      dir: test.info().outputPath("evidence", "hero"),
    });
    const reply = cardReply(page);
    await reply.field.fill(REVIEWER_REPLY);
    await reply.send.click();
    await expect.poll(() => github.reviewRequests()).toEqual([{ number: 100, reviewers: ["bob"] }]);
    await expect(
      page.locator('[data-thread-message="crewmate"]').filter({ hasText: REVIEWER_REPLY_ANSWER }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(strip.approval).toContainText("@bob", { timeout: 30_000 });
    await expect(strip.approval).toContainText("@alice");
    expect(github.readied()).toEqual([]);
    await pressKey(button, "Enter");
    await expect.poll(() => delivery()?.draftHandoff?.attempt?.confirmed).toBe(true);
    expect(github.readied()).toEqual([100]);
    expect(delivery()?.mergeAuthorization).toBeUndefined();
    await expandDock(page, "activity");
    await expect(
      noteLines(page, task.key).filter({
        hasText: m.mergeSentForReview({ change: "#100", place: "GitHub", who: "@alice and @bob" }),
      }),
    ).toHaveCount(1, { timeout: 20_000 });
    await launched.close();
    github.setChecks([{ name: "linux-checks", status: "completed", conclusion: "success" }]);
    const db = openDatabase(userDataDir);
    try {
      const tasks = new TaskService({ db, strict: true });
      const watch = tasks.get(task.id)?.delivery?.ciWatch;
      // Advance only the watch clock, not its host reading or its merge permissions.
      tasks.delivery.recordChangeEvidence(
        task.id,
        watch ? { ciWatch: { ...watch, nextAt: 0 } } : { ciAt: 0 },
      );
    } finally {
      db.close();
    }
    launched = await launch();
    await taskOf(launched.page, title);
    await expect.poll(() => delivery()?.ci, { timeout: 30_000 }).toBe("green");
    expect(delivery()?.mergeAuthorization).toBeUndefined();
    expect(github.readied()).toEqual([100]);
    expect(github.merges()).toEqual([]);
  } finally {
    await launched.close();
    await github.close();
  }
});
