import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type StartFacts, startChecks, startVerdict } from "../scripts/intake/start-checks.mjs";
import {
  addPull,
  addRun,
  addVersion,
  bringUpToDate,
  emptyWorld,
  HOUR,
  iso,
  MAINTAINER,
  MINUTE,
  outsideGitHub,
  PROJECT,
  type Pull,
  project,
  type Run,
  say,
  updateMark,
  WHOLE,
  type World,
} from "./helpers/outsideGitHub";
import { freeSpentMemory } from "./helpers/spentMemory";

/**
 * The start rule of INF-20364's approved plan, part 2: "It rereads GitHub first: exact newest
 * version, open, accepted, not a draft, both required checks passed, a complete file list, nothing in
 * .github/, and a pass from an account that can write"; "at most two versions at once, one an author";
 * and up to three reruns a version. INF-22214's approved card changed its limits: "new versions no
 * longer wait for your own runs, two at once stays the limit, and the daily limit goes from 20 to 40.
 * Reruns still wait for your runs." INF-24011's approved card changed them again: "Three, at 9 Macs
 * each, up to 60 starts a day", with "Linux checks first; Macs only for versions that pass them", and
 * "once a version has passed everything, the crew's later update with main runs Linux checks only".
 * A version made before the check was split in two may use 22 Macs, so at most two run while one of
 * those does, and the third place stays free for one that only it holds up. It decides when a stranger's code runs, so no combination may slip through.
 * Of the versions that may start or be rerun, the one its review passed first goes first: "a lower
 * number passed later never goes before a higher number passed earlier", and a rerun goes "in turn with
 * the new versions that wait for room, by when its review passed it", the later asks for that order.
 * A crew update starts "when its `from` version was passed", "under the same limits and order as passed
 * versions", and keeps the place of the pass it rests on (docs/outside-intake.md, "Check starts").
 *
 * Two bounded checks on the real script. The first asks its verdict for every combination of the
 * rule's facts. The second runs the whole script over every order of events up to six long, on
 * four pull requests of three authors, and judges each write the moment it lands from GitHub's raw
 * rows. Both work out the expected answer here from the plan's words, never from the script.
 */

/** Whether a version, and one that runs, were made before the split. */
const FORMS = [
  [false, false],
  [false, true],
  [true, false],
  [true, true],
] as const;

describe("the start rule in every combination of its facts", () => {
  it("starts exactly when every condition holds", () => {
    const flags = [
      "on",
      "open",
      "outside",
      "toMain",
      "accepted",
      "draft",
      "required",
      "filesComplete",
      "changesGitHub",
      "sharedHead",
      "authorRunning",
    ] as const;
    const must: Record<(typeof flags)[number], boolean> = {
      on: true,
      open: true,
      outside: true,
      toMain: true,
      accepted: true,
      draft: false,
      required: true,
      filesComplete: true,
      changesGitHub: false,
      sharedHead: false,
      authorRunning: false,
    };
    const wrong: string[] = [];
    let cases = 0;
    let starts = 0;
    for (let bits = 0; bits < 2 ** flags.length; bits++) {
      const set = Object.fromEntries(
        flags.map((flag, index) => [flag, Boolean((bits >> index) & 1)]),
      ) as Record<(typeof flags)[number], boolean>;
      const flagsHold = flags.every((flag) => set[flag] === must[flag]);
      for (const pass of ["passed", "withdrawn", "none"] as const)
        for (const waiting of [0, 1])
          for (const linux of ["waiting", "running", "failed", "passed"] as const)
            for (const [whole, wholeRunning] of FORMS)
              for (const othersRunning of [0, 1, 2, 3])
                for (const startedToday of [0, 59, 60, 61]) {
                  const facts: StartFacts = {
                    ...set,
                    pass,
                    waiting,
                    linux,
                    whole,
                    wholeRunning,
                    othersRunning,
                    startedToday,
                  };
                  const may =
                    flagsHold &&
                    pass === "passed" &&
                    waiting > 0 &&
                    (linux === "waiting" || linux === "passed") &&
                    othersRunning < (whole || wholeRunning ? 2 : 3) &&
                    startedToday < 60;
                  cases++;
                  if (may) starts++;
                  if ((startVerdict(facts) === null) !== may && wrong.length < 5)
                    wrong.push(JSON.stringify(facts));
                }
    }
    expect(wrong).toEqual([]);
    expect(cases).toBe(2048 * 3 * 2 * 4 * 4 * 4 * 4);
    // Two steps and two day counts, each with three places for the new form and two in the other three pairs of forms.
    expect(starts).toBe(2 * 2 * (3 + 2 * 3));
  });
});

const TURN_BACK =
  "Please change this.\n<!-- infinitary-triage v1 disposition=changes-requested -->";
const FIRST = 101;
const TWIN = 102;
const OTHER = 103;
const THIRD = 104;
const NUMBERS = [FIRST, TWIN, OTHER, THIRD];

const versionOf = (run: Run) => `${run.head_repository?.full_name}@${run.head_sha}`;
const active = (run: Run) => run.status !== "completed";
const pullAt = (world: World, number: number) =>
  world.pulls.find((pull) => pull.number === number) as Pull;
const runsAt = (world: World, pull: Pull) =>
  world.runs.filter((run) => versionOf(run) === `${pull.head.repo?.full_name}@${pull.head.sha}`);
/** The project's own batch, then the merge it passes to, then main's run, which queues the alpha last. */
const ownBusy = (world: World) =>
  world.runs.some(
    (run) =>
      ["batch", "main", "release"].includes(run.name) &&
      (active(run) ||
        (run.name === "batch" && Date.parse(run.updated_at) > world.now - 10 * MINUTE)),
  );
/** Outside versions other than `mine` with a run that has not ended. */
const othersRunning = (world: World, mine: string) =>
  new Set(
    world.runs
      .filter(
        (run) => active(run) && !versionOf(run).startsWith(PROJECT) && versionOf(run) !== mine,
      )
      .map(versionOf),
  );
/** Versions other than `mine` whose first run was allowed in the last day: a Mac run allowed later starts no version. */
const startedToday = (world: World, mine: string) => {
  const first = new Map<string, number>();
  for (const run of world.runs)
    if (run.allowed_at !== undefined && versionOf(run) !== mine)
      first.set(
        versionOf(run),
        Math.min(first.get(versionOf(run)) ?? Number.POSITIVE_INFINITY, Date.parse(run.allowed_at)),
      );
  return [...first.values()].filter((at) => at >= world.now - 24 * HOUR).length;
};
const isWhole = (runs: Run[]) => runs.some((run) => run.name === "contributors" && run.macs);
const isHeld = (run: Run) => run.conclusion === "action_required";
/** What a version's next step allows: first what takes no Mac, then the run that does once all of that passed. */
const dueOf = (runs: Run[]) => {
  const linux = runs.filter((run) => !run.macs);
  if (linux.some(isHeld)) return linux.filter(isHeld);
  return linux.every((run) => run.conclusion === "success")
    ? runs.filter((run) => run.macs && isHeld(run))
    : [];
};
const passOf = (sha: string) => `<!-- infinitary-review-pass v1 sha=${sha} -->`;
const byMaintainer = (world: World, pull: Pull) =>
  (world.comments[pull.number] ?? []).filter((each) => each.user.login === MAINTAINER);
/** The newest version and each one the crew's updates lead to it from. Every update here follows the one before it. */
const reviewedAs = (world: World, pull: Pull) => {
  const versions = [pull.head.sha];
  for (const { body } of byMaintainer(world, pull).toReversed()) {
    const [, from, to] = /crew-update v1 from=(\w+) to=(\w+)/.exec(body) ?? [];
    if (from && to === versions.at(-1)) versions.push(from);
  }
  return versions;
};
/** What a maintainer said of the newest version since they last turned the pull request back: each pass of it. */
const passesOf = (world: World, pull: Pull) => {
  const said = byMaintainer(world, pull);
  const passes = reviewedAs(world, pull).map(passOf);
  return said
    .slice(said.findLastIndex((each) => each.body === TURN_BACK) + 1)
    .filter((each) => passes.includes(each.body));
};
const passed = (world: World, pull: Pull) => passesOf(world, pull).length > 0;
/** When a passed version was first passed. */
const passedAt = (world: World, pull: Pull) => passesOf(world, pull)[0]?.created_at ?? "";
/** Whether a maintainer turned a pull request back after `run`'s version came, and passed it no more. */
const turnedAfter = (world: World, pull: Pull, run: Run) =>
  !passed(world, pull) &&
  byMaintainer(world, pull).some(
    (each) => each.body === TURN_BACK && each.created_at > run.created_at,
  );
const nameOf = (pull: Pull) => `${pull.head.repo?.full_name}@${pull.head.sha}`;
const authorIdle = (world: World, pull: Pull) =>
  ![...othersRunning(world, nameOf(pull))].some((each) => each.startsWith(`${pull.user.login}/`));
/** Whether the limit at once leaves a place for a version: two while one made before the split runs or is this one, else three. */
const fits = (world: World, pull: Pull) => {
  const others = othersRunning(world, nameOf(pull));
  const whole =
    isWhole(runsAt(world, pull)) ||
    [...others].some((each) => isWhole(world.runs.filter((run) => versionOf(run) === each)));
  return others.size < (whole ? 2 : 3);
};
/** Whether a version made before the split, passed before `pull`'s, waits only for the third place. */
const placeKept = (world: World, pull: Pull) =>
  othersRunning(world, nameOf(pull)).size === 2 &&
  world.pulls.some(
    (each) =>
      each !== pull &&
      isWhole(runsAt(world, each)) &&
      passed(world, each) &&
      !(passedAt(world, pull) <= passedAt(world, each) && passed(world, pull)) &&
      !fits(world, each) &&
      ((waits(world, each) && mayButForPlace(world, each)) || rerunButForPlace(world, each)),
  );
const place = (world: World, pull: Pull) =>
  authorIdle(world, pull) && fits(world, pull) && !placeKept(world, pull);
const isReady = (pull: Pull) => pull.state === "open" && !pull.draft && pull.labels.length === 1;
const mayButForPlace = (world: World, pull: Pull) =>
  isReady(pull) &&
  passed(world, pull) &&
  authorIdle(world, pull) &&
  startedToday(world, nameOf(pull)) < 60;
const mayStart = (world: World, pull: Pull) => mayButForPlace(world, pull) && place(world, pull);
const waits = (world: World, pull: Pull) => dueOf(runsAt(world, pull)).length > 0;
/** Whether a crew update passed its Linux checks and a version it leads from passed everything, Macs too, so its Mac run goes. */
const needsNoMacs = (world: World, pull: Pull) =>
  isReady(pull) &&
  passed(world, pull) &&
  dueOf(runsAt(world, pull)).some((run) => run.name === "contributors-mac") &&
  reviewedAs(world, pull)
    .slice(1)
    .some((sha) => {
      const runs = world.runs.filter((run) => run.head_sha === sha);
      return runs.some((run) => run.macs) && runs.every((run) => run.conclusion === "success");
    });
/** Whether a version has a failed run that may run again but for the limit at once. No failed run here has a job main fails too. */
const rerunButForPlace = (world: World, pull: Pull) => {
  const runs = runsAt(world, pull);
  return (
    isReady(pull) &&
    !runs.some(active) &&
    runs.some(
      (run) =>
        run.conclusion === "failure" &&
        run.allowed_at !== undefined &&
        run.run_attempt - 2 < 3 &&
        !turnedAfter(world, pull, run),
    ) &&
    !ownBusy(world) &&
    authorIdle(world, pull)
  );
};
const mayRerun = (world: World, pull: Pull) => rerunButForPlace(world, pull) && place(world, pull);
/** When a version's checks were first allowed. */
const startedAt = (world: World, pull: Pull) =>
  Math.min(
    ...runsAt(world, pull).flatMap((run) => (run.allowed_at ? [Date.parse(run.allowed_at)] : [])),
  );
/** A passed version that may start or be rerun now and was passed before `pull`'s. */
const passedBefore = (world: World, pull: Pull) =>
  world.pulls.find(
    (each) =>
      passed(world, each) &&
      ((waits(world, each) && mayStart(world, each)) || mayRerun(world, each)) &&
      passedAt(world, each) < passedAt(world, pull),
  );

/** Ends what still runs on a pull request's newest version, as GitHub does at a push, and names the next one. */
const nextOf = (world: World, pull: Pull) => {
  for (const run of runsAt(world, pull).filter(active))
    Object.assign(run, { status: "completed", conclusion: "cancelled" });
  return (Number.parseInt(pull.head.sha.slice(-4), 16) + 0x1000).toString(16).padStart(40, "a");
};

type Event = readonly [name: string, act: (world: World) => boolean];
const bringing = (number: number): Event => [
  `the crew brings #${number} up to date`,
  (world) => {
    const pull = pullAt(world, number);
    bringUpToDate(world, pull, nextOf(world, pull));
    return true;
  },
];
/** Each event says whether it could happen, so an order never holds one that did nothing. */
const EVENTS: Event[] = [
  ...NUMBERS.flatMap((number): Event[] => [
    [
      `a review passes #${number}`,
      (world) => {
        const pull = pullAt(world, number);
        const pass = passOf(pull.head.sha);
        if (passesOf(world, pull).some((each) => each.body === pass)) return false;
        say(world, number, pass);
        return true;
      },
    ],
    [
      `#${number}'s checks end`,
      (world) => {
        const going = runsAt(world, pullAt(world, number)).filter(active);
        for (const run of going) {
          // The first pull request's change is broken; the others' pass.
          run.status = "completed";
          run.conclusion = number === FIRST ? "failure" : "success";
        }
        return going.length > 0;
      },
    ],
  ]),
  [
    `#${FIRST} is turned back`,
    (world) => {
      if (!passed(world, pullAt(world, FIRST))) return false;
      say(world, FIRST, TURN_BACK);
      return true;
    },
  ],
  [
    `#${FIRST}'s author types the pass`,
    (world) => {
      const mark = passOf(pullAt(world, FIRST).head.sha);
      if (world.comments[FIRST]?.some((each) => each.body === mark)) return false;
      say(world, FIRST, mark, "ann");
      return true;
    },
  ],
  [
    `#${FIRST}'s author pushes a new version and types the crew's update mark for it`,
    (world) => {
      const pull = pullAt(world, FIRST);
      const sha = nextOf(world, pull);
      say(world, FIRST, updateMark(pull.head.sha, sha), "ann");
      addVersion(world, pull, sha);
      return true;
    },
  ],
  bringing(FIRST),
  [
    `#${OTHER} turns draft or ready`,
    (world) => {
      const pull = pullAt(world, OTHER);
      pull.draft = !pull.draft;
      return true;
    },
  ],
  [
    "the project's batch moves on: it starts, passes, its merge checks main, the alpha runs, it ends",
    (world) => {
      const [batch, main, release] = ["batch", "main", "release"].map((name) =>
        world.runs.find((run) => run.name === name),
      ) as [Run, Run, Run];
      const go = (run: Run) => Object.assign(run, { status: "in_progress", conclusion: null });
      const pass = (run: Run) =>
        Object.assign(run, {
          status: "completed",
          conclusion: "success",
          updated_at: iso(world.now),
        });
      if (active(batch)) pass(batch);
      else if (active(main)) {
        pass(main);
        go(release);
      } else if (active(release)) pass(release);
      else if (ownBusy(world)) {
        world.now += 11 * MINUTE;
        go(main);
      } else go(batch);
      return true;
    },
  ],
  [
    "a day passes",
    (world) => {
      world.now += 25 * HOUR;
      return true;
    },
  ],
];

type Start = { earlier?: number; beside?: boolean; whole?: boolean };
/**
 * Four pull requests, two of one author, with `earlier` other versions started an hour ago. `beside`
 * adds another version that runs since yesterday, when the fourth pull request's passed everything, its
 * Macs too. The first and third were made before the split when `whole`.
 */
function worldWith({ earlier = 0, beside = false, whole = false }: Start): World {
  const world = emptyWorld();
  const form = whole ? { names: WHOLE } : {};
  addPull(world, FIRST, "ann", form);
  addPull(world, TWIN, "ann");
  addPull(world, OTHER, "bob", form);
  const third = addPull(world, THIRD, "cay");
  const ended = { conclusion: "success", updated_at: iso(world.now - HOUR) };
  addRun(world, "batch", { ...ended, head_branch: "infinitary-batch/40753345" });
  addRun(world, "main", { ...ended, event: "push" });
  addRun(world, "release", { ...ended, event: "workflow_dispatch" });
  if (beside) {
    const at = iso(world.now - 30 * HOUR);
    const allowed = { run_attempt: 2, run_started_at: at, allowed_at: at, updated_at: at };
    addRun(world, "ci", {
      ...allowed,
      status: "in_progress",
      conclusion: null,
      head_sha: "b".repeat(40),
      head_repository: { full_name: "zed/infinitary-apps" },
    });
    say(world, THIRD, passOf(third.head.sha));
    for (const run of runsAt(world, third))
      Object.assign(run, { ...allowed, conclusion: "success" });
  }
  for (let index = 0; index < earlier; index++)
    addRun(world, "ci", {
      conclusion: "success",
      head_sha: index.toString(16).padStart(40, "c"),
      head_repository: { full_name: `author${index}/infinitary-apps` },
      run_attempt: 2,
      run_started_at: iso(world.now - HOUR),
      allowed_at: iso(world.now - HOUR),
    });
  return world;
}

/**
 * GitHub's rows with each time cut to what the rule reads of it: whether it is in the last day, for a
 * batch whether it passed in the last 10 minutes, for a comment whether it came after its pull request's
 * newest version did, and for the passes of the versions that wait, run or failed which came first.
 */
const shapeOf = (world: World) => {
  const recent = (time?: string) => time !== undefined && Date.parse(time) >= world.now - 24 * HOUR;
  return JSON.stringify([
    world.pulls,
    world.runs.map((run) => [
      run.head_sha,
      run.name,
      run.status,
      run.conclusion,
      run.run_attempt,
      recent(run.allowed_at),
      recent(run.run_started_at),
      run.name === "batch" && ownBusy(world),
    ]),
    NUMBERS.map((number) =>
      (world.comments[number] ?? []).map((each) => [
        each.user.login,
        each.body,
        runsAt(world, pullAt(world, number)).every((run) => each.created_at > run.created_at),
      ]),
    ),
    world.pulls
      .filter(
        (pull) =>
          passed(world, pull) && runsAt(world, pull).some((run) => run.conclusion !== "success"),
      )
      .toSorted((a, b) => (passedAt(world, a) < passedAt(world, b) ? -1 : 1))
      .map((pull) => pull.number),
  ]);
};

/** A copy that shares only what no event and no write changes in place; a deep one took a third of this check's time. */
const copyOf = (world: World): World => ({
  ...world,
  pulls: world.pulls.map((pull) => ({ ...pull, head: { ...pull.head } })),
  runs: world.runs.map((run) => ({ ...run })),
  comments: Object.fromEntries(
    Object.entries(world.comments).map(([number, said]) => [number, [...said]]),
  ),
  states: { ...world.states },
});

/** Ends the script where it would wait ten minutes before it looks again. */
const NEXT_LOOK = new Error("The next look");

/** Runs one look of the real script, judging each write as it lands, and gives what broke the rule. */
async function tick(world: World): Promise<{ broken: string[]; writes: string[] }> {
  const broken: string[] = [];
  const { github, writes } = outsideGitHub(world, {
    onWrite: (kind, run) => {
      const pull = world.pulls.find((each) => runsAt(world, each).includes(run));
      if (!pull) return void broken.push(`${kind} on an old version`);
      if (kind === "delete") {
        if (!needsNoMacs(world, pull) || !run.macs) broken.push(`deleted a run of #${pull.number}`);
        return;
      }
      const first = passedBefore(world, pull);
      if (first) broken.push(`${kind} on #${pull.number} before #${first.number}`);
      if (kind === "approve") {
        if (!mayStart(world, pull)) broken.push(`started #${pull.number}`);
        if (!dueOf(runsAt(world, pull)).includes(run))
          broken.push(`started #${pull.number}'s ${run.name} too early`);
        if (needsNoMacs(world, pull)) broken.push(`gave Macs to #${pull.number}, which needs none`);
      } else if (kind === "rerun") {
        if (ownBusy(world)) broken.push(`reran #${pull.number} beside the project's own run`);
        if (!place(world, pull)) broken.push(`reran #${pull.number} with no room`);
        if (!run.allowed_at) broken.push(`reran #${pull.number}, which nobody allowed`);
        if (turnedAfter(world, pull, run)) broken.push(`reran #${pull.number}, turned back`);
        if (run.run_attempt - 2 >= 3) broken.push(`reran #${pull.number} a fourth time`);
      }
    },
  });
  const summary = { addRaw: () => summary, write: async () => summary };
  await startChecks({
    github,
    context: { repo: project, eventName: "schedule", ref: "refs/heads/main" },
    core: { info: () => {}, setFailed: (why) => broken.push(why), summary },
    now: () => world.now,
    pause: async (ms) => {
      if (ms > MINUTE) throw NEXT_LOOK;
    },
  }).catch((error: unknown) => {
    if (error !== NEXT_LOOK) throw error;
  });
  for (const pull of world.pulls) {
    if (needsNoMacs(world, pull) && startedAt(world, pull) >= world.now - 24 * HOUR)
      broken.push(`left #${pull.number}'s Mac run`);
    if (mayStart(world, pull) && waits(world, pull)) broken.push(`left #${pull.number} waiting`);
    if (mayRerun(world, pull)) broken.push(`left #${pull.number} failed`);
  }
  return { broken, writes };
}

describe("the whole script over every order of events", () => {
  // Fifty-nine earlier versions leave the day one start; one that runs leaves two places of three. An
  // update of a version that passed on Macs comes up only beside one, in one event fewer, so that each
  // of the four ends within its limit.
  it.each<[string, number, Start]>([
    ["none started before", 6, {}],
    ["59 started before", 6, { earlier: 59 }],
    ["another running", 5, { beside: true }],
    ["another running and two made before the split", 5, { beside: true, whole: true }],
  ])(
    "never breaks the rule and never leaves a version it may start, %s, %i events",
    async (_name, depths, start) => {
      const events = start.beside ? [...EVENTS, bringing(OTHER), bringing(THIRD)] : EVENTS;
      const wrong: string[] = [];
      let orders = 0;
      let started = 0;
      let reran = 0;
      let deleted = 0;
      let reached = [{ world: worldWith(start), told: [] as string[] }];
      const seen = new Set<string>();
      for (let depth = 0; depth < depths; depth++) {
        const next: typeof reached = [];
        for (const { world, told } of reached)
          for (const [name, act] of events) {
            const after = copyOf(world);
            after.now += MINUTE;
            if (!act(after)) continue;
            orders++;
            const { broken, writes } = await tick(after);
            await freeSpentMemory();
            started += writes.filter((write) => write.startsWith("approve")).length;
            reran += writes.filter((write) => write.startsWith("rerun")).length;
            deleted += writes.filter((write) => write.startsWith("delete")).length;
            const order = [...told, name];
            if (broken.length > 0 && wrong.length < 5)
              wrong.push(`${order.join(", ")}: ${broken.join(", ")}`);
            // Two orders that leave GitHub the same go on the same way, so only one is followed.
            // The last event's worlds go nowhere, and a shape is kept by its hash, so the file holds
            // no more than its share of memory (docs/test-cohorts/file-memory-share.md).
            if (depth === depths - 1) continue;
            const state = createHash("sha256").update(shapeOf(after)).digest("base64");
            if (seen.has(state)) continue;
            seen.add(state);
            next.push({ world: after, told: order });
          }
        reached = next;
      }
      expect(wrong).toEqual([]);
      expect(orders).toBeGreaterThan(1_000);
      expect(started).toBeGreaterThan(0);
      expect(reran).toBeGreaterThan(0);
      expect(deleted > 0).toBe(start.beside === true);
    },
    120_000,
  );
});
