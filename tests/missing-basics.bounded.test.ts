/**
 * Two rules of INF-20364's approved plan, part 1, that must hold in every order of events: GitHub's
 * script "posts one comment a version, only on an accepted pull request", with none on a version a
 * review gave back beside its run card (docs/outside-intake.md, "The review"), and the silence timer
 * "reminds after 14 days and closes 14 days later" only while it is the author's turn, an idle draft
 * the same way, while "one that passed review never closes over a conflict: the crew brings main in
 * after 14 days". Each check runs the shipped scripts over every order of events up to a length, on
 * one pull request in memory, and works out what may happen from those words, never from the scripts.
 */

import { describe, expect, it } from "vitest";
import { type AskFacts, askVerdict, postBasics } from "../scripts/intake/basics-post.mjs";
import { handBackMark } from "../scripts/intake/outside.mjs";
import { passMark, syncWaiting } from "../scripts/intake-labels.mjs";
import { applyMark } from "../scripts/triage-mark.mjs";
import { recheckTurns } from "../scripts/turn-labels.mjs";
import { tick } from "../scripts/waiting-on-author.mjs";
import { AUTHOR, BOT, CREWMATE_LINE, MAINTAINER, NUMBER, TurnWorld } from "./helpers/turnWorld";

const DAY = 24 * 60;
const repo = { owner: "infinitary-labs", repo: "infinitary-apps" };
const core = {
  info: () => undefined,
  setFailed: (why: string) => {
    throw new Error(why);
  },
  summary: { addRaw: () => undefined, write: async () => undefined },
};
const mark = (disposition: string) =>
  `${CREWMATE_LINE}\n\nRead.\n\n<!-- infinitary-triage v1 disposition=${disposition} -->`;

/** What the plan's words need of the item, kept event by event. */
type Told = {
  accepted: boolean;
  draft: boolean;
  requiredFails: boolean;
  /** When a request that still stands was made, in minutes, or null. */
  asked: number | null;
  /** The request asks for main alone, on a version a review passed. */
  onlyMain: boolean;
  passed: boolean;
  /** The version a review gave back beside its run card, or null. */
  givenBack: string | null;
  crewPushed: boolean;
  /** The author wrote something since the last answer. */
  words: boolean;
  /** Since when a failing required check waits on the author: the newest version, or the newest answer since. */
  failingSince: number;
  /** When its author last did anything, or the crew last answered or pushed. */
  news: number;
  reminded: number | null;
  /** When its author last marked it as a draft or as ready, which starts any wait again. */
  toggled: number;
};
type Step = {
  name: string;
  happen: (world: TurnWorld, told: Told, at: number) => Promise<unknown> | unknown;
};

const says = (world: TurnWorld, who: typeof AUTHOR, body: string) =>
  applyMark({
    github: world.client(),
    context: world.commentEvent(world.comment(who, body)),
    core,
  });
const pushes = (world: TurnWorld, sender: typeof AUTHOR, state: "success" | "failure") => {
  world.push(state);
  return syncWaiting({ github: world.client(), context: world.pullEvent(sender) });
};
const newVersion = (told: Told, at: number) =>
  Object.assign(told, {
    asked: null,
    onlyMain: false,
    passed: false,
    crewPushed: false,
    requiredFails: false,
    failingSince: at,
    news: at,
  });

const STEPS: Step[] = [
  {
    name: "the crew accepts it",
    happen: (world, told, at) => {
      Object.assign(told, {
        accepted: true,
        asked: null,
        onlyMain: false,
        words: false,
        failingSince: at,
        news: at,
      });
      return says(world, MAINTAINER, mark("accepted"));
    },
  },
  {
    name: "the crew asks for changes",
    happen: (world, told, at) => {
      Object.assign(told, { asked: at, onlyMain: false, passed: false, words: false, news: at });
      return says(world, MAINTAINER, mark("changes-requested"));
    },
  },
  {
    name: "a review passes the version",
    happen: (world, told) => {
      told.passed = true;
      // A pass while a request stands says nothing of that request, but the version it asks about passed.
      told.onlyMain = told.asked !== null && lastAskIsBasics(world);
      return says(
        world,
        MAINTAINER,
        `${CREWMATE_LINE}\n\nNothing to change.\n\n${passMark(world.head.sha)}`,
      );
    },
  },
  {
    name: "a review shows its run card",
    happen: (world, told, at) => {
      Object.assign(told, {
        accepted: true,
        asked: null,
        onlyMain: false,
        givenBack: world.head.sha,
        words: false,
        failingSince: at,
        news: at,
      });
      return says(
        world,
        MAINTAINER,
        `${CREWMATE_LINE}\n\nNothing waits on you.\n\n${handBackMark(world.head.sha)}\n<!-- infinitary-triage v1 disposition=accepted -->`,
      );
    },
  },
  {
    name: "the author comments",
    happen: (world, told, at) => {
      Object.assign(told, {
        asked: null,
        onlyMain: false,
        words: true,
        failingSince: at,
        news: at,
      });
      return says(world, AUTHOR, "It is there now.");
    },
  },
  {
    name: "the author pushes",
    happen: (world, told, at) => {
      newVersion(told, at);
      return pushes(world, AUTHOR, "success");
    },
  },
  {
    name: "the author pushes a version whose required check fails",
    happen: (world, told, at) => {
      newVersion(told, at);
      told.requiredFails = true;
      return pushes(world, AUTHOR, "failure");
    },
  },
  {
    name: "the author marks it as a draft",
    happen: (world, told, at) => {
      Object.assign(told, { draft: true, news: at, toggled: at });
      world.draftedBy(AUTHOR, true);
    },
  },
  {
    name: "the author marks it ready",
    happen: (world, told, at) => {
      Object.assign(told, { draft: false, news: at, toggled: at });
      world.draftedBy(AUTHOR, false);
    },
  },
  {
    name: "the crew pushes an update",
    happen: (world, told, at) => {
      newVersion(told, at);
      told.crewPushed = true;
      world.comment(
        MAINTAINER,
        `Brought up to date.\n<!-- infinitary-crew-update v1 from=${world.head.sha} to=${world.nextSha()} -->`,
      );
      return pushes(world, MAINTAINER, "success");
    },
  },
];

const askedOf = (world: TurnWorld) =>
  world.comments.filter(
    ({ user, body }) => user === BOT && body.startsWith("<!-- infinitary-basics v1 sha="),
  );
const lastAskIsBasics = (world: TurnWorld) =>
  world.comments.findLast(({ body }) => /disposition=(changes-requested|needs-info)/.test(body)) ===
  askedOf(world).at(-1);
const versionOf = (body: string) => /sha=([0-9a-f]{40})/.exec(body)![1]!;

/** GitHub's script over what it read of the version `head`, which conflicts with main. */
const ask = (world: TurnWorld, head: string) =>
  postBasics({
    github: world.client(),
    context: { repo },
    core,
    findings: [
      { number: NUMBER, head, askable: true, missing: { conflict: { files: ["src/a.ts"] } } },
    ],
    crewmateLine: CREWMATE_LINE,
    now: () => Date.parse(world.now),
    pause: async () => undefined,
  });

const start = (): { world: TurnWorld; told: Told } => ({
  world: new TurnWorld("pull"),
  told: {
    accepted: false,
    draft: false,
    requiredFails: false,
    asked: null,
    onlyMain: false,
    passed: false,
    givenBack: null,
    crewPushed: false,
    words: false,
    failingSince: 0,
    news: 0,
    reminded: null,
    toggled: 0,
  },
});

/** Every order of `steps` from one to `most` long. */
function* orders<T>(
  steps: readonly T[],
  most: number,
  so: readonly T[] = [],
): Generator<readonly T[]> {
  if (so.length > 0) yield so;
  if (so.length < most) for (const step of steps) yield* orders(steps, most, [...so, step]);
}

describe("GitHub's one comment a version", () => {
  it("is posted exactly when every condition of the rule holds, in all 8,192 combinations", () => {
    const must: Required<AskFacts> = {
      on: true,
      open: true,
      toMain: true,
      reachable: true,
      accepted: true,
      draft: false,
      sameVersion: true,
      ours: true,
      answeredHere: false,
      said: false,
      crewUpdate: false,
      approved: false,
      lacks: true,
    };
    const names = Object.keys(must) as (keyof AskFacts)[];
    let posted = 0;
    for (let bits = 0; bits < 2 ** names.length; bits++) {
      const facts = Object.fromEntries(
        names.map((name, at) => [name, Boolean(bits & (2 ** at))]),
      ) as Required<AskFacts>;
      const all = names.every((name) => facts[name] === must[name]);
      if (all) posted++;
      expect(askVerdict(facts) === null, JSON.stringify(facts)).toBe(all);
    }
    expect(posted).toBe(1);
  });

  it("holds over every order of up to four events, with the script run after each on what it read before it", async () => {
    const wrong: string[] = [];
    let posted = 0;
    let cases = 0;
    for (const order of orders(STEPS, 4)) {
      cases++;
      const { world, told } = start();
      const story: string[] = [];
      for (const step of order) {
        const read = world.head.sha;
        world.tick();
        await step.happen(world, told, Date.parse(world.now) / 60_000);
        story.push(step.name);
        // Once on the version read before the event, and twice on the one it left.
        for (const head of [read, world.head.sha, world.head.sha]) {
          const before = askedOf(world).length;
          world.tick();
          await ask(world, head);
          const made = askedOf(world).slice(before);
          const may =
            told.accepted &&
            !told.draft &&
            !told.requiredFails &&
            told.asked === null &&
            !told.crewPushed &&
            head === world.head.sha &&
            head !== told.givenBack &&
            askedOf(world).filter(({ body }) => versionOf(body) === head).length === made.length;
          const at = `${story.join(", then ")}, ${head === read ? "read before" : "read after"}`;
          if (made.length > (may ? 1 : 0)) wrong.push(`${at}: posted`);
          for (const { body } of made) {
            posted++;
            if (versionOf(body) !== world.head.sha) wrong.push(`${at}: posted on an older version`);
            Object.assign(told, {
              asked: Date.parse(world.now) / 60_000,
              onlyMain: told.passed,
              words: false,
            });
            if (!world.labels.has("waiting on author")) wrong.push(`${at}: posted with no label`);
          }
        }
      }
      const versions = askedOf(world).map(({ body }) => versionOf(body));
      if (new Set(versions).size !== versions.length)
        wrong.push(`${story.join(", then ")}: two comments on one version`);
    }
    expect(wrong.slice(0, 5), `${wrong.length} of ${cases}`).toEqual([]);
    expect(cases).toBe(STEPS.length + STEPS.length ** 2 + STEPS.length ** 3 + STEPS.length ** 4);
    expect(posted).toBeGreaterThan(1_000);
  }, 60_000);
});

describe("the silence timer", () => {
  /** Since when the author has been waited on, by the plan's words, or null. */
  const waitsSince = (told: Told, at: number) => {
    if (told.requiredFails) return Math.max(told.failingSince, told.toggled);
    if (told.asked !== null) return Math.max(told.asked, told.toggled);
    return told.draft && !told.words && at - told.news >= 14 * DAY ? told.news : null;
  };

  it("holds over every order of up to four events a week apart, and five silent weeks after", async () => {
    const wrong: string[] = [];
    const seen = { reminded: 0, closed: 0, handedBack: 0, open: 0 };
    let cases = 0;
    const asks: Step = {
      name: "GitHub asks for main",
      happen: async (world, told, at) => {
        const before = askedOf(world).length;
        await ask(world, world.head.sha);
        if (askedOf(world).length > before)
          Object.assign(told, { asked: at, onlyMain: told.passed, words: false, news: at });
      },
    };
    const silent: Step = { name: "nothing", happen: () => undefined };
    for (const order of orders([...STEPS, asks], 4)) {
      cases++;
      const { world, told } = start();
      told.news = told.failingSince = Date.parse(world.now) / 60_000;
      const story: string[] = [];
      for (const step of [...order, silent, silent, silent, silent, silent]) {
        if (world.state === "closed") break;
        world.tick();
        await step.happen(world, told, Date.parse(world.now) / 60_000);
        story.push(step.name);
        const context = { repo };
        const recheck = () =>
          recheckTurns({
            github: world.client(),
            context,
            core,
            crewmateLine: CREWMATE_LINE,
            now: () => Date.parse(world.now),
          });
        await recheck();
        world.tick(7 * DAY);
        const now = Date.parse(world.now) / 60_000;
        await recheck();
        const done = await tick({
          github: world.client(),
          context,
          core,
          now: () => new Date(world.now),
        });
        const since = waitsSince(told, now);
        if (since === null || told.reminded === null || told.reminded < since) told.reminded = null;
        const due = since !== null && now - (told.reminded ?? since) >= 14 * DAY;
        const expected = !due
          ? "open"
          : told.onlyMain && told.asked !== null && !told.requiredFails
            ? "handedBack"
            : told.reminded === null
              ? "reminded"
              : "closed";
        const did = done.reminded.length
          ? "reminded"
          : done.closed.length
            ? "closed"
            : done.handedBack.length
              ? "handedBack"
              : "open";
        seen[did]++;
        if (did !== expected) {
          wrong.push(`${story.join(", then ")}: ${did}, not ${expected}`);
          break;
        }
        if (did === "reminded") told.reminded = now;
        if (did === "handedBack")
          Object.assign(told, {
            asked: null,
            onlyMain: false,
            accepted: true,
            words: false,
            news: now,
            reminded: null,
          });
        if (did === "closed" && !world.labels.has("closed by timer"))
          wrong.push(`${story.join(", then ")}: closed with no label`);
      }
    }
    expect(wrong.slice(0, 5), `${wrong.length} of ${cases}`).toEqual([]);
    expect(cases).toBe(11 + 11 ** 2 + 11 ** 3 + 11 ** 4);
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(50);
  }, 120_000);
});
