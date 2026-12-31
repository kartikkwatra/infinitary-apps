import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, posix, sep, win32 } from "node:path";
import {
  HOME_MOVE_ORDERS_IN_FLIGHT,
  HOME_MOVE_STEPS,
  HOME_PACK_ORDER,
  HOME_REACH_ORDER,
  type HomeMoveOrderChannel,
  type HomeMoveProgress,
  moveShare,
  type RecordFile,
} from "@shared/homeMove";
import { REMOTE_ACCESS_DISABLED } from "@shared/managedPolicy";
import { moveOutOfReach } from "@shared/recordBar";
import Database from "better-sqlite3";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { setup as cardServiceSetup } from "../../../tests/helpers/cardServiceHarness";
import {
  destination,
  filesUnder,
  finished,
  move,
  oldHome,
  ownRecord,
  sh,
} from "../../../tests/helpers/homeMoveHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreServices } from "../coreServices";
import { readHomeNumber } from "../devices/homeNumber";
import { DevicePairing } from "../devices/pairing";
import type { CoreEventSink } from "../events";
import { TASK_SEARCH_FILE } from "../paths";
import { openDatabase } from "../storage/db";
import { keptJobsAt, keptJobsFile, readKeptJobs } from "../tasks/keptJobs";
import { KEPT_INDEX_DIR, KEPT_LEFTOVERS_FILE, keepLeftovers } from "../tasks/leftBehind";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { stopsFile, taskStopsCommand } from "../tasks/taskStops";
import { clearManagedOriginPush, git, setManagedOriginPush } from "../workspace/git";
import { HOME_ARRIVING_DIR } from "./arriving";
import { leaveBehind } from "./leaveBehind";
import { OutgoingRecord } from "./outgoingRecord";
import { PACK_BYTES } from "./packs";
import { MOVED_AWAY_DIR, restoreAside, setAsideRecord } from "./record";
import {
  askSignInsAgain,
  keepSignInsToAsk,
  SIGN_IN_AGAIN_CARD,
  SIGN_IN_AGAIN_FILE,
  type SignInToAsk,
} from "./signInAgain";
import { askSignInsAgainAt } from "./wiring";
import { HOME_MOVE_WORDS } from "./words";

// The move's git runs at the test run's own priority (docs/test-cohorts.md, "Budgets").
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Real git, SQLite backups and files crossing between two folders: five times
// the slowest test's fastest measured run (1.3 s), rounded up (docs/test-cohorts.md).
vi.setConfig({ testTimeout: 10_000 });

/** Each git cleanup the app started, by git's own trace: the git folder it cleans, and whether it ended. */
function cleanupsIn(trace: string): { folder: string | undefined; ended: boolean }[] {
  const events = readFileSync(trace, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { event: string; sid: string; argv?: string[] });
  const ended = new Set(events.filter(({ event }) => event === "exit").map(({ sid }) => sid));
  return events.flatMap(({ event, sid, argv }) =>
    event === "start" && argv?.includes("maintenance")
      ? [{ folder: argv[argv.indexOf("-C") + 1], ended: ended.has(sid) }]
      : [],
  );
}

describe("moving the first mate to a computer that runs work", () => {
  it("carries the whole record with the next home number, keeps each task's key, and clones each project with its branches", async () => {
    const old = oldHome();
    const to = destination();
    const { outgoing, progress, handOvers, held } = move(old, to);

    // Nothing signed in here crosses: beside where the devices go first, the only line says the captain signs in again there.
    expect((await outgoing.ready("mini")).gaps).toEqual([
      {
        id: "reached",
        level: "notes",
        text: HOME_MOVE_WORDS.reached("Mac mini", "192.168.1.30:47213"),
      },
      { id: "sign-ins", level: "notes", text: HOME_MOVE_WORDS.signInAgain("Mac mini", ["Claude"]) },
    ]);
    expect(await outgoing.start("mini")).toEqual({
      ok: true,
      text: HOME_MOVE_WORDS.started("Mac mini"),
    });
    expect(await finished(progress)).toMatchObject({ stage: "moved" });

    // The old home stopped acting before the last copy, and hands over the grant of a computer that controls and runs work.
    expect(held).toEqual([HOME_MOVE_WORDS.holding("Mac mini")]);
    expect(handOvers).toEqual([
      expect.objectContaining({
        homeNumber: 2,
        name: "Mac mini",
        grant: expect.objectContaining({
          at: "192.168.1.30:47213",
          homeKey: "pin-of-the-home",
          kind: "mac",
        }),
      }),
    ]);
    expect(readHomeNumber(join(to.homeData, "devices"))).toBe(2);
    const db = openDatabase(to.homeData);
    const landed = new TaskService({ db, now: () => 5_000 }).get("task-1");
    const repo = db.prepare("SELECT path FROM repos WHERE id = 'r1'").get() as { path: string };
    db.close();
    expect(landed?.key).toBe(old.key);
    expect(
      readFileSync(join(to.homeData, "crewmates", "task-1", "sessions", "one.jsonl"), "utf8"),
    ).toBe('{"a":1}\n');
    expect(repo.path).toBe(join(to.homeData, "fleet", "website"));
    expect(sh(repo.path, "branch", "--format=%(refname:short)", "--all")).toContain("fm/task-1");
    expect(sh(repo.path, "remote", "get-url", "origin")).toBe(
      "https://example.com/acme/website.git",
    );
    expect(to.started).toEqual([to.homeData]);
    expect(existsSync(join(to.homeData, "work", HOME_ARRIVING_DIR))).toBe(true);
  });

  // Bug: a moved folder's refs/remotes/origin/HEAD landed as a plain commit, so the new home
  // read no default branch and could not bring the folder up to date at start or after a merge.
  it("keeps each remote's HEAD naming the default branch in a moved project folder", async () => {
    const old = oldHome();
    // As a clone leaves it: origin's HEAD names origin/main. A second remote's HEAD is a plain
    // commit, as a folder an older version moved before keeps it, and names no branch to carry.
    sh(old.project, "update-ref", "refs/remotes/origin/main", "HEAD");
    sh(old.project, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    sh(old.project, "remote", "add", "github", "https://example.com/acme/website-github.git");
    sh(old.project, "update-ref", "refs/remotes/github/main", "HEAD");
    sh(old.project, "update-ref", "refs/remotes/github/HEAD", "HEAD");
    const to = destination();
    const { outgoing, progress } = move(old, to);
    await outgoing.ready("mini");
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });

    const landed = join(to.homeData, "fleet", "website");
    expect(sh(landed, "symbolic-ref", "refs/remotes/origin/HEAD")).toBe("refs/remotes/origin/main");
    // No plain commit stays in its place, so the next `git fetch github` names the branch again.
    expect(sh(landed, "for-each-ref", "--format=%(refname)", "refs/remotes/github/")).toBe(
      "refs/remotes/github/main",
    );
  });

  // INF-16265: a moved folder kept only each remote's fetch address, so a project set to push
  // to its fork pushed upstream from the new home.
  it("keeps each remote's push address in a moved project folder, the contribution push the app set included", async () => {
    const old = oldHome();
    // As choosing to send changes upstream from the person's fork leaves the folder (`chooseOnce`).
    await setManagedOriginPush(old.project, "https://example.com/sam/website.git");
    sh(old.project, "remote", "add", "github", "https://example.com/acme/website-github.git");
    sh(old.project, "remote", "set-url", "--push", "github", "git@example.com:sam/website.git");
    const to = destination();
    const { outgoing, progress } = move(old, to);
    await outgoing.ready("mini");
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });

    const landed = join(to.homeData, "fleet", "website");
    expect(sh(landed, "remote", "get-url", "--push", "origin")).toBe(
      "https://example.com/sam/website.git",
    );
    expect(sh(landed, "remote", "get-url", "--push", "github")).toBe(
      "git@example.com:sam/website.git",
    );
    // Settings can still release it there, as on the old home: origin pushes where it fetches.
    await clearManagedOriginPush(landed);
    expect(sh(landed, "remote", "get-url", "--push", "origin")).toBe(
      "https://example.com/acme/website.git",
    );
  });

  it("carries no way back and no takeover: the new home lists the old one once, as the Mac it joins as", async () => {
    const old = oldHome();
    rmSync(join(old.userData, "devices", "devices.json"));
    const pairingAt = (dir: string) =>
      new DevicePairing({ dir, onProblem: () => {}, interfaces: () => ({}), ownUid: 501 });
    const pairing = pairingAt(join(old.userData, "devices"));
    // The old home kept copies, so it made its way back; it was itself made by a takeover.
    const wayBack = pairing.returningIdentity("MacBook Pro");
    expect(wayBack).not.toBeNull();
    writeFileSync(
      join(old.userData, "devices", "take-over.json"),
      `${JSON.stringify({ version: 1, id: "0b8f6c2e-4a1d-4e3b-9c7f-5d2a1e8b6c4f", at: 1, homeNumber: 1, deviceId: "studio", name: "Mac Studio", stream: null, seq: 0 })}\n`,
    );
    const to = destination();
    const movedHomes: string[] = [];
    const { outgoing, progress } = move(old, to, {
      addMovedHome: (name, destinationId) => {
        const made = pairing.addMovedHome(name, destinationId);
        movedHomes.push(made.deviceId);
        return made;
      },
      removeMovedHome: (deviceId) => pairing.removeMovedHome(deviceId),
    });
    pairing.dispose();
    expect((await outgoing.start("mini")).ok).toBe(true);
    expect(await finished(progress)).toMatchObject({ stage: "moved" });

    const devices = join(to.homeData, "devices");
    expect(existsSync(join(devices, "take-over.json"))).toBe(false);
    expect(existsSync(join(devices, "returning-key.json"))).toBe(false);
    const arrived = pairingAt(devices);
    expect(arrived.takeOver()).toBeNull();
    expect(arrived.list().map((device) => device.id)).toEqual(movedHomes);
    expect(existsSync(join(devices, "returning.json"))).toBe(false);
    arrived.dispose();
  });

  // #341, part 3: "The computer the first mate left keeps Can run on", and
  // turning Can control off on the computer that runs it moves it with that switch off.
  it.each([
    { leave: { control: true, run: true }, copy: true, control: true },
    { leave: { control: false, run: true }, copy: true, control: false },
    { leave: { control: true, run: false }, copy: false, control: true },
  ])(
    "leaves the old home with Can run $copy and Can control $control for $leave",
    async ({ leave, copy, control }) => {
      const old = oldHome();
      rmSync(join(old.userData, "devices", "devices.json"));
      const pairingAt = (dir: string) =>
        new DevicePairing({ dir, onProblem: () => {}, interfaces: () => ({}), ownUid: 501 });
      const pairing = pairingAt(join(old.userData, "devices"));
      const to = destination();
      let movedHome = "";
      const logged: string[] = [];
      const { outgoing, progress } = move(old, to, {
        addMovedHome: (name, destinationId) => {
          const made = pairing.addMovedHome(name, destinationId);
          movedHome = made.deviceId;
          return made;
        },
        removeMovedHome: (deviceId) => pairing.removeMovedHome(deviceId),
        leaveBehind: (deviceId, kept) =>
          leaveBehind(old.userData, pairing, deviceId, kept, (line) => logged.push(line)),
      });
      expect((await outgoing.start("mini", leave)).ok).toBe(true);
      expect(await finished(progress)).toMatchObject({ stage: "moved" });
      pairing.dispose();

      const list = join(to.homeData, "devices", "standbys.json");
      const named = existsSync(list)
        ? (JSON.parse(readFileSync(list, "utf8")) as { standbys: { deviceId: string }[] }).standbys
        : [];
      expect(named.some((each) => each.deviceId === movedHome)).toBe(copy);
      const arrived = pairingAt(join(to.homeData, "devices"));
      expect(arrived.list().find((device) => device.id === movedHome)?.abilities).toMatchObject({
        control: { on: control },
        work: { on: true },
      });
      arrived.dispose();
      expect(logged).toEqual([]);
    },
  );

  // Review of #341 part 3: a refused Can control off is heard, not dropped.
  it("logs a refused Can control off for the computer the move left", () => {
    const old = oldHome();
    const logged: string[] = [];
    leaveBehind(
      old.userData,
      { setAbility: () => ({ ok: false, refused: "unreadable" }) },
      "left",
      { control: false, run: false },
      (line) => logged.push(line),
    );
    expect(logged).toEqual(["Can control stayed on for the computer the move left: unreadable"]);
  });

  it("copies no sign-in, and the new home asks once for each one the old home had until it is signed in there", async () => {
    const old = oldHome();
    const to = destination();
    const { outgoing, progress } = move(old, to, {
      forges: () => [{ host: "github.com", name: "GitHub" }],
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
    const asked: string[] = [];
    const cleared: string[] = [];
    const cards = {
      ask: (id: string, signIn: SignInToAsk, from: string) =>
        asked.push(`${id} ${signIn.name} from ${from}`),
      revise: () => {},
      clear: (id: string) => cleared.push(id),
    };
    const signedIn = { providers: [] as string[], forges: [] as string[] };
    const here = {
      providers: () => signedIn.providers,
      forges: () => signedIn.forges,
      forgeInUse: () => true,
    };
    askSignInsAgain(to.homeData, here, cards);
    expect(asked).toEqual([
      `${SIGN_IN_AGAIN_CARD}provider-claude Claude from MacBook Pro`,
      `${SIGN_IN_AGAIN_CARD}forge-github.com GitHub from MacBook Pro`,
    ]);
    // Asked once: a card put away is not raised again.
    askSignInsAgain(to.homeData, here, cards);
    expect(asked).toHaveLength(2);
    signedIn.providers.push("claude");
    signedIn.forges.push("github.com");
    askSignInsAgain(to.homeData, here, cards);
    expect(cleared).toEqual([
      `${SIGN_IN_AGAIN_CARD}provider-claude`,
      `${SIGN_IN_AGAIN_CARD}forge-github.com`,
    ]);
    expect(existsSync(join(to.homeData, SIGN_IN_AGAIN_FILE))).toBe(false);
  });

  it("sets the destination's own first mate's record aside and deletes nothing", async () => {
    const old = oldHome();
    const to = destination();
    ownRecord(to);
    const { outgoing, progress } = move(old, to);
    expect((await outgoing.ready("mini")).gaps.map((gap) => gap.id)).toEqual([
      "reached",
      "own-record",
      "sign-ins",
    ]);
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
    const aside = join(to.homeData, MOVED_AWAY_DIR);
    const [moveId] = execFileSync("ls", [aside], { encoding: "utf8" }).trim().split("\n");
    expect(readFileSync(join(aside, moveId ?? "", "firstmate.db"), "utf8")).toBe(
      "the mini's own record",
    );
  });

  it("leaves every sign-in file on the old home, and the new home asks nothing for a sign-in it already has", async () => {
    const old = oldHome();
    const to = destination();
    // The old home's sign-ins as their owners keep them: Pi's store, an account's own, and a host's.
    const signInFiles = [
      join("auth", "auth.json"),
      join("accounts", "claude", "acct-1", "auth.json"),
      join("forges", "github.com", "token.json"),
    ];
    for (const file of signInFiles) {
      mkdirSync(join(old.userData, file, ".."), { recursive: true });
      writeFileSync(join(old.userData, file), '{"secret":"sign-in-of-the-old-home"}\n');
    }
    const { outgoing, progress } = move(old, to, {
      forges: () => [{ host: "github.com", name: "GitHub" }],
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
    const landed = filesUnder(to.homeData);
    for (const root of ["auth", "accounts", "forges"])
      expect(landed.filter((file) => file.startsWith(`./${root}/`))).toEqual([]);
    expect(
      landed.some((file) =>
        readFileSync(join(to.homeData, file)).includes("sign-in-of-the-old-home"),
      ),
    ).toBe(false);
    // Claude is signed in on the new home before its first ask: only GitHub's card goes up.
    const asked: string[] = [];
    askSignInsAgain(
      to.homeData,
      { providers: () => ["claude"], forges: () => [], forgeInUse: () => true },
      { ask: (id) => asked.push(id), revise: () => {}, clear: () => {} },
    );
    expect(asked).toEqual([`${SIGN_IN_AGAIN_CARD}forge-github.com`]);
  });

  // Outside request #2057: after a first mate moves to another computer, Kept running still
  // lists every recorded kept job under the computer it runs on, each running job's kept folder
  // stays at its path, and each task's stops run on the computer that holds them.
  describe("with kept jobs and a task's stops on the old home", () => {
    function keeping() {
      const old = oldHome();
      const crewmates = join(old.userData, "crewmates");
      const folder = join(old.userData, "kept", "task-0-s1");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "backup.log"), "backed up 112 files\n");
      const jobs = keptJobsAt(crewmates, () => 1_000);
      const backup = {
        id: "s1",
        label: "the nightly backup",
        check: "launchctl print gui/501/com.example.backup",
        remove: "launchctl bootout gui/501/com.example.backup",
        account: "someone",
      };
      jobs.record([{ ...backup, folder }], { computer: null, task: "task-0", key: "INF-1" });
      jobs.record([{ ...backup, folder: "/Users/someone/work/kept/task-9-s1" }], {
        computer: "studio",
        task: "task-9",
        key: "INF-9",
      });
      taskStopsCommand(join(crewmates, "task-1"), () => 1_000).add({
        label: "the dev server",
        command: "kill 4242",
      });
      return { old, jobs, folder, before: jobs.list() };
    }

    it("names the old home's own jobs under the entry it made for itself, and leaves its kept folders and stops there", async () => {
      const { old, jobs, folder, before } = keeping();
      const to = destination();
      const { outgoing, progress } = move(old, to, { keptJobs: jobs });
      expect((await outgoing.start("mini")).ok).toBe(true);
      expect(await finished(progress)).toMatchObject({ stage: "moved" });
      expect(readKeptJobs(keptJobsFile(join(to.homeData, "crewmates")))).toEqual([
        { ...before[0], computer: "old-home" },
        before[1],
      ]);
      expect(readFileSync(join(folder, "backup.log"), "utf8")).toBe("backed up 112 files\n");
      expect(existsSync(join(to.homeData, "kept", "task-0-s1"))).toBe(false);
      expect(existsSync(stopsFile(join(old.userData, "crewmates", "task-1")))).toBe(true);
      expect(existsSync(stopsFile(join(to.homeData, "crewmates", "task-1")))).toBe(false);
    });

    it("names them its own again once the destination undid an arrive that failed after the stop", async () => {
      const { old, jobs, before } = keeping();
      const to = destination(async () => {
        throw new Error("The disk there is full.");
      });
      const { outgoing, progress } = move(old, to, { keptJobs: jobs });
      await outgoing.start("mini");
      expect(await finished(progress)).toMatchObject({ stage: "failed" });
      expect(jobs.list()).toEqual(before);
      expect(readKeptJobs(keptJobsFile(join(old.userData, "crewmates")))).toEqual(before);
    });

    // A stop or program the old home's close could not stop is named under the old home, not the
    // new one: its list stays on the computer that holds the leftovers, and so do its reports.
    it("keeps what its closes could not stop off the record, and names their reports under the entry it made", async () => {
      const { old, jobs } = keeping();
      const task = join(old.userData, "crewmates", "task-2");
      keepLeftovers(
        task,
        [
          {
            stop: { id: "s1", label: "the scratch machine", command: "tart stop scratch", at: 1 },
            outcome: { label: "the scratch machine", outcome: "failed", exitCode: 1 },
          },
        ],
        [],
      );
      const to = destination();
      const moved: [string | null, string | null][] = [];
      const { outgoing, progress } = move(old, to, {
        keptJobs: jobs,
        moveLeftoverNotes: (from, into) => moved.push([from, into]),
      });
      expect((await outgoing.start("mini")).ok).toBe(true);
      expect(await finished(progress)).toMatchObject({ stage: "moved" });
      expect(moved).toEqual([[null, "old-home"]]);
      expect(existsSync(join(task, KEPT_LEFTOVERS_FILE))).toBe(true);
      const arrived = join(to.homeData, "crewmates");
      expect(existsSync(join(arrived, "task-2", KEPT_LEFTOVERS_FILE))).toBe(false);
      expect(existsSync(join(arrived, KEPT_INDEX_DIR, "task-2"))).toBe(false);
    });

    it("names the reports its own again once the destination undid an arrive that failed after the stop", async () => {
      const { old, jobs } = keeping();
      const to = destination(async () => {
        throw new Error("The disk there is full.");
      });
      const moved: [string | null, string | null][] = [];
      const { outgoing, progress, handOvers } = move(old, to, {
        keptJobs: jobs,
        moveLeftoverNotes: (from, into) => {
          moved.push([from, into]);
          if (from !== null) throw new Error("SQLITE_BUSY: database is locked");
        },
      });
      await outgoing.start("mini");
      expect(await finished(progress)).toMatchObject({ stage: "failed" });
      expect(moved).toEqual([
        [null, "old-home"],
        ["old-home", null],
      ]);
      // A list that cannot be written does not stop the undo.
      expect(handOvers).toEqual([null]);
    });

    it("still takes its entry back and starts the first mate here again when the list of kept jobs cannot be written", async () => {
      const { old, jobs } = keeping();
      const to = destination(async () => {
        throw new Error("The disk there is full.");
      });
      const removed: string[] = [];
      const { outgoing, progress, handOvers } = move(old, to, {
        keptJobs: {
          leave: (deviceId) => jobs.leave(deviceId),
          stay: () => {
            throw new Error("EACCES: permission denied, open 'kept/jobs.json.next'");
          },
        },
        removeMovedHome: (deviceId) => removed.push(deviceId),
      });
      await outgoing.start("mini");
      expect(await finished(progress)).toMatchObject({ stage: "failed" });
      expect(removed).toEqual(["old-home"]);
      expect(handOvers).toEqual([null]);
    });
  });

  // INF-16563: the fetch that ends a project's copy had git's cleanup started behind it, so an undo
  // that removed the project meanwhile stopped at what the cleanup wrote there, with ENOTEMPTY for
  // its reason, or left some of the project's files.
  it("leaves no git cleanup running in a project it copied, which an undo may remove at once", async () => {
    const old = oldHome();
    const to = destination();
    const trace = join(scratchDir("infinitary-git-trace-"), "trace.json");
    vi.stubEnv("GIT_TRACE2_EVENT", trace);
    onTestFinished(() => void vi.unstubAllEnvs());
    const { outgoing, progress } = move(old, to);
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });

    // A later fetch, which does ask for a cleanup: once that one has run, the copy's own would show too.
    await git(old.project, ["fetch", "--quiet", old.project, "main"]);
    const later = join(realpathSync(old.project), ".git");
    await vi.waitFor(() => {
      const cleanups = cleanupsIn(trace);
      // A cleanup runs two passes, one outside the worktree queue and one inside it (`gitCleanup.ts`).
      expect(cleanups.filter(({ folder }) => folder === later)).toHaveLength(2);
      expect(cleanups.every(({ ended }) => ended)).toBe(true);
    });
    expect(cleanupsIn(trace).map(({ folder }) => folder)).toEqual([later, later]);
  });

  // The word index holds the record's words in a file of its own, so it must
  // not stay behind in a folder its record left (docs/task-record.md).
  it("sets the word index aside with its record, and an undo puts it back", () => {
    const to = destination();
    ownRecord(to);
    for (const suffix of ["", "-wal", "-shm"])
      writeFileSync(join(to.homeData, `${TASK_SEARCH_FILE}${suffix}`), "the record's words");
    const before = filesUnder(to.homeData);
    setAsideRecord(to.homeData, "m1", ["joined"]);
    const beside = filesUnder(to.homeData).filter(
      (file) => file.includes(TASK_SEARCH_FILE) && !file.includes(MOVED_AWAY_DIR),
    );
    expect(beside).toEqual([]);
    restoreAside(to.homeData, "m1", ["joined"]);
    expect(filesUnder(to.homeData)).toEqual(before);
  });

  it("puts back what a move set aside even where something was made again since, setting that aside in turn", () => {
    const to = destination();
    ownRecord(to);
    setAsideRecord(to.homeData, "m1", ["joined"]);
    writeFileSync(join(to.homeData, "firstmate.db"), "made since");
    restoreAside(to.homeData, "m1", ["joined"]);
    expect(readFileSync(join(to.homeData, "firstmate.db"), "utf8")).toBe("the mini's own record");
    expect(readFileSync(join(to.homeData, "joined", "grant.json"), "utf8")).toBe(
      "the mini's own grant",
    );
    expect(filesUnder(join(to.homeData, MOVED_AWAY_DIR, "m1"))).toEqual([
      "./made-since/firstmate.db",
    ]);
  });

  it("finishes placing a home locally when managed policy closes remote access during launch", async () => {
    const old = oldHome();
    const policy = new AbortController();
    const to = destination(
      async (signal) => {
        policy.abort(new Error(REMOTE_ACCESS_DISABLED));
        signal?.throwIfAborted();
        return true;
      },
      undefined,
      () => policy.signal,
    );
    const { outgoing, progress } = move(old, to);
    expect(await outgoing.start("mini")).toMatchObject({ ok: true });
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
    expect(readHomeNumber(join(to.homeData, "devices"))).toBe(2);
    expect(() => to.incoming.answer(HOME_REACH_ORDER, [])).toThrow(REMOTE_ACCESS_DISABLED);
  });

  // #1550 (and #681): a home moved from Windows to Linux kept its Windows paths, and each
  // project landed in a folder named after its whole Windows path. The old home here is the
  // other kind of computer from the one the test runs on.
  it("reads the old home's paths with that home's own rules when it was another kind of computer", async () => {
    const other = sep === "\\" ? posix : win32;
    const [oldData, oldHomeDir, elsewhere] =
      other === win32
        ? ["C:\\Users\\Ada\\AppData\\Roaming\\Infinitary", "C:\\Users\\Ada", "D:\\work\\api"]
        : ["/home/ada/.config/Infinitary", "/home/ada", "/srv/work/api"];
    const old = oldHome();
    const api = join(old.homeDir, "..", "elsewhere", "api");
    mkdirSync(api, { recursive: true });
    sh(api, "init", "-q", "-b", "main");
    const website = other.join(oldHomeDir, "code", "website");
    const asSaved = new Map([
      [old.project, website],
      [api, elsewhere],
    ]);
    // The record as the old home keeps it, in its own form; opened without the app's own open.
    const db = new Database(join(old.userData, "firstmate.db"));
    db.prepare("UPDATE repos SET path = ? WHERE id = 'r1'").run(website);
    const repo = db.prepare(
      "INSERT INTO repos (id, path, name, added_at, setup_kind, origin, delivery, autonomy, rigor, kind) VALUES (?, ?, ?, 1, ?, NULL, ?, ?, 'standard', ?)",
    );
    repo.run(
      "personal",
      other.join(oldData, "fleet", "personal"),
      "personal",
      "init",
      "local-only",
      1,
      "personal",
    );
    repo.run("api", elsewhere, "api", "adopt", "direct-pr", 0, "project");
    seedTask(new TaskService({ db, now: () => 5_000 }), {
      id: "task-2",
      title: "Fix the header",
      repoDir: website,
      worktreeDir: other.join(oldData, "worktrees", "task-2"),
      status: "idle",
    });
    db.close();
    const send = OutgoingRecord.prototype.sendManifest;
    const sent = vi.spyOn(OutgoingRecord.prototype, "sendManifest").mockImplementation(function (
      this: OutgoingRecord,
      running,
      head,
      list,
    ) {
      const saved = {
        ...head,
        from: { userData: oldData, homeDir: oldHomeDir },
        projects: head.projects.map((p) => ({ ...p, path: asSaved.get(p.path) ?? p.path })),
      };
      return send.call(this, running, saved, list);
    });
    onTestFinished(() => sent.mockRestore());
    const to = destination();
    const { outgoing, progress } = move(old, to, {
      projects: () => [
        { id: "r1", path: old.project },
        { id: "api", path: api },
      ],
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });

    const moved = openDatabase(to.homeData);
    const paths = Object.fromEntries(
      (moved.prepare("SELECT id, path FROM repos").all() as { id: string; path: string }[]).map(
        (row) => [row.id, row.path],
      ),
    );
    const task = moved
      .prepare("SELECT repo_dir, worktree_dir FROM tasks WHERE id = 'task-2'")
      .get() as { repo_dir: string; worktree_dir: string };
    moved.close();
    expect(paths).toEqual({
      personal: join(to.homeData, "fleet", "personal"),
      r1: join(to.homeDir, "code", "website"),
      api: join(to.homeData, "fleet", "api"),
    });
    expect(task).toEqual({
      repo_dir: join(to.homeDir, "code", "website"),
      worktree_dir: join(to.homeData, "worktrees", "task-2"),
    });
    expect(sh(paths.r1 ?? "", "branch", "--format=%(refname:short)", "--all")).toContain(
      "fm/task-1",
    );
  });

  it("carries the local-only repository of tasks with no project, setting the destination's own aside", async () => {
    const old = oldHome();
    const own = join(old.userData, "default-workspace");
    mkdirSync(own, { recursive: true });
    sh(own, "init", "-q", "-b", "main");
    sh(own, "config", "user.email", "test@example.com");
    sh(own, "config", "user.name", "Test");
    writeFileSync(join(own, "notes.md"), "notes\n");
    sh(own, "add", ".");
    sh(own, "commit", "-q", "-m", "notes");
    sh(own, "branch", "fm/task-2");
    const to = destination();
    mkdirSync(join(to.homeData, "default-workspace"), { recursive: true });
    writeFileSync(join(to.homeData, "default-workspace", "mine.md"), "the mini's own\n");
    const { outgoing, progress } = move(old, to, {
      projects: () => [
        { id: "r1", path: old.project },
        { id: "default-workspace", path: own },
      ],
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
    const landed = join(to.homeData, "default-workspace");
    expect(sh(landed, "branch", "--format=%(refname:short)")).toContain("fm/task-2");
    const [moveId] = execFileSync("ls", [join(to.homeData, MOVED_AWAY_DIR)], { encoding: "utf8" })
      .trim()
      .split("\n");
    expect(
      readFileSync(
        join(to.homeData, MOVED_AWAY_DIR, moveId ?? "", "default-workspace", "mine.md"),
        "utf8",
      ),
    ).toBe("the mini's own\n");
  });

  it("stops before the stop when a project with commits cannot be bundled, never cloning it empty", async () => {
    const old = oldHome();
    // A branch that names a commit the repository does not hold.
    writeFileSync(join(old.project, ".git", "refs", "heads", "broken"), `${"1".repeat(40)}\n`);
    const to = destination();
    const { outgoing, progress, held } = move(old, to);
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "failed" });
    expect(progress.at(-1)?.text).toContain(HOME_MOVE_WORDS.failed("Mac mini", ""));
    expect(held).toEqual([]);
    expect(existsSync(join(to.homeData, "fleet", "website"))).toBe(false);
  });

  it("stops with the task's own reason when a task asked to move waits on a problem", async () => {
    const old = oldHome();
    const to = destination();
    const asked: string[] = [];
    const handle = 'INF-1 "Fix the footer"';
    const { outgoing, progress, held } = move(old, to, {
      localTasks: async () => [
        asked.length
          ? {
              id: "task-1",
              handle,
              movable: false,
              refusal: `${handle} is moving.`,
              moving: {
                to: "mini",
                problem: `${handle} cannot move: its work could not be packed.`,
              },
            }
          : { id: "task-1", handle, movable: true },
      ],
      moveTask: async (id) => {
        asked.push(id);
        return { ok: true, text: "" };
      },
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({
      stage: "failed",
      text: HOME_MOVE_WORDS.failed(
        "Mac mini",
        HOME_MOVE_WORDS.taskStays(`${handle} cannot move: its work could not be packed.`),
      ),
    });
    expect(held).toEqual([]);
  });

  it("fails a move whose destination stops answering as the tasks step reads it, before the first mate stops", async () => {
    const old = oldHome();
    const handle = 'INF-1 "Fix the footer"';
    let reads = 0;
    const { outgoing, progress, held } = move(old, destination(), {
      // The Ready list inside the click reads the task as movable; the tasks step finds the computer gone.
      localTasks: async () => [
        ++reads === 1
          ? { id: "task-1", handle, movable: true }
          : {
              id: "task-1",
              handle,
              movable: false,
              refusal: `${handle} cannot move: ${moveOutOfReach("Mac mini")}`,
              unanswered: true,
            },
      ],
    });
    expect((await outgoing.start("mini")).ok).toBe(true);
    expect(await finished(progress)).toMatchObject({
      stage: "failed",
      text: HOME_MOVE_WORDS.failed(
        "Mac mini",
        "Mac mini stopped answering while Infinitary checked it. Try again in a moment.",
      ),
    });
    expect(held).toEqual([]);
  });

  it("says its first step as the click is accepted, before anything crosses", async () => {
    const old = oldHome();
    const to = destination();
    const { outgoing, progress, orders } = move(old, to);
    expect(await outgoing.start("mini")).toEqual({
      ok: true,
      text: HOME_MOVE_WORDS.started("Mac mini"),
    });
    // The Ready list shows this step from the click on, however long the project and the record take to cross.
    expect(orders).not.toContain(HOME_PACK_ORDER);
    expect(progress).toEqual([
      {
        deviceId: "mini",
        name: "Mac mini",
        stage: "copying",
        text: HOME_MOVE_WORDS.started("Mac mini"),
        // The move panel shows from this push: the first step runs, nothing has filled.
        move: expect.objectContaining({
          steps: HOME_MOVE_STEPS.map((id) =>
            expect.objectContaining({ id, state: id === "tasks" ? "now" : "next", fill: 0 }),
          ),
        }),
      },
    ]);
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
  });

  // INF-12996: the window kept "Moving one started task to Mac mini first. 2/3"
  // through minutes of bundling projects and listing the record, and read as stuck.
  it("says what the move does at each step: the started tasks moved so far, each project, the record's listing with its count, then the copy before its first order", async () => {
    const old = oldHome();
    const second = join(old.homeDir, "code", "notes");
    mkdirSync(second, { recursive: true });
    sh(second, "init", "-q", "-b", "main");
    sh(
      second,
      "-c",
      "user.email=test@example.com",
      "-c",
      "user.name=Test",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "first",
    );
    const to = destination();
    // Three started tasks move first; two of them are there by the next look, the last by the one after.
    const tasks = ["task-a", "task-b", "task-c"];
    const asked = new Set<string>();
    let looks = 0;
    // A clock a second on at each read, so the record's walk says its count at every file it lists.
    let clock = 0;
    const lastBefore: Record<string, HomeMoveProgress | undefined> = {};
    const nowAt: Record<string, HomeMoveProgress | null> = {};
    const { outgoing, progress } = move(old, to, {
      localTasks: async () => {
        if (asked.size < tasks.length)
          return tasks.map((id) => ({ id, handle: id, movable: true }));
        looks += 1;
        return (looks === 1 ? tasks.slice(2) : []).map((id) => ({
          id,
          handle: id,
          movable: false,
          moving: { to: "mini" },
        }));
      },
      moveTask: async (id) => {
        asked.add(id);
        return { ok: true, text: "" };
      },
      projects: () => [
        { id: "r1", path: old.project },
        { id: "r2", path: second },
      ],
      now: () => (clock += 1_000),
      ask: async (_id, channel, args) => {
        if (channel === HOME_PACK_ORDER) {
          const [order] = args as [{ files?: RecordFile[]; piece?: { path: string } }];
          const what = order.piece?.path.startsWith("projects/") ? order.piece.path : "record";
          if (!(what in lastBefore)) lastBefore[what] = progress.at(-1);
          // A Devices tab opened now reads the push it would have heard last.
          if (!(what in nowAt)) nowAt[what] = outgoing.now();
        }
        const answer = await to.incoming.answer(
          channel as HomeMoveOrderChannel,
          JSON.parse(JSON.stringify(args)),
        );
        return JSON.parse(JSON.stringify(answer));
      },
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });

    // Before the stop, each line once, in the order the move does it.
    const beforeStop = progress.slice(
      0,
      progress.findIndex((step) => step.stage === "stopping"),
    );
    const lines = beforeStop.map((step) => step.text).filter((text, n, all) => text !== all[n - 1]);
    const listed = lines.filter((text) => text.startsWith("Listing"));
    expect(lines.slice(0, 5)).toEqual([
      HOME_MOVE_WORDS.started("Mac mini"),
      HOME_MOVE_WORDS.tasks(0, 3, "Mac mini"),
      HOME_MOVE_WORDS.tasks(2, 3, "Mac mini"),
      HOME_MOVE_WORDS.projects(1, 2, "Mac mini"),
      HOME_MOVE_WORDS.projects(2, 2, "Mac mini"),
    ]);
    expect(lines.slice(5, 5 + listed.length)).toEqual(listed);
    expect(listed[0]).toBe(HOME_MOVE_WORDS.listing("Mac mini"));
    expect(listed.length).toBeGreaterThan(2);
    expect(listed.at(-1)).toBe(HOME_MOVE_WORDS.listing("Mac mini", listed.length - 1));
    expect(lines.slice(5 + listed.length)).toEqual([HOME_MOVE_WORDS.copying("Mac mini")]);
    expect(lines[2]).toBe("Moving started tasks to Mac mini first: 2 of 3 moved so far.");
    // The tasks' count is in their words: only the copy carries a count the window draws beside it.
    for (const step of beforeStop)
      if (step.done !== undefined) expect(step.text).toBe(HOME_MOVE_WORDS.copying("Mac mini"));

    // Each project's line stands while its bundle crosses, and the copy's line before the record's first order.
    expect(lastBefore["projects/0.bundle"]?.text).toBe(HOME_MOVE_WORDS.projects(1, 2, "Mac mini"));
    expect(lastBefore["projects/1.bundle"]?.text).toBe(HOME_MOVE_WORDS.projects(2, 2, "Mac mini"));
    expect(lastBefore.record).toMatchObject({
      stage: "copying",
      text: HOME_MOVE_WORDS.copying("Mac mini"),
      done: 0,
    });

    // The last copy at the stop lists and counts the same way, past Cancel.
    const atStop = progress.slice(progress.findIndex((step) => step.stage === "stopping"));
    expect(atStop.map((step) => step.text)).toContain(HOME_MOVE_WORDS.listing("Mac mini"));
    expect(atStop.find((step) => step.text === HOME_MOVE_WORDS.copying("Mac mini"))).toMatchObject({
      stage: "stopping",
      done: 0,
    });

    // The steps beside each line (the captain: the window "showed 2/3 "moving
    // first task" for a long time when it was not doing that"): every push
    // carries them, and once a later step runs, every earlier one reads done.
    const state = (push: HomeMoveProgress, id: string) =>
      push.move?.steps.find((step) => step.id === id)?.state;
    for (const push of progress)
      expect(push.move?.steps.map((step) => step.id)).toEqual(HOME_MOVE_STEPS);
    for (const push of progress.filter((each) => each.text.startsWith("Packing")))
      expect([state(push, "tasks"), state(push, "projects")]).toEqual(["done", "now"]);
    for (const push of progress.filter(
      (each) => each.stage === "copying" && each.done !== undefined,
    ))
      expect(["tasks", "projects", "list"].map((id) => state(push, id))).toEqual([
        "done",
        "done",
        "done",
      ]);
    expect(lastBefore.record?.move?.steps.find((step) => step.id === "tasks")).toMatchObject({
      state: "done",
      done: 3,
      total: 3,
    });
    // The whole move's share never goes down, and is whole only once the first mate runs there.
    const shares = progress.map((push) => moveShare(push.move?.steps ?? []));
    for (let n = 1; n < shares.length; n++)
      expect(shares[n]).toBeGreaterThanOrEqual(shares[n - 1] ?? 0);
    expect(shares.indexOf(1)).toBe(progress.length - 1);
    expect(progress.at(-1)?.stage).toBe("moved");
    expect(nowAt.record).toEqual(lastBefore.record);
    expect(nowAt["projects/1.bundle"]).toEqual(lastBefore["projects/1.bundle"]);
  });

  it("refuses a second click while the first one's Ready list is still read", async () => {
    const old = oldHome();
    const to = destination();
    const { outgoing, progress } = move(old, to);
    const [first, second] = await Promise.all([outgoing.start("mini"), outgoing.start("mini")]);
    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: false, text: HOME_MOVE_WORDS.alreadyMoving });
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
  });

  it("stops a move cancelled before the stop, and the first mate never stops", async () => {
    const old = oldHome();
    const to = destination();
    const cancelled: string[] = [];
    const { outgoing, progress, held } = move(old, to, {
      // The task is still crossing when the captain cancels.
      localTasks: async () => [
        { id: "task-1", handle: 'INF-1 "Fix the footer"', movable: true, moving: { to: "mini" } },
      ],
      cancelTask: (id) => cancelled.push(id),
    });
    await outgoing.start("mini");
    await vi.waitFor(() => expect(progress.at(-1)?.stage).toBe("tasks"));
    expect(outgoing.cancel()).toEqual({ ok: true, text: HOME_MOVE_WORDS.cancelling });
    expect(await finished(progress)).toMatchObject({
      stage: "cancelled",
      text: HOME_MOVE_WORDS.cancelled,
    });
    expect(held).toEqual([]);
    expect(cancelled).toEqual(["task-1"]);
    expect(outgoing.moving()).toBe(false);
  });

  it("stops a project part-way across when the move is cancelled, sending none of its later pieces", async () => {
    const old = oldHome();
    // A project whose bundle takes three pieces: a committed nine-megabyte file that does not compress, such as a photo.
    writeFileSync(join(old.project, "photo.jpg"), randomBytes(9 * 1024 * 1024));
    sh(old.project, "add", ".");
    sh(old.project, "commit", "-q", "-m", "photo");
    const to = destination();
    const pieces: { path: string; offset: number }[] = [];
    const answers: { ok: boolean; text: string }[] = [];
    let cancel = () => ({ ok: false, text: "" });
    const { outgoing, progress, held } = move(old, to, {
      ask: async (_id, channel, args) => {
        if (channel === HOME_PACK_ORDER) {
          const [{ piece }] = args as [{ piece?: { path: string; offset: number } }];
          if (piece) pieces.push({ path: piece.path, offset: piece.offset });
          if (pieces.length === 1) answers.push(cancel());
        }
        const answer = await to.incoming.answer(
          channel as HomeMoveOrderChannel,
          JSON.parse(JSON.stringify(args)),
        );
        return JSON.parse(JSON.stringify(answer));
      },
    });
    cancel = () => outgoing.cancel();
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({
      stage: "cancelled",
      text: HOME_MOVE_WORDS.cancelled,
    });
    expect(answers).toEqual([{ ok: true, text: HOME_MOVE_WORDS.cancelling }]);
    expect(pieces).toEqual([{ path: "projects/0.bundle", offset: 0 }]);
    expect(held).toEqual([]);
    expect(outgoing.moving()).toBe(false);
    await vi.waitFor(() =>
      expect(filesUnder(join(to.homeData, "work", HOME_ARRIVING_DIR))).toEqual([]),
    );
  });

  // A record file written after the stop's list was made (INF-9142's reproduction):
  // the list says one size, the bytes that cross hold more.
  it("moves a conversation that grew after the stop's list was made, carrying the bytes that crossed", async () => {
    const old = oldHome();
    mkdirSync(join(old.userData, "knowledge"), { recursive: true });
    // Nine files of a whole piece each, listed before the conversation: each
    // crosses in pieces as an order of its own, and the stop holds eight of
    // them on their way, so the conversation is read only once one is answered.
    const big = (n: number, fill: string) =>
      writeFileSync(join(old.userData, "knowledge", `big-${n}.md`), fill.repeat(PACK_BYTES));
    for (let n = 1; n <= 9; n++) big(n, "a");
    const growing = join(old.userData, "crewmates", "task-1", "sessions", "growing.jsonl");
    writeFileSync(growing, '{"turn":1}\n');
    const to = destination();
    let stopped = false;
    let grewWith = 0;
    const held: (() => void)[] = [];
    const { outgoing, progress, handOvers } = move(old, to, {
      // The stop changes every one of them, so each crosses again and the list holds the conversation's size at the stop.
      quiesce: async () => {
        for (let n = 1; n <= 9; n++) big(n, "b");
        writeFileSync(growing, '{"turn":1}\n{"turn":2}\n');
        stopped = true;
      },
      ask: async (_id, channel, args) => {
        const piece =
          channel === HOME_PACK_ORDER
            ? (args as [{ piece?: { path: string; offset: number } }])[0].piece
            : undefined;
        if (stopped && piece?.path.startsWith("knowledge/big-")) {
          if (piece.offset === 0 && grewWith === 0) {
            await new Promise<void>((release) => {
              held.push(release);
              if (held.length < HOME_MOVE_ORDERS_IN_FLIGHT) return;
              // Eight on their way: the conversation, listed after the ninth, is not read yet.
              writeFileSync(growing, '{"turn":1}\n{"turn":2}\n{"turn":3}\n');
              grewWith = held.length;
              for (const each of held) each();
            });
          }
        }
        const answer = await to.incoming.answer(
          channel as HomeMoveOrderChannel,
          JSON.parse(JSON.stringify(args)),
        );
        return JSON.parse(JSON.stringify(answer));
      },
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
    expect(grewWith).toBe(8);
    expect(handOvers).toEqual([expect.objectContaining({ name: "Mac mini" })]);
    expect(to.started).toEqual([to.homeData]);
    expect(
      readFileSync(join(to.homeData, "crewmates", "task-1", "sessions", "growing.jsonl"), "utf8"),
    ).toBe('{"turn":1}\n{"turn":2}\n{"turn":3}\n');
    expect(readFileSync(join(to.homeData, "knowledge", "big-9.md"), "utf8")).toBe(
      "b".repeat(PACK_BYTES),
    );
  });

  it("raises the new home's real sign-in cards only for what is missing, counting a host sign-in it cannot read now as present", () => {
    const to = destination();
    keepSignInsToAsk(to.homeData, "MacBook Pro", {
      providers: [{ id: "claude", name: "Claude" }],
      forges: [
        { host: "github.com", name: "GitHub" },
        { host: "gitlab.com", name: "GitLab" },
        { host: "codeberg.org", name: "Codeberg" },
      ],
    });
    const cards = cardServiceSetup().make();
    const accounts: { providerId: string }[] = [];
    const sinks: CoreEventSink[] = [];
    const services = {
      paths: { userData: to.homeData },
      supervisor: { cards },
      vault: { list: () => accounts },
      forges: {
        view: () => ({
          signIns: [
            // A saved sign-in reads unknown at start and unavailable offline; only the host's refusal is absent.
            { host: "github.com", state: "unknown" },
            { host: "gitlab.com", state: "unavailable" },
            { host: "codeberg.org", state: "needs_reauth" },
          ],
        }),
      },
      // A project lives on each host, so each one's sign-in is in use here.
      repos: {
        list: () =>
          ["github.com", "gitlab.com", "codeberg.org"].map((name) => ({ host: { name } })),
      },
      scheduler: { listeners: () => 0 },
    } as unknown as CoreServices;
    askSignInsAgainAt(services, (sink) => {
      sinks.push(sink);
      return () => {};
    });
    const up = () =>
      [
        `${SIGN_IN_AGAIN_CARD}provider-claude`,
        `${SIGN_IN_AGAIN_CARD}forge-github.com`,
        `${SIGN_IN_AGAIN_CARD}forge-gitlab.com`,
        `${SIGN_IN_AGAIN_CARD}forge-codeberg.org`,
      ].filter((id) => cards.get(id) !== undefined);
    expect(up()).toEqual([
      `${SIGN_IN_AGAIN_CARD}provider-claude`,
      `${SIGN_IN_AGAIN_CARD}forge-codeberg.org`,
    ]);
    expect(cards.get(`${SIGN_IN_AGAIN_CARD}provider-claude`)).toMatchObject({
      author: "host",
      title: expect.stringContaining("Claude"),
    });
    // It lands with Claude's new account's sign-in started (INF-8749's spec).
    expect(
      cards.get(`${SIGN_IN_AGAIN_CARD}provider-claude`)?.actions.find((a) => a.id === "sign-in")
        ?.effect,
    ).toEqual({ kind: "open", target: "subscriptions", addAccount: "claude" });
    // Claude is signed in there: the next quota push takes its card down, and Codeberg's stays.
    accounts.push({ providerId: "claude" });
    for (const sink of sinks) sink("inf:quota", {} as never);
    expect(up()).toEqual([`${SIGN_IN_AGAIN_CARD}forge-codeberg.org`]);
  });
});
