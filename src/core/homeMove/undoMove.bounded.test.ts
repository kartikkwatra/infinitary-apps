import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { HOME_ABANDON_ORDER, type HomeMoveOrderChannel } from "@shared/homeMove";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import type { FileStep, FileWatch } from "../../../tests/helpers/fileSteps";
import {
  destination,
  finished,
  move,
  oldHome,
  ownRecord,
  sh,
} from "../../../tests/helpers/homeMoveHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  CODEX,
  DEVICE,
  row,
  serviceFolder,
  writeJson,
} from "../../../tests/helpers/workTakeoverWorld";
import { encodeClaudeProjectDir } from "../claude/claudeTranscript";
import { writeHomeNumber } from "../devices/homeNumber";
import { openDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import type { IncomingHomeMove } from "./arriving";
import { arrivingHere, OPENED_FILE, openArriving } from "./arrivingState";
import { HOME_ARRIVING_DIR, MADE_SINCE_DIR, MOVED_AWAY_DIR } from "./record";

/**
 * Outside issue #2774: while a move was stuck half way, the app opened on
 * the new computer ran a second first mate on the record the move had
 * placed, and the undo that followed deleted what that first mate wrote and
 * said nothing was lost. The rules, from that report and `docs/devices.md`,
 * "The app while a move is placed", checked on the real destination code:
 *
 * 1. A first mate starts only on a record that is whole: this computer's
 *    own, or the one the move placed, before an undo of it began.
 * 2. An undo deletes nothing a first mate wrote there.
 * 3. An undo cut short anywhere and run again leaves every file this
 *    computer held before the move as it was, and no file of the move's
 *    beside them.
 * 4. An undo answers that it kept nothing only when no first mate opened
 *    the record, and nothing is then left of the move here.
 * 5. An undo the system refuses a file says which, keeps rules 1 and 2
 *    meanwhile, and finishes once it is let go of.
 *
 * Bounded checks, from one real move of a record with a task, two projects,
 * a Claude conversation and a work service's sign-ins handed over: the work
 * service ending before every change the arrive makes, and before every
 * change its undo makes, up to `RESTARTS` times over; each file there held
 * in turn, as Windows holds one another program has open; and every order
 * in which a start and an undo can take their steps.
 */

const files = await vi.hoisted(async () =>
  (await import("../../../tests/helpers/fileSteps")).fileSteps(),
);

vi.mock("../plainFs", () => files.plainFs());

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const TIMEOUT_MS = 90_000;
/** How many times over the work service ends part way through one undo. */
const RESTARTS = 2;

/** Every file and link under a folder, by its path there with `/`, with what it holds. */
type Files = ReadonlyMap<string, string>;

/** Git's object stores are left out: a project goes whole, and its other files say where it went. */
function filesOf(root: string): Files {
  const found = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (path.endsWith(`${sep}.git${sep}objects`)) continue;
      if (entry.isDirectory()) walk(path);
      else
        found.set(
          relative(root, path).split(sep).join("/"),
          entry.isSymbolicLink()
            ? `link ${readlinkSync(path)}`
            : createHash("sha256").update(readFileSync(path)).digest("hex"),
        );
    }
  };
  walk(root);
  return found;
}

/**
 * Copies a folder as it stands, times and links as they are. A git that copies
 * a project there meanwhile removes files of its own between two looks, which
 * `cpSync` stops at.
 */
function copyTo(from: string, to: string): void {
  mkdirSync(to, { mode: lstatSync(from).mode & 0o777 });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const [path, copy] = [join(from, entry.name), join(to, entry.name)];
    try {
      if (entry.isDirectory()) copyTo(path, copy);
      else if (entry.isSymbolicLink()) symlinkSync(readlinkSync(path), copy);
      else {
        const { atime, mtime } = lstatSync(path);
        copyFileSync(path, copy, constants.COPYFILE_FICLONE);
        utimesSync(copy, atime, mtime);
      }
    } catch (caught) {
      if ((caught as NodeJS.ErrnoException).code !== "ENOENT") throw caught;
    }
  }
}

/** What a move left on the computer it goes to, each state of it a copy put back at the same place. */
type Moved = {
  root: string;
  homeData: string;
  move: string;
  /** A work service started there anew, whose first mate does not start. */
  service: () => IncomingHomeMove;
  /** What the computer held before the move. */
  own: Files;
  /** The record placed whole, no first mate on it yet: a copy, and what it holds. */
  placed: { copy: string; files: Files };
  /** The same once a first mate opened it and wrote there. */
  opened: { copy: string; files: Files };
  /** A copy before each change the arrive made until its first mate started, and that change. */
  arriving: { copy: string; before: string }[];
};

/** The files of a state that are not the move's own waiting ones. */
function standing(all: Files): Files {
  const waiting = `data/work/${HOME_ARRIVING_DIR}/`;
  return new Map([...all].filter(([path]) => !path.startsWith(waiting)));
}

const same = (one: Files, other: Files) =>
  one.size === other.size && [...one].every(([path, holds]) => other.get(path) === holds);

/** One real move to a computer with a first mate's record and a work service of its own. */
async function moveHere(): Promise<Moved> {
  const copies = scratchDir("infinitary-undo-move-copies-");
  let count = 0;
  let root = "";
  const copy = () => {
    const to = join(copies, String(count++));
    files.unseen(() => copyTo(root, to));
    return to;
  };

  const old = oldHome();
  const shop = join(old.homeDir, "code", "shop");
  mkdirSync(shop, { recursive: true });
  sh(shop, "init", "-q", "-b", "main");
  sh(shop, "config", "user.email", "test@example.com");
  sh(shop, "config", "user.name", "Test");
  sh(shop, "commit", "-q", "--allow-empty", "-m", "first");
  const conversation = join("projects", encodeClaudeProjectDir(join(old.userData, "firstmate")));
  mkdirSync(join(old.homeDir, ".claude", conversation), { recursive: true });
  writeFileSync(join(old.homeDir, ".claude", conversation, "talk.jsonl"), '{"said":"before"}\n');

  const arriving: Moved["arriving"] = [];
  const started = deferred<void>();
  const firstMateStarts = async (): Promise<boolean> => {
    started.resolve();
    return new Promise<boolean>(() => {});
  };
  const to = destination(
    firstMateStarts,
    undefined,
    undefined,
    (homeData) => ({
      workDir: join(homeData, "work"),
      deviceId: () => DEVICE,
      stop: async () => {},
      resume: () => {},
      finished: () => {},
    }),
    undefined,
    (homeDir) => join(homeDir, ".claude"),
  );
  root = to.root;
  const { homeData, homeDir } = to;
  ownRecord(to);
  mkdirSync(join(homeData, "crewmates", "own-1", "sessions"), { recursive: true });
  writeFileSync(join(homeData, "crewmates", "own-1", "sessions", "one.jsonl"), '{"own":1}\n');
  writeHomeNumber(join(homeData, "devices"), 1);
  serviceFolder(join(homeData, "work"));
  const own = filesOf(root);

  let settled = false;
  const { outgoing } = move(old, to, {
    claudeDir: join(old.homeDir, ".claude"),
    projects: () => [
      { id: "r1", path: old.project },
      { id: "r2", path: shop },
    ],
    ask: async (_id, channel, args) => {
      // Once the first mate starts, the old home hears nothing more and asks nothing more.
      if (settled) return new Promise(() => {});
      try {
        const asked = to.incoming.answer(
          channel as HomeMoveOrderChannel,
          JSON.parse(JSON.stringify(args)),
        );
        return JSON.parse(JSON.stringify(await asked));
      } catch (caught) {
        started.reject(caught as Error);
        throw caught;
      }
    },
  });
  await files.watching(
    {
      change: ({ call, path }) => {
        // The arrive's changes begin with its mark; what came before only arrived.
        if (!path.startsWith(root)) return;
        if (!arriving.length && !path.includes("arriving.json.")) return;
        arriving.push({ copy: copy(), before: `${call} ${relative(root, path)}` });
      },
    },
    async () => {
      await outgoing.start("mini");
      await started.promise;
    },
  );
  settled = true;
  const [id] = readdirSync(join(homeData, "work", HOME_ARRIVING_DIR));
  const at = { root, homeData, move: id as string, own } as Moved;
  at.service = () => to.incomingAt(async () => false);
  at.arriving = arriving;
  // Git's sample hooks are files no rule is about, in every copy below.
  for (const project of [join(homeData, "fleet", "website"), join(homeDir, "code", "shop")])
    rmSync(join(project, ".git", "hooks"), { recursive: true });
  const placed = copy();
  at.placed = { copy: placed, files: standing(filesOf(placed)) };

  // The app opens on it, and its first mate and crew work: a new task, a changed conversation and
  // project, a sign-in made and one renewed. Its database is still open as the undo begins.
  expect(await openArriving(homeData)).toBeNull();
  const db = openDatabase(homeData);
  seedTask(new TaskService({ db }), {
    id: "made-here",
    title: "Asked on the new computer",
    status: "idle",
  });
  appendFileSync(join(homeData, "crewmates", "task-1", "sessions", "one.jsonl"), '{"b":2}\n');
  mkdirSync(join(homeData, "crewmates", "made-here", "evidence"), { recursive: true });
  writeFileSync(join(homeData, "crewmates", "made-here", "evidence", "review.txt"), "A review\n");
  const landed = join("projects", encodeClaudeProjectDir(join(homeData, "firstmate")));
  appendFileSync(join(homeDir, ".claude", landed, "talk.jsonl"), '{"said":"here"}\n');
  writeFileSync(join(homeData, "fleet", "website", "README.md"), "website, edited here\n");
  writeFileSync(join(homeDir, "code", "shop", "notes.txt"), "untracked, written here\n");
  writeJson(join(homeData, "accounts", "registry.json"), {
    version: 1,
    accounts: [row("svc-codex", CODEX, "b@x"), row("made-here", CODEX, "new@x")],
    pins: {},
  });
  writeJson(join(homeData, "forges", "gitlab.com", "sign-in.json"), { from: "renewed here" });
  const opened = copy();
  db.close();
  at.opened = { copy: opened, files: standing(filesOf(opened)) };
  return at;
}

/** Puts a state back at its place. */
function putBack(at: Moved, copy: string): void {
  rmSync(at.root, { recursive: true, force: true });
  copyTo(copy, at.root);
}

/** What the first mate wrote: each file it made or changed, by what it holds. */
function writtenIn(at: Moved): Map<string, string> {
  return new Map(
    [...at.opened.files]
      .filter(([path, holds]) => at.placed.files.get(path) !== holds)
      .map(([path, holds]) => [holds, path]),
  );
}

type Answer = { dropped: boolean; held?: { path: string }; kept?: { dir: string } | null };

function abandon(at: Moved, service: IncomingHomeMove): Promise<Answer> {
  return service.answer(HOME_ABANDON_ORDER, [{ move: at.move }]) as Promise<Answer>;
}

/** Rule 3, as a state stands: what is not as this computer held it before the move. */
function notAsItWas(at: Moved, now: Files, wrote: boolean): string[] {
  const broken: string[] = [];
  // A sign-in the hand-over lent the first mate goes back as the first mate left it.
  const written = writtenIn(at);
  for (const [path, holds] of at.own) {
    const is = now.get(path);
    if (is !== holds && !(wrote && is && written.has(is)))
      broken.push(`rule 3: ${path} is ${is ? "changed" : "gone"}`);
  }
  for (const path of now.keys())
    if (!at.own.has(path) && !path.startsWith(keptIn(at)))
      broken.push(`rule 3: ${path} of the move is left`);
  return broken;
}

/** Where an undo keeps what a first mate wrote, by its path in `Files`. */
const keptIn = (at: Moved) => `data/${MOVED_AWAY_DIR}/${at.move}/`;

/** Whether a record stands whole: the one the move placed, or this computer's own. */
function isWhole(at: Moved, now: Files, wrote: boolean): boolean {
  return same(now, wrote ? at.opened.files : at.placed.files) || !notAsItWas(at, now, wrote).length;
}

/** Rule 1, as a state stands: whether a first mate may start on it. */
async function startsOnlyOnAWhole(at: Moved, wrote: boolean): Promise<string[]> {
  if (await arrivingHere(at.homeData)) {
    const note = join(at.homeData, "work", HOME_ARRIVING_DIR, at.move, OPENED_FILE);
    const noted = existsSync(note);
    const refused = await openArriving(at.homeData);
    return refused && existsSync(note) === noted
      ? []
      : ["rule 1: a start noted that it opens a record it may not"];
  }
  return isWhole(at, standing(filesOf(at.root)), wrote)
    ? []
    : ["rule 1: a first mate may start on a record half placed or half taken back"];
}

/** Rule 2, as a state stands. */
function nothingLost(at: Moved, now: Files): string[] {
  const held = new Set(now.values());
  return [...writtenIn(at)]
    .filter(([holds]) => !held.has(holds))
    .map(([, path]) => `rule 2: ${path} is lost as it was written here`);
}

/** Rules 2 to 4, once an undo answered. */
async function leftAsItWas(at: Moved, answer: Answer, wrote: boolean): Promise<string[]> {
  if (!answer.dropped) return [`rule 5: it did not finish: ${JSON.stringify(answer)}`];
  const now = filesOf(at.root);
  const broken = [...(wrote ? nothingLost(at, now) : []), ...notAsItWas(at, now, wrote)];
  const kept = [...now.keys()].filter((path) => path.startsWith(keptIn(at)));
  if (wrote && answer.kept?.dir !== join(at.homeData, MOVED_AWAY_DIR, at.move))
    broken.push(`rule 4: it said it kept ${JSON.stringify(answer.kept)}`);
  if (!wrote && answer.kept !== null)
    broken.push("rule 4: it said it kept something no first mate wrote");
  if (!wrote && kept.length) broken.push(`rule 4: it kept ${kept[0]} and said nothing`);
  if (await openArriving(at.homeData))
    broken.push("rule 1: no first mate starts once it is undone");
  return broken;
}

/** What tells two states apart: large files by size and time, which a copy keeps, and the rest by what they hold. */
function keyOf(root: string): string {
  const hash = createHash("sha256");
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "objects") walk(path);
        continue;
      }
      const { size, mtimeMs } = lstatSync(path);
      // A private write's new file has a random name until it is moved into place.
      hash.update(relative(root, path).replace(/\.[0-9a-f]{12}\.tmp$/, ".tmp"));
      if (size > 32_768 || entry.isSymbolicLink()) hash.update(` ${size} ${mtimeMs}\n`);
      else hash.update(readFileSync(path));
    }
  };
  walk(root);
  return hash.digest("hex");
}

/**
 * Undoes the move from `start`, the work service ending before every change
 * the undo makes and starting again, up to `restarts` times over: each state
 * an end leaves is a copy of the folders between two changes, taken once.
 * `refuses` stands in for what the system answers a change.
 */
async function undoneFromEverywhere(
  at: Moved,
  start: string,
  wrote: boolean,
  { restarts = RESTARTS, refuses }: { restarts?: number; refuses?: FileWatch["change"] } = {},
) {
  const broken: string[] = [];
  const seen = new Set<string>();
  const copies = scratchDir("infinitary-undo-move-states-");
  const states: { copy: string; ended: string[] }[] = [{ copy: start, ended: [] }];
  let undone = 0;
  for (let state = states.shift(); state; state = states.shift()) {
    const { copy, ended } = state;
    putBack(at, copy);
    if (copy !== start) rmSync(copy, { recursive: true, force: true });
    const say = (line: string) =>
      broken.push(
        `${ended.length ? `ended before ${ended.join(", then before ")}` : "at once"}: ${line}`,
      );
    for (const line of await startsOnlyOnAWhole(at, wrote)) say(line);
    const service = at.service();
    const answer = await files.watching(
      {
        change: (step) => {
          refuses?.(step);
          const { call, path } = step;
          if (ended.length === restarts || !path.startsWith(at.root)) return;
          files.unseen(() => {
            const key = keyOf(at.root);
            if (seen.has(key)) return;
            seen.add(key);
            const next = join(copies, String(seen.size));
            copyTo(at.root, next);
            states.push({ copy: next, ended: [...ended, `${call} ${relative(at.root, path)}`] });
          });
        },
      },
      async () => {
        service.holdsHandOver();
        return abandon(at, service);
      },
    );
    await service.drain();
    for (const line of await leftAsItWas(at, answer, wrote)) say(line);
    undone += 1;
  }
  return { broken, undone };
}

describe("a move taken back on the computer it was going to (#2774)", () => {
  let at: Moved;
  beforeAll(async () => {
    at = await moveHere();
  }, TIMEOUT_MS);

  it(
    "starts no first mate while it is placed, and leaves the computer as it was, ended before any change the arrive makes",
    async () => {
      const broken: string[] = [];
      for (const { copy, before } of at.arriving) {
        putBack(at, copy);
        const lines = await startsOnlyOnAWhole(at, false);
        const service = at.service();
        service.holdsHandOver();
        lines.push(...(await leftAsItWas(at, await abandon(at, service), false)));
        await service.drain();
        for (const line of lines) broken.push(`ended before ${before}: ${line}`);
      }
      expect(broken).toEqual([]);
      expect(at.arriving.length).toBeGreaterThan(30);
    },
    TIMEOUT_MS,
  );

  it.each([
    ["a first mate opened it and wrote there", true],
    ["no first mate opened it", false],
  ])(
    `loses nothing and leaves the computer as it was where %s, ended before any change of its undo, up to ${RESTARTS} times over`,
    async (_who, wrote) => {
      const start = wrote ? at.opened.copy : at.placed.copy;
      const { broken, undone } = await undoneFromEverywhere(at, start, wrote);
      expect(broken).toEqual([]);
      expect(undone).toBeGreaterThan(30);
    },
    TIMEOUT_MS,
  );

  it(
    "loses nothing of a project on another disk, ended before any change of its undo",
    async () => {
      const shop = join(at.root, "home", "code", "shop");
      expect(
        at.opened.files.has(relative(at.root, join(shop, "notes.txt")).split(sep).join("/")),
      ).toBe(true);
      let refused = 0;
      // As every system answers a rename from one disk to another.
      const refuses = ({ call, path, to }: FileStep) => {
        if (call !== "rename" || path !== shop || !to?.includes(MOVED_AWAY_DIR)) return;
        refused += 1;
        throw Object.assign(new Error(`EXDEV: cross-device link not permitted, ${path}`), {
          code: "EXDEV",
          path,
        });
      };
      const { broken, undone } = await undoneFromEverywhere(at, at.opened.copy, true, {
        restarts: 1,
        refuses,
      });
      expect(broken).toEqual([]);
      expect(refused).toBeGreaterThan(0);
      expect(undone).toBeGreaterThan(10);
    },
    TIMEOUT_MS,
  );

  it(
    "keeps what an earlier version placed, whose first mate may have written there with no note",
    async () => {
      putBack(at, at.opened.copy);
      const dir = join(at.homeData, "work", HOME_ARRIVING_DIR, at.move);
      const { guarded: _guarded, ...earlier } = JSON.parse(
        readFileSync(join(dir, "arriving.json"), "utf8"),
      ) as Record<string, unknown>;
      writeJson(join(dir, "arriving.json"), earlier);
      rmSync(join(dir, OPENED_FILE));
      const service = at.service();
      const answer = await abandon(at, service);
      await service.drain();
      expect(await leftAsItWas(at, answer, true)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  // The review of #2774's fix: a mark a power cut left empty kept the app from ever starting again.
  it.each([
    ["taken back", false],
    ["that arrives", true],
  ])(
    "has each mark of a move %s on the drive before it takes its place, so a power cut leaves none empty",
    async (_how, arrives) => {
      const to = destination(async () => arrives);
      const { outgoing, progress } = move(oldHome(), to);
      const marks: FileStep[] = [];
      await files.watching(
        {
          change: (step) => {
            if (step.call === "rename" && /arriv(?:ing|ed)\.json$/.test(step.to ?? ""))
              marks.push(step);
          },
        },
        async () => {
          await outgoing.start("mini");
          expect(await finished(progress)).toMatchObject({ stage: arrives ? "moved" : "failed" });
        },
      );
      expect(marks.filter((step) => !step.flushed)).toEqual([]);
      expect(marks.some((step) => step.to?.endsWith("arrived.json"))).toBe(arrives);
      expect(marks.length).toBeGreaterThan(2);
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the record the first mate wrote so that it opens again",
    async () => {
      putBack(at, at.opened.copy);
      const service = at.service();
      const { kept } = await abandon(at, service);
      await service.drain();
      const db = openDatabase(join(kept?.dir as string, MADE_SINCE_DIR));
      try {
        expect(new TaskService({ db }).get("made-here")?.title).toBe("Asked on the new computer");
      } finally {
        db.close();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "names each file the system holds in turn, loses nothing meanwhile, and finishes once it is let go of",
    async () => {
      const broken: string[] = [];
      let stuck = 0;
      const within = (path: string, file: string) => path === file || file.startsWith(path + sep);
      for (const wrote of [true, false]) {
        const start = wrote ? at.opened : at.placed;
        for (const path of start.files.keys()) {
          if (path.includes("/.git/") && !path.endsWith("/.git/HEAD")) continue;
          const file = join(at.root, ...path.split("/"));
          putBack(at, start.copy);
          const say = (line: string) =>
            broken.push(`${path} held, ${wrote ? "written on" : "not opened"}: ${line}`);
          const service = at.service();
          // As Windows answers for a file another program has open: no move or removal of it, or of a
          // folder it is in, and nothing moved over it, while it can still be read and written.
          const held = await files.watching(
            {
              change: (step) => {
                if (!["rename", "rm", "rmdir", "unlink"].includes(step.call)) return;
                if (!within(step.path, file) && step.to !== file) return;
                throw Object.assign(new Error(`EPERM: operation not permitted, ${step.path}`), {
                  code: "EPERM",
                  path: step.path,
                  ...(step.to ? { dest: step.to } : {}),
                });
              },
            },
            () => abandon(at, service),
          );
          if (!held.dropped) {
            stuck += 1;
            if (!held.held || !within(held.held.path, file))
              say(`rule 5: it named ${held.held?.path}`);
            expect(await openArriving(at.homeData)).toEqual({
              doing: "undoing",
              held: held.held?.path,
            });
            if (wrote) for (const line of nothingLost(at, filesOf(at.root))) say(line);
          }
          const answer = held.dropped ? held : await abandon(at, service);
          await service.drain();
          for (const line of await leftAsItWas(at, answer, wrote)) say(line);
        }
      }
      expect(broken).toEqual([]);
      expect(stuck).toBeGreaterThan(10);
    },
    TIMEOUT_MS,
  );

  it(
    "answers a start and an undo alike in every order of their steps: no first mate on a record being taken back, and what one wrote is kept",
    async () => {
      const actors = ["start", "undo"] as const;
      type Actor = (typeof actors)[number];
      const acting = new AsyncLocalStorage<Actor>();
      const moveDir = join(at.homeData, "work", HOME_ARRIVING_DIR, at.move);
      const wroteAt = join("crewmates", "raced", "note.txt");
      /**
       * Where the two can cut in on each other: a start's reads of the mark, the time between its
       * first read and its note, and an undo's look for that note and its first move of a project.
       */
      const crosses = (actor: Actor, call: string, path: string, when: "before" | "after") =>
        actor === "start"
          ? call === "readFile" &&
            path === join(moveDir, "arriving.json") &&
            (when === "before") === existsSync(join(moveDir, OPENED_FILE))
          : (call === "lstat" && path === join(moveDir, OPENED_FILE)) ||
            (call === "rename" && when === "before" && path.endsWith("website"));

      /** One order, `first` naming who goes at each crossing, then the start while it can; answers who could go at each. */
      const inOrder = async (first: readonly Actor[]) => {
        putBack(at, at.placed.copy);
        const service = at.service();
        const went: Actor[] = [];
        const could: Actor[][] = [];
        const lines: string[] = [];
        const waiting = new Map<Actor, () => void>();
        let paused = deferred<void>();
        const stop = (actor: Actor) => {
          const go = deferred<void>();
          waiting.set(actor, go.resolve);
          paused.resolve();
          return go.promise;
        };
        let mayStart = false;
        let answer: Answer | undefined;
        const run = (actor: Actor, body: () => Promise<void>) =>
          acting.run(actor, async () => {
            await stop(actor);
            await body().finally(() => paused.resolve());
          });
        await files.watching(
          {
            hold: async ({ call, path }, when) => {
              const actor = acting.getStore();
              if (actor && crosses(actor, call, path, when)) await stop(actor);
            },
          },
          async () => {
            const both = Promise.all([
              run("start", async () => {
                if (await openArriving(at.homeData)) return;
                mayStart = true;
                if (!isWhole(at, standing(filesOf(at.root)), false))
                  lines.push("rule 1: a first mate started on a record being taken back");
                // Let in, it opens the record a moment later, whatever the undo did meanwhile.
                await stop("start");
                mkdirSync(dirname(join(at.homeData, wroteAt)), { recursive: true });
                writeFileSync(join(at.homeData, wroteAt), "written as it started\n");
              }),
              run("undo", async () => {
                answer = await abandon(at, service);
              }),
            ]);
            while (waiting.size) {
              const able = actors.filter((actor) => waiting.has(actor));
              const next = first[went.length] ?? (able[0] as Actor);
              could.push(able);
              went.push(next);
              const go = waiting.get(next) as () => void;
              waiting.delete(next);
              paused = deferred<void>();
              go();
              await paused.promise;
            }
            await both;
          },
        );
        await service.drain();
        const now = filesOf(at.root);
        if (!answer?.dropped) lines.push(`rule 5: it did not finish: ${JSON.stringify(answer)}`);
        if (mayStart && ![...now.keys()].some((path) => path.endsWith("raced/note.txt")))
          lines.push("rule 2: what the first mate wrote as it started is lost");
        for (const [path, holds] of at.own)
          if (now.get(path) !== holds) lines.push(`rule 3: ${path} is not as it was`);
        const kept = [...now.keys()].filter((path) => path.startsWith(`data/${MOVED_AWAY_DIR}/`));
        if (!answer?.kept !== !kept.length)
          lines.push(
            `rule 4: it said it kept ${JSON.stringify(answer?.kept)}, and kept ${kept.length} files`,
          );
        return { went, could, lines, mayStart };
      };

      const broken: string[] = [];
      const outcomes = new Set<boolean>();
      let orders = 0;
      const explore = async (first: readonly Actor[]): Promise<void> => {
        const { went, could, lines, mayStart } = await inOrder(first);
        orders += 1;
        outcomes.add(mayStart);
        for (const line of lines) broken.push(`${went.join(" > ")}: ${line}`);
        // Every order that differs first at a later crossing than those already named.
        for (let turn = first.length; turn < went.length; turn++)
          for (const other of could[turn] as Actor[])
            if (other !== went[turn]) await explore([...went.slice(0, turn), other]);
      };
      await explore([]);
      expect(broken).toEqual([]);
      expect([...outcomes].sort()).toEqual([false, true]);
      expect(orders).toBeGreaterThan(40);
    },
    TIMEOUT_MS,
  );
});
