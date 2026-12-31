import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { GITHUB_STARTS, readStarts, SETTING_FILE } from "../scripts/intake/sending.mjs";
import { passMark, readPass } from "../scripts/intake-labels.mjs";
import {
  addPull,
  addRun,
  addVersion,
  bringUpToDate,
  emptyWorld,
  HOUR,
  iso,
  MINUTE,
  NOW,
  outsideGitHub,
  type Pull,
  project,
  type Run,
  say,
  updateMark,
  type World,
} from "./helpers/outsideGitHub";
import {
  firstTry,
  githubScript,
  loadYamlFile,
  root,
  workflowValue,
} from "./helpers/releaseWorkflows";
import { scriptsReached } from "./helpers/scriptsReached";

// Part 2 of INF-20364's approved plan, from the captain's ask to move "things like approving CI
// checks" to GitHub, with their pick "After a review passes it; only .github/ changes still ask
// you": a script with no model starts the waiting checks of an outside version a review passed
// (docs/outside-intake.md, "Check starts"). The rule in every combination, and every order of
// events, is tests/outside-start.bounded.test.ts's; these are the facts GitHub hands the script.

const workflow = loadYamlFile(".github/workflows/outside-start.yml") as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<
    string,
    {
      if: string;
      "runs-on": string;
      permissions: Record<string, string>;
      steps: { uses?: string; run?: string; with?: Record<string, unknown> }[];
    }
  >;
};
const job = workflow.jobs.start as (typeof workflow.jobs)[string];

const NEXT_LOOK = new Error("The next look");

/**
 * Runs the workflow's own step over `world` and gives GitHub's writes, the workflows it started by
 * name, the lines said and any failure. It ends where the script would wait for its next look, unless
 * `meanwhile` says what happens in each such wait; the seconds between two reads of one run just pass.
 */
async function run(
  world: World,
  {
    event = "schedule",
    pull = "",
    meanwhile = [],
    ...options
  }: { event?: string; pull?: string; meanwhile?: (() => void)[] } & Partial<
    NonNullable<Parameters<typeof outsideGitHub>[1]>
  > = {},
) {
  const { github, writes, woke, reads } = outsideGitHub(world, options);
  const waits = [...meanwhile];
  let looksAgain = false;
  const said: string[] = [];
  const failures: string[] = [];
  const summary = { addRaw: () => summary, write: async () => summary };
  const core = {
    info: (text: string) => said.push(text),
    setFailed: (why: string) => failures.push(why),
    summary,
  };
  vi.stubEnv("GITHUB_WORKSPACE", root);
  vi.stubEnv("PULL", pull);
  vi.useFakeTimers({ now: world.now, toFake: ["Date"] });
  vi.stubGlobal("setTimeout", (resume: () => void, ms: number) => {
    if (ms < MINUTE) {
      world.now += ms;
      vi.setSystemTime(world.now);
      resume();
      return;
    }
    const next = waits.shift();
    if (!next) {
      looksAgain = true;
      stop(NEXT_LOOK);
      return;
    }
    world.now += ms;
    vi.setSystemTime(world.now);
    next();
    resume();
  });
  let stop: (why: Error) => void = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    stop = reject;
  });
  try {
    const step = githubScript(String(job.steps.at(-1)?.with?.script), [
      "github",
      "context",
      "core",
      "require",
    ]);
    const { createRequire } = await import("node:module");
    const context = { repo: project, eventName: event, ref: "refs/heads/main" };
    await Promise.race([step(github, context, core, createRequire(import.meta.url)), stopped]);
  } catch (error) {
    if (error !== NEXT_LOOK) throw error;
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
  return { writes, woke, reads: reads.count, looksAgain, said: said.join("\n"), failures };
}

/** One accepted pull request whose newest version a review passed. */
function passed(change: (world: World, pull: Pull) => void = () => {}) {
  const world = emptyWorld();
  const pull = addPull(world, 1897, "ann");
  say(world, 1897, `The change reads well.\n\n${passMark(pull.head.sha)}`);
  change(world, pull);
  return { world, pull };
}
const waiting = (world: World, sha: string) =>
  world.runs.filter((each) => each.head_sha === sha && each.conclusion === "action_required");
const end = (world: World, sha: string, conclusion: string, failedJobs: string[] = []) => {
  for (const each of world.runs.filter((one) => one.head_sha === sha)) {
    Object.assign(each, { status: "completed", conclusion });
    world.jobs[each.id] = failedJobs;
  }
};
const LINUX = "Pull request · Contributor's desktop checks / Pull request · Linux journeys";
/** Outside versions whose checks started an hour ago and passed. */
const startEarlier = (world: World, count: number) => {
  for (let index = 0; index < count; index++)
    addRun(world, "contributors", {
      conclusion: "success",
      head_sha: index.toString(16).padStart(40, "c"),
      head_repository: { full_name: `other${index}/infinitary-apps` },
      run_attempt: 2,
      run_started_at: iso(world.now - HOUR),
    });
};
/** One version whose checks failed two days ago, passed first, and `count` new ones passed after it. */
const failedAndNew = (count: number) => {
  const { world, pull: failed } = passed();
  const ago = iso(NOW - 48 * HOUR);
  for (const each of waiting(world, failed.head.sha))
    Object.assign(each, { run_attempt: 2, allowed_at: ago, run_started_at: ago, updated_at: ago });
  end(world, failed.head.sha, "failure", [LINUX]);
  const fresh = Array.from({ length: count }, (_, index) => {
    const pull = addPull(world, 2001 + index, `new${index}`);
    world.now += MINUTE;
    say(world, pull.number, passMark(pull.head.sha));
    return pull.head.sha;
  });
  world.now = NOW;
  return { world, failed, fresh };
};

describe("starting a reviewed outside version", () => {
  it("allows every run waiting on that version, the whole check first, and nothing else", async () => {
    const { world, pull } = passed((given) => {
      addPull(given, 1165, "bob");
      // The project's own batch branch holds such runs too, after a push GitHub credits to a bot.
      addRun(given, "contributors", { head_branch: "infinitary-batch/40753345" });
    });
    const [ci, contributors] = waiting(world, pull.head.sha) as [Run, Run];
    const { writes, failures } = await run(world);
    expect(writes).toEqual([`approve ${contributors.id}`, `approve ${ci.id}`]);
    expect(failures).toEqual([]);
    expect((await run(world)).writes).toEqual([]);
  });

  it.each<[string, (world: World, pull: Pull) => void, string]>([
    [
      "an author who types the mark",
      (world, pull) => {
        world.comments[1897] = [];
        say(world, 1897, passMark(pull.head.sha), "ann");
      },
      "no review passed",
    ],
    [
      "a workflow's own comment",
      (world, pull) => {
        world.comments[1897] = [];
        world.permissions["github-actions[bot]"] = "write";
        say(world, 1897, passMark(pull.head.sha), "github-actions[bot]", "Bot");
      },
      "no review passed",
    ],
    [
      "a newer version whose author copies the earlier version's pass",
      (world, pull) => {
        addVersion(world, pull, "b".repeat(40));
        say(world, 1897, passMark(pull.head.sha), "ann");
      },
      "no review passed",
    ],
    ["a newer push", (world, pull) => addVersion(world, pull, "b".repeat(40)), ""],
    [
      "an author who types the crew's update mark for their own push",
      (world, pull) => {
        say(world, 1897, updateMark(pull.head.sha, "b".repeat(40)), "ann");
        addVersion(world, pull, "b".repeat(40));
      },
      "",
    ],
    [
      "a workflow's own comment with the update mark",
      (world, pull) => {
        // GitHub's two answers spell the bot's login differently, and a person can own the short one.
        world.permissions["github-actions[bot]"] = "write";
        world.permissions["github-actions"] = "write";
        const mark = updateMark(pull.head.sha, "b".repeat(40));
        say(world, 1897, mark, "github-actions[bot]", "Bot");
        addVersion(world, pull, "b".repeat(40));
      },
      "",
    ],
    [
      "a crew reply that quotes an author's update mark",
      (world, pull) => {
        const mark = updateMark(pull.head.sha, "b".repeat(40));
        say(world, 1897, `You wrote:\n${mark}\nPlease leave that line out.`);
        addVersion(world, pull, "b".repeat(40));
      },
      "",
    ],
    [
      "a push by the author on top of the crew's update",
      (world, pull) => {
        bringUpToDate(world, pull, "b".repeat(40));
        addVersion(world, pull, "c".repeat(40));
      },
      "",
    ],
    [
      "a crew update of a version no review passed",
      (world, pull) => {
        addVersion(world, pull, "b".repeat(40));
        bringUpToDate(world, pull, "c".repeat(40));
      },
      "",
    ],
    [
      "a request for changes after the crew's update",
      (world, pull) => {
        bringUpToDate(world, pull, "b".repeat(40));
        say(
          world,
          1897,
          "Please add a test.\n<!-- infinitary-triage v1 disposition=changes-requested -->",
        );
      },
      "",
    ],
    [
      "a crew update that leaves a workflow unlike main's",
      (world, pull) => {
        bringUpToDate(world, pull, "b".repeat(40));
        world.files[1897] = [{ filename: ".github/workflows/ci.yml" }];
      },
      ".github/",
    ],
    [
      "a later request for changes",
      (world) =>
        say(
          world,
          1897,
          "Please add a test.\n<!-- infinitary-triage v1 disposition=changes-requested -->",
        ),
      "took the review's pass back",
    ],
    [
      "a failed required check",
      (world, pull) => {
        world.states[pull.head.sha] = ["success", "failure"];
      },
      "required check",
    ],
    [
      "a required check that has not reported",
      (world, pull) => {
        world.states[pull.head.sha] = ["success"];
      },
      "required check",
    ],
    [
      "a changed workflow",
      (world) => {
        world.files[1897] = [{ filename: ".github/workflows/ci.yml" }];
      },
      ".github/",
    ],
    [
      "a file moved out of .github/",
      (world) => {
        world.files[1897] = [
          { filename: "docs/old.yml", previous_filename: ".github/workflows/old.yml" },
        ];
      },
      ".github/",
    ],
    [
      "a folder a Mac reads as .github/",
      (world) => {
        world.files[1897] = [{ filename: ".GitHub/workflows/ci.yml" }];
      },
      ".github/",
    ],
    [
      "a file list GitHub cut short",
      (_world, pull) => {
        pull.changed_files = 3001;
      },
      "does not list all its files",
    ],
    [
      "a second open pull request from the same branch",
      (world, pull) => {
        const twin = addPull(world, 1898, "ann", { sha: pull.head.sha, ref: pull.head.ref });
        twin.base.ref = "registry";
      },
      "same branch",
    ],
    [
      "the setting off on main",
      (world) => {
        world.setting = world.setting.replace("GITHUB_STARTS = true;", "GITHUB_STARTS = false;");
      },
      "setting is off",
    ],
  ])("starts nothing after %s", async (_name, change, words) => {
    const { world } = passed(change);
    const { writes, said } = await run(world);
    expect(writes).toEqual([]);
    expect(said).toContain(words);
  });

  // INF-22214's approved card: "new versions no longer wait for your own runs, two at once stays the
  // limit, and the daily limit goes from 20 to 40. Reruns still wait for your runs." GitHub recorded
  // batch 52076604761 passing at 10:32:25, main's run for its merge starting at 10:35:29 and that run
  // queueing the alpha as its last job at 10:36:06, all on Dec 27.
  it.each<[string, Parameters<typeof addRun>[1], Partial<Run>]>([
    [
      "an alpha being made",
      "release",
      { event: "workflow_dispatch", status: "queued", conclusion: null },
    ],
    [
      "a batch that passed three minutes ago",
      "batch",
      {
        head_branch: "infinitary-batch/ab5ade24",
        conclusion: "success",
        updated_at: iso(NOW - 3 * MINUTE),
      },
    ],
    [
      "a batch made three days ago that last changed 23 hours ago",
      "batch",
      {
        head_branch: "infinitary-batch/ab5ade24",
        status: "queued",
        conclusion: null,
        created_at: iso(NOW - 72 * HOUR),
        run_started_at: iso(NOW - 72 * HOUR),
        updated_at: iso(NOW - 23 * HOUR),
      },
    ],
    [
      "main's run, which queues the alpha last",
      "main",
      { event: "push", status: "in_progress", conclusion: null },
    ],
  ])("starts two new versions beside %s, and reruns none", async (_name, own, given) => {
    const { world, failed, fresh } = failedAndNew(3);
    addRun(world, own, given);
    const { writes, said } = await run(world);
    expect(fresh.map((sha) => waiting(world, sha).length)).toEqual([0, 0, 2]);
    expect(writes.filter((write) => write.startsWith("rerun"))).toEqual([]);
    expect(said).toContain(`#${failed.number}: run`);
    expect(said).toContain("a batch or release of the project's own");
  });

  // On Dec 28 GitHub still listed batch run 47899484611 as queued, untouched since Dec 7, which would
  // hold every rerun.
  it("reruns beside a batch run GitHub lost three weeks ago", async () => {
    const { world } = failedAndNew(0);
    addRun(world, "batch", {
      head_branch: "infinitary-batch/63a92651",
      status: "queued",
      conclusion: null,
      created_at: iso(NOW - 20 * 24 * HOUR),
      run_started_at: iso(NOW - 20 * 24 * HOUR),
      updated_at: iso(NOW - 20 * 24 * HOUR),
    });
    expect((await run(world)).writes).toHaveLength(2);
  });

  it("starts the 40th version of a day and not the 41st, which it stays for, counting a rerun version by its first start", async () => {
    const { world, pull } = passed((given) => {
      startEarlier(given, 39);
      // Started two days ago and rerun an hour ago.
      addRun(given, "contributors", {
        conclusion: "success",
        head_sha: "d".repeat(40),
        head_repository: { full_name: "early/infinitary-apps" },
        run_attempt: 3,
        allowed_at: iso(NOW - 48 * HOUR),
        run_started_at: iso(NOW - HOUR),
      });
    });
    const bob = addPull(world, 1901, "bob");
    say(world, 1901, passMark(bob.head.sha));
    const { said } = await run(world, {
      meanwhile: [
        () => end(world, pull.head.sha, "success"),
        () => {
          expect(waiting(world, bob.head.sha)).toHaveLength(2);
          world.now += 24 * HOUR;
          vi.setSystemTime(world.now);
        },
      ],
    });
    expect(waiting(world, pull.head.sha)).toEqual([]);
    expect(said).toMatch(/#1901: waits.*40 outside versions started in the last 24 hours/);
    expect(waiting(world, bob.head.sha)).toEqual([]);
  });

  it("finishes a version GitHub refused halfway when it was itself the day's 40th", async () => {
    const { world, pull } = passed((given) => startEarlier(given, 39));
    await run(world, { refuse: (_kind, each) => each.name === "ci" });
    expect(waiting(world, pull.head.sha)).toHaveLength(1);
    await run(world);
    expect(waiting(world, pull.head.sha)).toEqual([]);
  });

  // On Dec 29 the look of 9:50 AM read 68 waiting versions in full, for 10 minutes, to turn each away
  // for the same full day. The approved card: "The same script checks the limits all versions share
  // once, before it reads each version."
  it.each<[string, (world: World) => void]>([
    ["a full day", (world) => startEarlier(world, 40)],
    [
      "two running versions",
      (world) => {
        startEarlier(world, 2);
        for (const each of world.runs)
          Object.assign(each, { status: "in_progress", conclusion: null });
      },
    ],
  ])("spends no more reads on 30 waiting versions than on 3 after %s", async (_name, limit) => {
    const reads = async (count: number) => {
      const world = emptyWorld();
      limit(world);
      for (let number = 1; number <= count; number++) {
        const pull = addPull(world, number, `author${100 + number}`);
        say(world, number, passMark(pull.head.sha));
      }
      const { writes, looksAgain, reads: spent } = await run(world);
      expect(writes).toEqual([]);
      expect(looksAgain).toBe(true);
      return spent;
    };
    expect(await reads(30)).toBe(await reads(3));
  });

  // On Dec 29, in 40 seconds soon after batch run 52487622707 ended, crewmates started eight versions
  // by hand, each on its own reading, against the approved limit of two at once.
  // The ask: "Let one owner hold the limits on outside checks for crew updates too".
  it("starts two of eight crew updates beside a batch, and the next once one ends", async () => {
    const world = emptyWorld();
    addRun(world, "batch", {
      head_branch: "infinitary-batch/40753345",
      status: "in_progress",
      conclusion: null,
    });
    const updates = [2992, 2036, 2947, 2665, 2736, 3265, 3059, 2401].map((number, index) => {
      const pull = addPull(world, number, `author${number}`);
      world.now += MINUTE;
      say(world, number, passMark(pull.head.sha));
      bringUpToDate(world, pull, index.toString(16).padStart(40, "e"));
      return pull.head.sha;
    });
    const startedOf = () => updates.filter((sha) => waiting(world, sha).length === 0);
    let atOnce: string[] = [];
    await run(world, {
      meanwhile: [
        () => {
          atOnce = startedOf();
          end(world, updates[0] ?? "", "success");
        },
      ],
    });
    expect(atOnce).toEqual(updates.slice(0, 2));
    expect(startedOf()).toEqual(updates.slice(0, 3));
  });

  // "A lower number passed later never goes before a higher number passed earlier", from the ask for
  // this order. On Dec 28 reviews passed #2722, then #1598, then #766 while a batch ran, and run
  // 52297317295 started #766 and #1598 once it ended, because GitHub lists pull requests by number.
  describe("in the order their reviews passed them", () => {
    const [LATE, MIDDLE, EARLY] = [766, 1598, 2722];
    const TURN_BACK =
      "Please add a test.\n<!-- infinitary-triage v1 disposition=changes-requested -->";
    /** Each write in order, by the pull request it ran checks for. */
    const turnsOf = (world: World, writes: string[]) =>
      writes.map((write) => {
        const [kind, id] = write.split(" ");
        const sha = world.runs.find((each) => String(each.id) === id)?.head_sha;
        return `${kind} #${world.pulls.find((pull) => pull.head.sha === sha)?.number}`;
      });
    it.each<[string, (word: (number: number, body?: string, user?: string) => void) => void]>([
      [
        "a lower number passed later",
        (word) => {
          word(EARLY);
          word(MIDDLE);
          word(LATE);
        },
      ],
      [
        "one whose author typed the pass before every review",
        (word) => {
          word(LATE, undefined, "author766");
          word(EARLY);
          word(MIDDLE);
          word(LATE);
        },
      ],
      [
        "one passed first, turned back and passed again",
        (word) => {
          word(LATE);
          word(EARLY);
          word(LATE, TURN_BACK);
          word(MIDDLE);
          word(LATE);
        },
      ],
      [
        "one passed before the longest waiting was passed a second time",
        (word) => {
          word(EARLY);
          word(MIDDLE);
          word(LATE);
          word(EARLY);
        },
      ],
    ])("starts %s last", async (_name, speak) => {
      const world = emptyWorld();
      const pulls = [LATE, MIDDLE, EARLY].map((number) =>
        addPull(world, number, `author${number}`),
      );
      const shaOf = (number: number) =>
        pulls.find((pull) => pull.number === number)?.head.sha ?? "";
      speak((number, body = passMark(shaOf(number)), user) => {
        world.now += HOUR;
        say(world, number, body, user);
      });
      const { writes } = await run(world, {
        meanwhile: [() => end(world, shaOf(EARLY), "success")],
      });
      expect(turnsOf(world, writes)).toEqual(
        [EARLY, EARLY, MIDDLE, MIDDLE, LATE, LATE].map((number) => `approve #${number}`),
      );
    });

    // The ask leaves an update's place in line to be decided: it keeps the place of the pass it rests on.
    it.each<[string, (world: World, pull: Pull) => void]>([
      ["once", (world, pull) => bringUpToDate(world, pull, "e".repeat(40))],
      [
        "twice in a row",
        (world, pull) => {
          bringUpToDate(world, pull, "e".repeat(40));
          bringUpToDate(world, pull, "f".repeat(40));
        },
      ],
      [
        "and passed again there",
        (world, pull) => {
          bringUpToDate(world, pull, "e".repeat(40));
          world.now += HOUR;
          say(world, EARLY, passMark(pull.head.sha));
        },
      ],
    ])(
      "starts and reruns the version passed first in its first turn after the crew brought it up to date %s",
      async (_name, update) => {
        const world = emptyWorld();
        for (const number of [EARLY, MIDDLE, LATE]) {
          const pull = addPull(world, number, `author${number}`);
          world.now += HOUR;
          say(world, number, passMark(pull.head.sha));
        }
        const early = world.pulls.find((pull) => pull.number === EARLY) as Pull;
        update(world, early);
        const { writes } = await run(world, {
          meanwhile: [() => end(world, early.head.sha, "failure", [LINUX])],
        });
        expect(turnsOf(world, writes)).toEqual([
          `approve #${EARLY}`,
          `approve #${EARLY}`,
          `approve #${MIDDLE}`,
          `approve #${MIDDLE}`,
          `rerun #${EARLY}`,
          `rerun #${EARLY}`,
        ]);
      },
    );

    // On Dec 28 #766's run lost three Mac jobs to a network fault. Each time room opened, new versions
    // took it, #2036 and #2500 first, and 29 more waited ahead of the rerun, whenever they were passed.
    describe("with one whose failed run waits for a rerun", () => {
      /** Three passed versions, `failed`'s checks started and ended in failure. */
      const withFailed = (failed: number) => {
        const world = emptyWorld();
        for (const number of [EARLY, MIDDLE, LATE]) {
          const pull = addPull(world, number, `author${number}`);
          world.now += HOUR;
          say(world, number, passMark(pull.head.sha));
        }
        const sha = world.pulls.find((pull) => pull.number === failed)?.head.sha ?? "";
        for (const each of waiting(world, sha))
          Object.assign(each, { run_attempt: 2, allowed_at: iso(world.now) });
        world.now += HOUR;
        end(world, sha, "failure", [LINUX]);
        return world;
      };
      const endChecks = (world: World, number: number) =>
        end(world, world.pulls.find((pull) => pull.number === number)?.head.sha ?? "", "success");

      it.each([
        ["first", EARLY],
        ["second", MIDDLE],
        ["last", LATE],
      ])("reruns the version passed %s in that turn", async (_turn, failed) => {
        const world = withFailed(failed);
        const { writes } = await run(world, { meanwhile: [() => endChecks(world, EARLY)] });
        expect(turnsOf(world, writes)).toEqual(
          [EARLY, EARLY, MIDDLE, MIDDLE, LATE, LATE].map(
            (number) => `${number === failed ? "rerun" : "approve"} #${number}`,
          ),
        );
      });

      it("reruns one a click started, which no review passed, after every passed version", async () => {
        const world = withFailed(EARLY);
        world.comments[EARLY] = [];
        const { writes } = await run(world, { meanwhile: [() => endChecks(world, MIDDLE)] });
        expect(turnsOf(world, writes)).toEqual([
          `approve #${MIDDLE}`,
          `approve #${MIDDLE}`,
          `approve #${LATE}`,
          `approve #${LATE}`,
          `rerun #${EARLY}`,
          `rerun #${EARLY}`,
        ]);
      });

      it("holds back no new version while the failed one waits for main or its author's other version", async () => {
        const world = withFailed(EARLY);
        const main = addRun(world, "main", { event: "push", conclusion: "failure" });
        world.jobs[main.id] = ["Main push · Desktop checks / Main push · Linux journeys"];
        const { writes } = await run(world);
        expect(turnsOf(world, writes)).toEqual([
          `approve #${MIDDLE}`,
          `approve #${MIDDLE}`,
          `approve #${LATE}`,
          `approve #${LATE}`,
        ]);

        const beside = withFailed(EARLY);
        addPull(beside, 3001, `author${EARLY}`);
        for (const each of beside.runs.filter((one) => one.head_branch === "fix-3001"))
          Object.assign(each, { run_attempt: 2, status: "in_progress", conclusion: null });
        const next = await run(beside);
        expect(turnsOf(beside, next.writes)).toEqual([`approve #${MIDDLE}`, `approve #${MIDDLE}`]);
      });

      // The approved card: "Reruns no longer wait 10 minutes behind versions that cannot start."
      it.each([
        ["last", LATE],
        ["first", EARLY],
      ])(
        "reruns the one passed %s in the first look of a day with forty starts, which hold back only a run never started",
        async (_turn, failed) => {
          const world = withFailed(failed);
          // GitHub refused this one when the version's other runs started.
          const { head } = world.pulls.find((pull) => pull.number === failed) as Pull;
          addRun(world, "docs-site", {
            head_sha: head.sha,
            head_branch: head.ref,
            head_repository: head.repo,
          });
          startEarlier(world, 40);
          const { writes, looksAgain } = await run(world);
          expect(turnsOf(world, writes)).toEqual([`rerun #${failed}`, `rerun #${failed}`]);
          expect(looksAgain).toBe(true);
        },
      );

      it("starts new versions beside a batch, and reruns the failed one once both the batch and one of them ended", async () => {
        const world = withFailed(EARLY);
        const batch = addRun(world, "batch", {
          head_branch: "infinitary-batch/40753345",
          status: "in_progress",
          conclusion: null,
        });
        let beside: string[] = [];
        const { writes } = await run(world, {
          meanwhile: [
            () => endChecks(world, MIDDLE),
            () => {
              beside = world.runs.filter((each) => each.run_attempt > 2).map((each) => each.name);
              Object.assign(batch, {
                status: "completed",
                conclusion: "failure",
                updated_at: iso(world.now),
              });
            },
          ],
        });
        expect(beside).toEqual([]);
        expect(turnsOf(world, writes)).toEqual([
          `approve #${MIDDLE}`,
          `approve #${MIDDLE}`,
          `approve #${LATE}`,
          `approve #${LATE}`,
          `rerun #${EARLY}`,
          `rerun #${EARLY}`,
        ]);
      });
    });
  });

  it("fails its job naming the pull request when GitHub refuses, and finishes a half-started version later", async () => {
    const { world, pull } = passed();
    const cut = await run(world, { refuse: (_kind, each) => each.name === "ci" });
    expect(cut.writes).toHaveLength(1);
    expect(cut.failures.join()).toContain("#1897");
    expect(waiting(world, pull.head.sha).map((each) => each.name)).toEqual(["ci"]);
    expect((await run(world)).writes).toHaveLength(1);
    expect(waiting(world, pull.head.sha)).toEqual([]);
  });

  it("says what it would do and writes nothing when started by hand", async () => {
    const { world, pull } = passed();
    const ids = waiting(world, pull.head.sha).map((each) => each.id);
    const dry = await run(world, { event: "workflow_dispatch", pull: "1897" });
    expect(dry.writes).toEqual([]);
    for (const id of ids) expect(dry.said).toContain(String(id));
    expect((await run(world, { event: "workflow_dispatch", pull: "1897x" })).failures).toHaveLength(
      1,
    );
  });
});

// The captain's direction: "every outside item that are allowed to run checks should get at least 3
// reruns without asking me for approval".
describe("rerunning an outside version's failed checks", () => {
  it.each(["failure", "cancelled", "timed_out"])(
    "reruns a run that ended %s three times, then stops",
    async (ended) => {
      const { world, pull } = passed();
      await run(world);
      for (let rerun = 1; rerun <= 3; rerun++) {
        end(world, pull.head.sha, ended, ended === "cancelled" ? [] : [LINUX]);
        expect((await run(world)).writes, `rerun ${rerun}`).toHaveLength(2);
      }
      end(world, pull.head.sha, ended, [LINUX]);
      expect((await run(world)).writes).toEqual([]);
    },
  );

  it("waits while main fails the same checks, and reruns once main passes them", async () => {
    const { world, pull } = passed();
    await run(world);
    end(world, pull.head.sha, "failure", [LINUX]);
    const main = addRun(world, "main", { event: "push", conclusion: "failure" });
    world.jobs[main.id] = ["Main push · Desktop checks / Main push · Linux journeys"];
    const held = await run(world);
    expect(held.writes).toEqual([]);
    expect(held.said).toContain("also fails on main");
    addRun(world, "main", { event: "push", conclusion: "success" });
    expect((await run(world)).writes).toHaveLength(2);
  });

  it("reruns nothing nobody allowed, nothing its author must change, and nothing beside a batch", async () => {
    const never = passed();
    never.world.comments[1897] = [];
    end(never.world, never.pull.head.sha, "failure");
    expect((await run(never.world)).writes).toEqual([]);

    const { world, pull } = passed();
    await run(world);
    end(world, pull.head.sha, "failure", [LINUX]);
    const batch = addRun(world, "batch", {
      head_branch: "infinitary-batch/40753345",
      status: "in_progress",
      conclusion: null,
    });
    expect((await run(world)).writes).toEqual([]);
    Object.assign(batch, { status: "completed", conclusion: "success" });
    world.now += HOUR;
    say(
      world,
      1897,
      "This breaks the board.\n<!-- infinitary-triage v1 disposition=changes-requested -->",
    );
    expect((await run(world)).writes).toEqual([]);
  });
});

// GitHub raises no event when an automatic alpha ends, and fired this project's hourly timers two to
// seven hours apart on Dec 26 and 27. The captain asked for checks to start "without waiting on me or
// my local crew", and docs/public-ci.md promises the author a note. GitHub raised its own events for a
// run this workflow's token allowed on Dec 27, and documents none for a rerun that token asks for.
describe("staying until the work is done", () => {
  /** A version that failed waits for a rerun while an alpha is being made. */
  const besideAlpha = async () => {
    const { world, pull } = passed();
    await run(world);
    end(world, pull.head.sha, "failure", [LINUX]);
    const alpha = addRun(world, "release", {
      event: "workflow_dispatch",
      status: "in_progress",
      conclusion: null,
    });
    return { world, pull, alpha };
  };

  it("reruns a version that waited for the alpha once it ends, and leaves when nothing is left", async () => {
    const { world, pull, alpha } = await besideAlpha();
    const { writes, looksAgain } = await run(world, {
      meanwhile: [
        () => {},
        () => Object.assign(alpha, { status: "completed", conclusion: "success" }),
        () => end(world, pull.head.sha, "success"),
      ],
    });
    expect(writes.map((write) => write.split(" ")[0])).toEqual(["rerun", "rerun"]);
    expect(looksAgain).toBe(false);
  });

  it("leaves the stop and the note of a run it started to GitHub's own events", async () => {
    const { world, pull } = passed();
    const { writes, woke, looksAgain } = await run(world, {
      meanwhile: [() => end(world, pull.head.sha, "success")],
    });
    expect(writes).toHaveLength(2);
    expect(looksAgain).toBe(false);
    expect(woke).toEqual([]);
  });

  it("starts the stop for the attempt a rerun makes, and one note once it ended", async () => {
    const { world, pull } = passed();
    const [ci, contributors] = waiting(world, pull.head.sha) as [Run, Run];
    await run(world);
    end(world, pull.head.sha, "success");
    Object.assign(contributors, { conclusion: "failure" });
    world.jobs[contributors.id] = [LINUX];
    const { writes, woke } = await run(world, {
      meanwhile: [() => end(world, pull.head.sha, "success")],
    });
    expect(writes).toEqual([`rerun ${contributors.id}`]);
    expect(ci.run_attempt).toBe(2);
    const at = { ref: "refs/heads/main" };
    expect(woke).toEqual([
      {
        ...at,
        workflow: "contributor-stop.yml",
        inputs: { run: String(contributors.id), attempt: "3" },
      },
      {
        ...at,
        workflow: "failed-checks.yml",
        inputs: { run: String(contributors.id), version: pull.head.sha },
      },
    ]);
  });

  it.each(["failure", "success"])(
    "has the note read the run that ended %s, not the cancelled one beside it",
    async (ended) => {
      const { world, pull } = passed();
      const [ci, contributors] = waiting(world, pull.head.sha) as [Run, Run];
      const main = addRun(world, "main", { event: "push", conclusion: "failure" });
      world.jobs[main.id] = ["Main push · Desktop checks / Main push · Linux journeys"];
      const { woke } = await run(world, {
        meanwhile: [
          () => {
            end(world, pull.head.sha, ended, ended === "failure" ? [LINUX] : []);
            // Their three reruns are used, so nothing starts again.
            Object.assign(ci, { conclusion: "cancelled", run_attempt: 5 });
            Object.assign(contributors, { run_attempt: 5 });
          },
        ],
      });
      expect(woke.filter((each) => each.workflow === "failed-checks.yml")).toEqual([
        {
          workflow: "failed-checks.yml",
          ref: "refs/heads/main",
          inputs: { run: String(contributors.id), version: pull.head.sha },
        },
      ]);
    },
  );

  it("starts itself again after five hours of waiting", async () => {
    const { world } = await besideAlpha();
    const { woke, looksAgain } = await run(world, { meanwhile: Array(60).fill(() => {}) });
    expect(looksAgain).toBe(false);
    expect(woke).toEqual([{ workflow: "outside-start.yml", ref: "refs/heads/main", inputs: {} }]);
  });

  it("ends at once after a refusal, so its failure shows", async () => {
    const { world } = passed();
    const { writes, failures, looksAgain } = await run(world, {
      refuse: (_kind, each) => each.name === "ci",
    });
    // The run it did start is still going, which alone would keep it looking.
    expect(writes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(looksAgain).toBe(false);
  });

  it("spends two reads on each passed version that already started", async () => {
    const reads = async (count: number) => {
      const world = emptyWorld();
      for (let number = 1; number <= count; number++) {
        const pull = addPull(world, number, `author${number}`);
        say(world, number, passMark(pull.head.sha));
        end(world, pull.head.sha, "success");
      }
      return (await run(world)).reads;
    };
    expect((await reads(12)) - (await reads(2))).toBe(20);
  });
});

describe("the pass mark and the setting", () => {
  it("reads a mark only alone on the last line", () => {
    const sha = "e357ae4f0a68898f21b68f566e2a5958fb6e01ee";
    const mark = `<!-- infinitary-review-pass v1 sha=${sha} -->`;
    expect(passMark(sha)).toBe(mark);
    expect(readPass(`Reviewed.\n\n${mark}\n`)).toBe(sha);
    for (const body of [
      `> ${mark}`,
      `${mark}\nmore words`,
      `\`${mark}\``,
      mark.replace(sha, "e357ae4"),
      "",
      null,
    ])
      expect(readPass(body), String(body)).toBeNull();
  });

  it("reads the setting as on only when its line says so", () => {
    const source = readFileSync(new URL(`../${SETTING_FILE}`, import.meta.url), "utf8");
    expect(readStarts(source)).toBe(GITHUB_STARTS);
    expect(readStarts("export const GITHUB_STARTS = true;")).toBe(true);
    for (const text of [
      "",
      "export const GITHUB_STARTS = false;",
      "// export const GITHUB_STARTS = true;",
    ])
      expect(readStarts(text), text).toBe(false);
  });
});

// The workflow lets a stranger's code run, so what it can reach is the ruling itself: "a script with
// no model, holding only actions: write".
describe("outside-start.yml", () => {
  it("holds no write but Actions runs, no secret and no pull request code", () => {
    expect(Object.keys(workflow.jobs)).toEqual(["start"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(Object.entries(job.permissions).filter(([, level]) => level !== "read")).toEqual([
      ["actions", "write"],
    ]);
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    const starts = (event_name: string, ref = "refs/heads/main", event = {}) =>
      Boolean(workflowValue(job.if, { github: { event_name, ref, event } }));
    expect(starts("schedule")).toBe(true);
    expect(starts("workflow_dispatch", "refs/heads/inf/a-branch")).toBe(false);
    const comment = { issue: { pull_request: {} }, comment: { body: passMark("a".repeat(40)) } };
    expect(starts("issue_comment", "refs/heads/main", comment)).toBe(true);
    for (const other of [
      { ...comment, issue: {} },
      { ...comment, comment: { body: "Looks good." } },
    ])
      expect(starts("issue_comment", "refs/heads/main", other)).toBe(false);
    expect(Object.keys(workflow.on).toSorted()).toEqual([
      "issue_comment",
      "schedule",
      "workflow_dispatch",
      "workflow_run",
    ]);
    const text = readFileSync(
      new URL("../.github/workflows/outside-start.yml", import.meta.url),
      "utf8",
    );
    expect(text).not.toMatch(/secrets\./);
    expect(firstTry(job.steps).filter((step) => step.run)).toEqual([]);
    const checkout = job.steps[0]?.with ?? {};
    expect(Object.keys(checkout).toSorted()).toEqual([
      "persist-credentials",
      "sparse-checkout",
      "sparse-checkout-cone-mode",
    ]);
    expect(checkout["persist-credentials"]).toBe(false);
  });

  it("checks out every script the step loads", () => {
    const listed = String(job.steps[0]?.with?.["sparse-checkout"]).trim().split("\n");
    expect(scriptsReached("scripts/intake/start-checks.mjs")).toEqual(listed.toSorted());
  });
});
