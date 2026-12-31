import { expect, it } from "vitest";
import { writeDiscordMark } from "../scripts/intake/discord-mark.mjs";
import {
  checkWrite,
  type SavedFeedback,
  type SavedIssue,
  type ThreadMessage,
} from "../scripts/intake/feedback-check.mjs";
import {
  ANA,
  answerTo,
  BEN,
  BOT,
  bugDraft,
  CREW,
  idAt,
  issueFrom,
  said,
  type Target,
} from "./helpers/discordFeedbackFixture";

/**
 * Formal verification, bounded check (INF-20737's approved plan, "Machine-checked rules"): the real
 * check before each write, over every order of up to five of the steps below from each start.
 *
 * - No person has more than 3 issues, and nobody together more than 10, filed in any 24 hours.
 * - One matter of one post never has two issues.
 * - A message never gets two answers, nor one written before a newer message was read: anyone's in a
 *   post, and its writer's own in a chat channel, where others talk past a report.
 * - An issue is filed only on a message its report's writer sent after the bot replied to them, and in
 *   a chat channel only when that message replies to the bot (the maintainer's ask-first choice on
 *   INF-20763's card).
 * - An issue another account made changes nothing the check decides, whatever mark it carries.
 */

const HOUR = 3_600_000;
const START = Date.parse("2026-12-20T09:00:00Z");
const LONGEST = 5;

type Filed = { target: Target; person: string; time: number };
type World = {
  now: number;
  ids: number;
  threads: ThreadMessage[][];
  issues: SavedIssue[];
  filed: Filed[];
  planted: SavedIssue[];
  answers: string[];
  chat: boolean;
};

const last = <T>(list: readonly T[]) => list[list.length - 1]!;

function post(world: World, person: string, thread?: ThreadMessage[], replyTo?: string): World {
  const now = world.now + 60_000;
  const message = said(idAt(now, world.ids), person, now, replyTo ? { replyTo } : {});
  const threads = thread
    ? world.threads.map((each) => (each === thread ? [...each, message] : each))
    : [...world.threads, [message]];
  return { ...world, now, ids: world.ids + 1, threads };
}

function decide(
  world: World,
  issues: SavedIssue[],
  thread: ThreadMessage[],
  write: "issue" | "answer",
  target: Target,
  beside: number[] = [],
  yes?: string,
) {
  const saved: SavedFeedback = {
    login: CREW,
    issues,
    comments: null,
    thread,
    posts: world.threads.flat(),
    sent: { total: 0, messages: [] },
  };
  const author = thread.find((message) => message.id === target.message)!.author.id;
  const draft = write === "issue" ? bugDraft(target) : answerTo(target, author);
  return checkWrite({
    write,
    draft,
    target,
    saved,
    beside,
    yes,
    chat: world.chat,
    now: world.now,
    readAt: new Date(world.now).toISOString(),
  });
}

/** One try at a write: the world after it, unchanged when the check holds it. */
function attempt(
  world: World,
  thread: ThreadMessage[],
  write: "issue" | "answer",
  message: ThreadMessage,
  matter = 1,
  beside: number[] = [],
  yes?: ThreadMessage,
): World {
  const target = { thread: thread[0]!.id, message: message.id, matter };
  const decided = (issues: SavedIssue[]) =>
    decide(world, issues, thread, write, target, beside, yes?.id);
  const held = decided([...world.issues, ...world.planted]);
  if (world.planted.length)
    expect(held, "an issue another account made").toEqual(decided(world.issues));
  if (held.length) return world;
  if (write === "answer") {
    const read = people(thread).filter(
      ({ author }) => !world.chat || author.id === message.author.id,
    );
    expect(last(read).id, "answers the newest message").toBe(message.id);
    const now = world.now + 1_000;
    const reply = said(idAt(now, world.ids), BOT, now, { replyTo: message.id });
    return {
      ...world,
      now,
      ids: world.ids + 1,
      answers: [...world.answers, message.id],
      threads: world.threads.map((each) => (each === thread ? [...each, reply] : each)),
    };
  }
  const writer = message.author.id;
  const byId = new Map(thread.map((each) => [each.id, each]));
  expect(yes?.author.id, "its writer agreed").toBe(writer);
  expect(
    thread.some(
      (each) =>
        each.author.id === BOT &&
        byId.get(each.replyTo ?? "")?.author.id === writer &&
        BigInt(each.id) > BigInt(message.id) &&
        BigInt(each.id) < BigInt(yes!.id),
    ),
    "after the bot replied to them",
  ).toBe(true);
  if (world.chat) expect(byId.get(yes!.replyTo ?? "")?.author.id, "replying to the bot").toBe(BOT);
  const number = 100 + world.issues.length;
  return {
    ...world,
    issues: [...world.issues, issueFrom(number, target, world.now)],
    filed: [...world.filed, { target, person: message.author.id, time: world.now }],
  };
}

const people = (thread: ThreadMessage[]) => thread.filter(({ author }) => author.id !== BOT);
/** A send task's filing: the writer's first message is the report, and `yes` the message it names. */
function file(
  world: World,
  thread: ThreadMessage[],
  matter = 1,
  beside: number[] = [],
  from: "writer" | "another" = "writer",
): World {
  const report = thread[0]!;
  const yes = last(
    people(thread).filter(({ author }) => (author.id === report.author.id) === (from === "writer")),
  );
  return yes ? attempt(world, thread, "issue", report, matter, beside, yes) : world;
}
const STEPS: Record<string, (world: World) => World> = {
  "Ana posts": (world) => post(world, ANA),
  "Ben posts": (world) => post(world, BEN),
  "its writer adds a message": (world) =>
    post(world, people(last(world.threads))[0]!.author.id, last(world.threads)),
  "its writer replies to the bot": (world) => {
    const thread = last(world.threads);
    const bot = thread.filter(({ author }) => author.id === BOT).at(-1);
    return bot ? post(world, thread[0]!.author.id, thread, bot.id) : world;
  },
  "another chimes in": (world) => post(world, "200000000000000003", last(world.threads)),
  "file the newest": (world) => file(world, last(world.threads)),
  "file the oldest thread": (world) => file(world, world.threads[0]!),
  "file on another's word": (world) => file(world, last(world.threads), 1, [], "another"),
  "file a second matter": (world) =>
    file(
      world,
      last(world.threads),
      2,
      world.issues.map(({ number }) => number),
    ),
  "answer the newest": (world) =>
    attempt(world, last(world.threads), "answer", last(people(last(world.threads)))),
  "answer its first message": (world) =>
    attempt(world, last(world.threads), "answer", last(world.threads)[0]!),
  "a stranger plants a mark": (world) => {
    const target = {
      thread: last(world.threads)[0]!.id,
      message: last(people(last(world.threads))).id,
      matter: 1,
    };
    return {
      ...world,
      planted: [
        ...world.planted,
        issueFrom(900 + world.planted.length, target, world.now, "someone-else"),
      ],
    };
  },
  "almost a day passes": (world) => ({ ...world, now: world.now + 23 * HOUR }),
};

/** A forum where these people's posts were filed an hour apart, and Ana wrote once more. */
function begin(writers: readonly string[], chat: boolean): World {
  let world: World = {
    chat,
    now: START,
    ids: 0,
    threads: [],
    issues: [],
    filed: [],
    planted: [],
    answers: [],
  };
  for (const writer of writers) {
    world = post({ ...world, now: world.now + HOUR }, writer);
    world = STEPS["answer the newest"]!(world);
    world = STEPS["its writer replies to the bot"]!(world);
    world = file(world, last(world.threads));
  }
  return post(world, ANA);
}
const others = (count: number) => Array.from({ length: count }, (_, i) => `30000000000000000${i}`);
const STARTS = Object.fromEntries(
  [false, true].flatMap((chat) => {
    const where = chat ? "in chat channels" : "in posts";
    return [
      [`empty, ${where}`, begin([], chat)],
      [`two of Ana's, ${where}`, begin([ANA, ANA], chat)],
      [`nine of nine people, ${where}`, begin(others(9), chat)],
    ];
  }),
);

function holds(world: World, order: string) {
  const day = 24 * HOUR;
  for (const { time } of world.filed) {
    const within = world.filed.filter((each) => each.time >= time && each.time < time + day);
    if (within.length > 10) throw new Error(`${order}: ${within.length} issues in a day`);
    for (const { person } of within)
      if (within.filter((each) => each.person === person).length > 3)
        throw new Error(`${order}: more than 3 issues of one person in a day`);
  }
  const matters = world.filed.map(({ target }) => `${target.message}/${target.matter}`);
  if (new Set(matters).size !== matters.length)
    throw new Error(`${order}: one matter has two issues`);
  if (new Set(world.answers).size !== world.answers.length)
    throw new Error(`${order}: one message has two answers`);
}

it.each(Object.entries(STARTS))(
  "keeps every limit, one issue a matter and one answer a message from %s",
  { timeout: 120_000 },
  (start, first) => {
    const reached = { ana: 0, all: 0, answered: 0, held: 0 };
    const walk = (world: World, order: string, depth: number) => {
      holds(world, order);
      reached.ana = Math.max(
        reached.ana,
        world.filed.filter(({ person }) => person === ANA).length,
      );
      reached.all = Math.max(reached.all, world.filed.length);
      reached.answered = Math.max(reached.answered, world.answers.length);
      if (depth === LONGEST) return;
      for (const [name, step] of Object.entries(STEPS)) {
        const next = step(world);
        // A held write changes nothing, so what follows it is the same as in the shorter order without it.
        if (next === world) reached.held += 1;
        else walk(next, `${order} > ${name}`, depth + 1);
      }
    };
    walk(first, start, 0);
    expect(reached.held).toBeGreaterThan(0);
    expect(reached.answered).toBeGreaterThanOrEqual(2);
    // The walk met each limit it checks: Ana reached three, and the crew ten.
    if (start.startsWith("two of Ana's")) expect(reached.ana).toBeGreaterThanOrEqual(3);
    if (start.startsWith("nine of nine people")) expect(reached.all).toBeGreaterThanOrEqual(10);
    if (start.startsWith("empty")) expect(reached.all).toBeGreaterThanOrEqual(1);
  },
);

// The same plan: an outcome or a question goes back to its thread once, whatever two send tasks do.
it("tells a thread one outcome at most once in every order of two send tasks' claims and sends", () => {
  const thread = [said(idAt(START), ANA, START)];
  const target = { thread: thread[0]!.id, message: thread[0]!.id, matter: 1 };
  const told = "outcome:5550001";
  type Told = { issue: SavedIssue; thread: ThreadMessage[]; read: [SavedIssue, SavedIssue] };
  const steps = ["read 0", "read 1", "claim 0", "claim 1", "send 0", "send 1"];
  let most = 0;
  const walk = (at: Told, depth: number) => {
    const sent = at.thread.length - 1;
    expect(sent).toBeLessThanOrEqual(1);
    most = Math.max(most, sent);
    if (depth === 6) return;
    for (const step of steps) {
      const [act, task] = step.split(" ") as [string, "0" | "1"];
      const mine = at.read[Number(task)]!;
      const saved = {
        login: CREW,
        issues: [mine],
        comments: null,
        thread: at.thread,
        posts: [],
        sent: { total: 0, messages: [] },
      };
      const common = {
        target,
        saved,
        issue: mine.number,
        told,
        now: START + HOUR,
        readAt: new Date(START + HOUR).toISOString(),
      };
      if (act === "read")
        walk(
          {
            ...at,
            read: at.read.map((each, i) => (i === Number(task) ? at.issue : each)) as Told["read"],
          },
          depth + 1,
        );
      else if (act === "claim") {
        const body = mine.body!.replace(/<!--.*-->/, writeDiscordMark({ ...target, told: [told] }));
        if (checkWrite({ ...common, write: "claim", draft: { body } }).length) continue;
        const issue = { ...at.issue, body };
        walk(
          {
            ...at,
            issue,
            read: at.read.map((each, i) => (i === Number(task) ? issue : each)) as Told["read"],
          },
          depth + 1,
        );
      } else {
        const draft = {
          channel: target.thread,
          content: "The crew has read this one and decided against it.",
        };
        if (checkWrite({ ...common, write: "relay", draft }).length) continue;
        walk(
          {
            ...at,
            thread: [...at.thread, said(idAt(START, 1), BOT, START, { content: draft.content })],
          },
          depth + 1,
        );
      }
    }
  };
  const issue = issueFrom(7, target, START);
  walk({ issue, thread, read: [issue, issue] }, 0);
  expect(most).toBe(1);
});
