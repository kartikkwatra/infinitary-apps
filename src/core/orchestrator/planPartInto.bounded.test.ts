/**
 * A plan's branch reaches the work it starts (outside issue #2427): an
 * approved plan said its work goes into a named branch, and the started work
 * went into main, since nothing but the plan's words held the branch and
 * start_plan dropped one sent with it while answering "Filed".
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { askedOn, fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { firstmateUpdateTask } from "../../../tests/helpers/firstmateUpdateTask";
import { GUARD, lines, plannerWithPlanCard, strip } from "../../../tests/helpers/planCards";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { REPLY_TOOL } from "../pi/crewmateTaskTools";
import { bindTool } from "../session/tools";
import { seedProject } from "../workspace/seedProject";
import type { CrewmateSpec } from "./crewSession";

// Integration budget (docs/test-cohorts.md): real git, the slowest case under a second.
vi.setConfig({ testTimeout: 10_000 });

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" })
    .toString()
    .trim();

type Home = "on origin" | "only on this computer" | "merging on this computer beside an origin";
type Harness = Awaited<ReturnType<typeof plannerWithPlanCard>>;

/**
 * A project holding main and release, release one commit ahead, and the
 * folder its work's branches live in. Beside an origin, local merges leave
 * origin with an older main and no release.
 */
function meter(home: Home) {
  const root = scratchDir("infinitary-plan-part-into-");
  const folder = join(root, "meter");
  execFileSync("git", ["init", "-q", "--initial-branch=main", folder], { stdio: "pipe" });
  git(folder, "config", "user.name", "Test");
  git(folder, "config", "user.email", "test@localhost");
  git(folder, "commit", "-q", "--allow-empty", "-m", "chore: start");
  const origin = join(root, "origin.git");
  if (home === "merging on this computer beside an origin") {
    execFileSync("git", ["clone", "-q", "--bare", folder, origin], { stdio: "pipe" });
    git(folder, "remote", "add", "origin", origin);
    git(folder, "commit", "-q", "--allow-empty", "-m", "fix: merged here, never sent");
  }
  git(folder, "checkout", "-q", "-b", "release");
  git(folder, "commit", "-q", "--allow-empty", "-m", "fix: release");
  git(folder, "checkout", "-q", "main");
  const lives = home === "on origin" ? origin : folder;
  if (home === "on origin") {
    execFileSync("git", ["clone", "-q", "--bare", folder, lives], { stdio: "pipe" });
    git(folder, "branch", "-D", "release");
    git(folder, "remote", "add", "origin", lives);
  }
  return { folder, lives, origin };
}

const branchAt = (lives: string, branch: string) =>
  git(lives, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);

/** A plan card up on a project named meter, declaring these parts there. */
async function planOn(
  home: Home,
  parts: Record<string, unknown>[],
  delivery: "direct-pr" | "queue-pr" | "local-only" = home === "on origin"
    ? "queue-pr"
    : "local-only",
) {
  const at = meter(home);
  const h = await plannerWithPlanCard({ parts: [GUARD], required_actions: [] }, (harness) => {
    seedProject(harness.db, {
      id: "repo-meter",
      name: "meter",
      path: at.folder,
      delivery,
      ...(home === "only on this computer" ? {} : { origin: "https://github.com/acme/meter.git" }),
    });
    return undefined;
  });
  const declare = () =>
    h.planCard({ parts: parts.map((part) => ({ repo: "meter", ...part })), required_actions: [] });
  return { h, ...at, declare };
}

const shown = (h: Harness) =>
  lines(strip(h.cardStore.listOpen().find((card) => card.taskId === h.taskId)?.body ?? ""));

/** Approves the plan and files it through the first mate's own tool. */
async function start(h: Harness, input: Record<string, unknown> = {}) {
  h.supervisor.cardActions.act(h.plan.id, "build", "chrome", { answers: [] });
  await tick();
  const answer = await firstmateUpdateTask(h)({ task: h.taskId, start_plan: {}, ...input });
  return answer ?? "";
}

const taskOf = (h: Harness, title: string) => h.tasks.list().find((row) => row.title === title);

const LIST = { ...GUARD, id: "list", title: "List the readings", goal: "List each reading." };

describe("a plan part's branch", () => {
  fakeCrewTimersEachTest();

  it("shows each part's branch on the plan card, makes the new one from the project's own when the plan starts, and files each part into its branch", async () => {
    const { h, lives, declare } = await planOn("on origin", [
      { ...GUARD, into: "release" },
      { ...LIST, into: "feature/readings", into_new: true },
      { ...LIST, id: "plain", title: "Fix the label" },
    ]);
    await declare();
    const said = shown(h);
    expect(said.filter((line) => line.startsWith("Goes into"))).toEqual([
      "Goes into release",
      "Goes into feature/readings, a new branch made from main when the plan starts",
    ]);
    expect(branchAt(lives, "feature/readings")).toBe("");

    const answer = await start(h);
    expect(answer).toContain("goes into release");
    expect(answer).toContain("goes into feature/readings, made new from main");
    expect(branchAt(lives, "feature/readings")).toBe(branchAt(lives, "main"));
    expect(taskOf(h, GUARD.title)?.shape?.into).toBe("release");
    expect(taskOf(h, LIST.title)?.shape?.into).toBe("feature/readings");
    expect(taskOf(h, "Fix the label")?.shape?.into).toBeUndefined();
  });

  it("refuses a plan card whose branch is misspelled, already there though called new, or on an answer", async () => {
    for (const [part, why] of [
      [{ ...GUARD, into: "relase" }, 'into "relase" is not a branch where meter lives'],
      [{ ...GUARD, into: "release", into_new: true }, "it is already where meter lives"],
      [{ ...GUARD, kind: "research", into: "release" }, "has no change to go into a branch"],
      [{ ...GUARD, into_new: true }, "says into_new and names no branch"],
      [{ ...GUARD, branch: "release" }, "branch"],
    ] as const) {
      const { declare } = await planOn("on origin", [part]);
      await expect(declare()).rejects.toThrow(why);
    }
  });

  it("refuses a branch start_plan cannot carry instead of dropping it, and files nothing", async () => {
    const { h, declare } = await planOn("on origin", [GUARD]);
    await declare();
    const before = h.tasks.list().length;
    for (const [input, why] of [
      [{ into: "release" }, "into beside it names none of them"],
      [{ start_plan: { changes: [{ id: GUARD.id, branch: "release" }] } }, "branch"],
      [{ start_plan: { changes: [{ id: GUARD.id, base: "release" }] } }, "base"],
    ] as const) {
      const answer = await start(h, input);
      expect(answer).toMatch(/^Nothing was filed\./);
      expect(answer).toContain(why);
      expect(h.tasks.list()).toHaveLength(before);
    }
  });

  it("makes no new branch when a build is set to a computer it cannot run on", async () => {
    const { h, lives, declare } = await planOn("on origin", [
      { ...GUARD, into: "feature/readings", into_new: true },
    ]);
    await declare();
    const runsOn = (computer: string | null) => ({
      start_plan: { changes: [{ id: GUARD.id, runs_on: computer }] },
    });
    expect(await start(h, runsOn("nowhere"))).toContain(
      `give changes for ${GUARD.id} with runs_on set to a computer it can run on`,
    );
    expect(branchAt(lives, "feature/readings")).toBe("");
    expect(taskOf(h, GUARD.title)).toBeUndefined();

    await firstmateUpdateTask(h)({ task: h.taskId, ...runsOn(null) });
    expect(branchAt(lives, "feature/readings")).toBe(branchAt(lives, "main"));
  });

  it("files a part into its project's own branch when the approval's words take its branch away", async () => {
    const { h, declare } = await planOn("on origin", [{ ...GUARD, into: "release" }]);
    await declare();
    const answer = await start(h, { start_plan: { changes: [{ id: GUARD.id, into: null }] } });
    expect(answer).not.toContain("release");
    expect(taskOf(h, GUARD.title)).toBeDefined();
    expect(taskOf(h, GUARD.title)?.shape?.into).toBeUndefined();
  });

  // INF-23436: a saved plan's kept picks decide its parts, and a plan's branch reaches the work it starts.
  it("checks and makes the branches of the parts a saved plan's kept picks file", async () => {
    const { h, lives } = await planOn("on origin", []);
    await h.planCard({
      body: `<fieldset data-inf-options-only><legend>List the readings too?</legend>
<label><input type="radio" name="readings" value="yes"> Yes</label>
<label><input type="radio" name="readings" value="no" data-inf-recommended> No</label></fieldset>`,
      actions: [
        {
          id: "abandon",
          label: "Abandon",
          follows: "Its author takes it from here.",
          declines: true,
        },
        { id: "defer", label: "Save and defer", until: { kind: "word", backlog: true } },
        {
          id: "build",
          label: "Approve and build",
          follows: "Its author takes it from here.",
          default: true,
        },
      ],
      parts: [
        { ...GUARD, repo: "meter", into: "release" },
        {
          ...LIST,
          repo: "meter",
          into: "feature/readings",
          into_new: true,
          when: { question: "readings", values: ["yes"] },
        },
      ],
      required_actions: [],
    });
    const answers = [{ name: "readings", values: ["yes"], labels: ["Yes"], changed: true }];
    // Saved by a reply, no click holds the picks, so only the save's own copy does.
    h.cardDrafts.change(h.plan.id, {
      since: 0,
      ...(h.plan.lifecycleId ? { lifecycle: h.plan.lifecycleId } : {}),
      answers,
    });
    h.supervisor.cardActions.replyToCard(h.plan.id, "save it for later");
    await tick();
    await bindTool(REPLY_TOOL, h.specs.at(-1) as CrewmateSpec).run({
      card_id: h.plan.id,
      text: "Saved.",
      answers_message: askedOn(h.supervisor, h.plan.id),
      puts_off: { kind: "word", backlog: true },
    } as never);
    await tick();
    expect(h.tasks.get(h.taskId)?.backlogSince).toEqual(expect.any(Number));

    await firstmateUpdateTask(h)({ task: h.taskId, start_plan: {} });
    expect(branchAt(lives, "feature/readings")).toBe(branchAt(lives, "main"));
    expect(taskOf(h, GUARD.title)?.shape?.into).toBe("release");
    expect(taskOf(h, LIST.title)?.shape?.into).toBe("feature/readings");
  });

  // Work built on another branch's unmerged change would carry it into its own.
  it("waits for the merge of a part going into another branch, and the card says so", async () => {
    const { h, declare } = await planOn("on origin", [
      { ...GUARD, into: "release" },
      { ...LIST, needs: [{ on: GUARD.id }] },
    ]);
    await declare();
    expect(shown(h)).toContain("Starts after part 1 merges");
    await start(h);
    expect(taskOf(h, LIST.title)?.shape?.needs_merge).toEqual([taskOf(h, GUARD.title)?.key]);
  });
});

// Bounded check of the rule: every branch an approved plan part names reaches
// the task that part files, or nothing is filed. Every case below runs the
// real plan card, start_plan and git; what each must do is worked out here
// from the rule, never from the code.
describe("a branch an approved plan names reaches the filed task, or nothing is filed", () => {
  fakeCrewTimersEachTest();

  const HOMES: Home[] = [
    "on origin",
    "only on this computer",
    "merging on this computer beside an origin",
  ];
  /** Where the branch is named: on the plan card, or in the words sent with the approval. */
  const SAID = ["on the card", "with the approval"] as const;
  /** What the named branch is as the plan starts, and what the rule asks then: a new one starts at main, and one that is there keeps its commit. */
  const STATES = {
    there: { into: "release", files: "release" },
    "the project's own": { into: "main", files: "main" },
    "declared new": { into: "feature/x", isNew: true, files: "feature/x", from: "main" },
    "declared new, and made by someone since": {
      into: "feature/x",
      isNew: true,
      before: (lives: string) => git(lives, "branch", "feature/x", "release"),
      files: "feature/x",
      from: "release",
    },
    "gone since the card": {
      into: "release",
      before: (lives: string) => git(lives, "branch", "-D", "release"),
      files: "nothing",
    },
    "out of reach": {
      into: "release",
      before: (_lives: string, folder: string) =>
        git(folder, "remote", "set-url", "origin", join(folder, "nowhere.git")),
      files: "nothing",
      only: "on origin" as Home,
    },
  } satisfies Record<
    string,
    {
      into: string;
      isNew?: true;
      before?: (lives: string, folder: string) => unknown;
      files: string;
      /** The branch whose commit it must stand at after the start; itself when absent. */
      from?: "main" | "release";
      only?: Home;
    }
  >;

  for (const home of HOMES)
    for (const said of SAID)
      for (const [state, at] of Object.entries(STATES)) {
        const { into, files } = at;
        if ("only" in at && at.only !== home) continue;
        it(`${home}, named ${said}, ${state}`, async () => {
          const named = { into, ...("isNew" in at ? { into_new: true } : {}) };
          const { h, lives, folder, origin, declare } = await planOn(home, [
            said === "on the card" ? { ...GUARD, ...named } : GUARD,
          ]);
          await declare();
          const rows = h.tasks.list().length;
          const tips: Record<string, string> = {
            main: branchAt(lives, "main"),
            release: branchAt(lives, "release"),
          };
          expect(tips.main).not.toBe(tips.release);
          if ("before" in at) at.before(lives, folder);
          const answer = await start(
            h,
            said === "on the card" ? {} : { start_plan: { changes: [{ id: GUARD.id, ...named }] } },
          );
          const filed = taskOf(h, GUARD.title);
          if (files === "nothing") {
            expect(answer).toMatch(/^Nothing was filed\./);
            expect(h.tasks.list()).toHaveLength(rows);
            return;
          }
          // A task with no branch of its own goes into its project's, which is main here.
          expect(filed?.shape?.into ?? "main").toBe(files);
          const from = "from" in at ? at.from : files;
          expect(branchAt(lives, files)).toBe(tips[from]);
          // Work that merges on this computer sends no branch away.
          if (home === "merging on this computer beside an origin")
            expect(branchAt(origin, "feature/x")).toBe("");
        });
      }
});
