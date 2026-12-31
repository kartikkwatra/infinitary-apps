import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, win32 } from "node:path";
import type { FileOrderChannel } from "@shared/files";
import { englishOf } from "@shared/i18n/said";
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { DeviceOutOfReachError } from "../connection/connection";
import { placeLocalityChallenge } from "../devices/locality";
import { LOCAL_MACHINE_ID } from "../session/session";
import { deliverHandoverFile, handoverFileName } from "../tasks/handoverFiles";
import { FileReach, privateFolders, protectedPlaces } from "./fileReach";
import { type FileComputer, FileRouter, splitTarget } from "./fileRouter";
import { readsThisDisk } from "./sameDisk";

/**
 * The home's side of the files command (docs/files.md): every task's list
 * and copy, wherever the task runs and wherever the file is. Each computer
 * here is a real `FileReach` on a scratch home; an order to the computer
 * that runs work crosses as JSON, as it does on the connection. The home
 * finds where a task runs through the real `readsThisDisk`.
 */

/** A computer of its own, whose disk is not the home's. */
const MINI = "device-mini";
/** Computers that run work as other macOS users on the home's own Mac. */
const BUILDER = "device-builder";
const PAINTER = "device-painter";

function reachOn(name: string) {
  // As the computer names it once links are followed, as a copy's `from` does.
  const home = realpathSync(scratchDir(`infinitary-files-${name}-home-`));
  const userData = join(home, "Library", "Application Support", "infinitary");
  mkdirSync(join(userData, "accounts"), { recursive: true });
  writeFileSync(join(userData, "accounts", "registry.json"), "{}");
  mkdirSync(join(home, "Documents"), { recursive: true });
  const stagingDir = join(scratchDir(`infinitary-files-${name}-staging-`), "set-aside");
  const reach = new FileReach({
    home,
    protectedPlaces: protectedPlaces({ userData, home }),
    privatePlaces: privateFolders(home),
    stagingDir,
  });
  return { home, userData, reach, stagingDir };
}

/**
 * An order's path as a Windows computer reads it, over this disk: its file
 * lies in the scratch home's Documents, whatever folder the path names.
 */
function onWindows(reach: FileReach, home: string) {
  return async (channel: FileOrderChannel, args: unknown) => {
    const [order] = args as [{ path?: string }];
    if (order.path === undefined) return reach.answer(channel, args);
    const answer = await reach.answer(channel, [
      { path: join(home, "Documents", win32.basename(order.path)) },
    ]);
    const path = win32.normalize(order.path.replace(/^~/, "C:\\Users\\sam"));
    return { ...(answer as object), path };
  };
}

function setUp(
  options: { tamper?: boolean; otherUsers?: boolean; renamed?: boolean; windows?: boolean } = {},
) {
  const home = reachOn("home");
  const mini = reachOn("mini");
  // Another macOS user on the home's own Mac: its reader runs as that user, on the same disk.
  const builder = reachOn("builder");
  const painter = reachOn("painter");
  const readers = new Map([
    [MINI, mini],
    [BUILDER, builder],
    [PAINTER, painter],
  ]);
  // Folders of the captain's closed to that user. The test runs as one user, so each is
  // closed while that computer answers, as macOS closes a 0700 folder to every other user.
  const closedToBuilder: string[] = [];
  const tasks = new Map<string, { machine: string; running: boolean }>([
    ["task-home", { machine: LOCAL_MACHINE_ID, running: true }],
    ["task-mini", { machine: MINI, running: true }],
    ["task-builder", { machine: BUILDER, running: true }],
    ["task-painter", { machine: PAINTER, running: true }],
    ["task-closed", { machine: LOCAL_MACHINE_ID, running: false }],
  ]);
  const handover = new Map<string, string>(
    [...tasks.keys()].map((task) => [
      task,
      join(scratchDir(`infinitary-files-${task}-`), "handover"),
    ]),
  );
  const computers: FileComputer[] = [
    // `renamed`: the captain chose "Build box" for it (docs/devices.md, "A name the person chooses").
    options.renamed
      ? {
          id: MINI,
          name: "Build box",
          ownName: "Kun's Mac mini",
          inReach: true,
          answers: true,
          onThisMac: false,
        }
      : { id: MINI, name: "Kun's Mac mini", inReach: true, answers: true, onThisMac: false },
    { id: "device-imac", name: "Old iMac", inReach: true, answers: false, onThisMac: false },
    { id: "device-studio", name: "Studio", inReach: false, answers: true, onThisMac: false },
    ...(options.otherUsers
      ? [
          { id: BUILDER, name: "Builder", inReach: true, answers: true, onThisMac: true },
          { id: PAINTER, name: "Painter", inReach: true, answers: true, onThisMac: true },
        ]
      : []),
  ];
  const notes: { task: string; text: string }[] = [];
  const asked: FileOrderChannel[] = [];
  const orders: { machine: string; channel: FileOrderChannel; args: unknown }[] = [];
  // Where the home leaves the folder it asks a computer to list, each computer it asked, and those that do not answer.
  const everyUsers = scratchDir("infinitary-files-every-users-");
  const looks: string[] = [];
  const silent = new Set<string>();
  const fetchedDir = join(scratchDir("infinitary-files-fetched-"), "fetched");
  const router = new FileRouter({
    here: home.reach,
    homeName: () => (options.renamed ? "Desk" : "Kun's MacBook Pro"),
    ...(options.renamed ? { homeOwnName: () => "Kun's MacBook Pro" } : {}),
    computers: () => computers,
    ask: async (machine, channel, args) => {
      const reader = readers.get(machine);
      if (!reader) throw new Error(`No computer here answers for ${machine}.`);
      asked.push(channel);
      orders.push({ machine, channel, args });
      const closing = machine === BUILDER ? closedToBuilder : [];
      for (const folder of closing) chmodSync(folder, 0o000);
      let said: unknown;
      try {
        const sent = JSON.parse(JSON.stringify(args));
        said = options.windows
          ? await onWindows(reader.reach, reader.home)(channel, sent)
          : await reader.reach.answer(channel, sent);
      } finally {
        for (const folder of closing) chmodSync(folder, 0o700);
      }
      const answer = JSON.parse(JSON.stringify(said));
      if (options.tamper && channel === "inf:files:read") {
        const bytes = Buffer.from(answer.data, "base64");
        bytes[0] = (bytes[0] ?? 0) ^ 0xff;
        answer.data = bytes.toString("base64");
      }
      return answer;
    },
    readsThisDisk: (machine) =>
      readsThisDisk(
        async (folder) => {
          looks.push(machine);
          const reader = readers.get(machine);
          if (!reader || silent.has(machine)) throw new DeviceOutOfReachError();
          return JSON.parse(
            JSON.stringify(await reader.reach.answer("inf:files:list", [{ path: folder }])),
          );
        },
        () => {
          const left = placeLocalityChallenge(everyUsers);
          // Every reader here is on one disk, so what a computer of its own does not have is taken away first.
          if (machine === MINI) left.dispose();
          return left;
        },
      ),
    machineOf: (task) => tasks.get(task)?.machine ?? LOCAL_MACHINE_ID,
    refusal: (task) =>
      tasks.get(task)?.running
        ? undefined
        : "this task is not running, so it has no hand-over folder to save into.",
    deliver: async (task, path, name, sha256) => {
      const file = handoverFileName(name, sha256);
      return { file, path: await deliverHandoverFile(path, handover.get(task) ?? "", file) };
    },
    note: (task, line) =>
      notes.push({ task, text: typeof line === "string" ? line : englishOf(line) }),
    stagingDir: fetchedDir,
  });
  return {
    home,
    mini,
    builder,
    painter,
    closedToBuilder,
    computers,
    router,
    notes,
    asked,
    orders,
    everyUsers,
    looks,
    silent,
    handover,
    fetchedDir,
  };
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function leftIn(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir) : [];
}

describe("the files command at the home", () => {
  it("names every computer, which ones are in reach, and the one the task runs on", async () => {
    const { router } = setUp();
    expect(await router.forTask("task-mini").computers()).toEqual({
      data: {
        computers: [
          {
            name: "Kun's MacBook Pro",
            role: "the computer where your first mate lives",
            reach: "in reach",
            thisTask: false,
          },
          { name: "Kun's Mac mini", role: "runs work", reach: "in reach", thisTask: true },
          {
            name: "Old iMac",
            role: "runs work",
            reach: "needs Infinitary updated",
            thisTask: false,
          },
          { name: "Studio", role: "runs work", reach: "out of reach", thisTask: false },
        ],
      },
    });
  });

  // The plan's "both names select the same computer": the name the captain chose and the computer's own.
  it("names a renamed computer by its chosen name with its own beside it, and answers to both", async () => {
    const { home, mini, router } = setUp({ renamed: true });
    writeFileSync(join(mini.home, "Documents", "clips.csv"), "clip,length\n");
    writeFileSync(join(home.home, "Documents", "notes.txt"), "notes\n");
    const files = router.forTask("task-home");
    const { computers } = (await files.computers()).data as { computers: object[] };
    expect(computers.slice(0, 2)).toEqual([
      {
        name: "Desk",
        ownName: "Kun's MacBook Pro",
        role: "the computer where your first mate lives",
        reach: "in reach",
        thisTask: true,
      },
      {
        name: "Build box",
        ownName: "Kun's Mac mini",
        role: "runs work",
        reach: "in reach",
        thisTask: false,
      },
    ]);
    for (const word of ["build box", "Kun's Mac mini"])
      expect((await files.list(`${word}:~/Documents`)).data).toMatchObject({
        computer: "Build box",
        entries: [{ name: "clips.csv", kind: "file" }],
      });
    const there = router.forTask("task-mini");
    for (const word of ["desk", "Kun's MacBook Pro"])
      expect((await there.list(`${word}:~/Documents`)).data).toMatchObject({
        entries: [{ name: "notes.txt", kind: "file" }],
      });
  });

  it("copies a file from a computer that runs work into a home task's hand-over folder, and notes it", async () => {
    const { mini, router, notes, asked, handover, fetchedDir } = setUp();
    const bytes = Buffer.from("clip,length\nintro,12\n".repeat(400_000));
    writeFileSync(join(mini.home, "Documents", "clips.csv"), bytes);
    const files = router.forTask("task-home");
    const listing = await files.list("kuns mac mini:~/Documents");
    expect(listing.data).toMatchObject({
      computer: "Kun's Mac mini",
      entries: [{ name: "clips.csv", kind: "file", size: bytes.length }],
    });
    const copied = await files.copy("Kun's Mac mini:~/Documents/clips.csv");
    const into = join(
      handover.get("task-home") ?? "",
      handoverFileName("clips.csv", sha256(bytes)),
    );
    expect(copied).toEqual({
      data: {
        copied: into,
        from: `Kun's Mac mini:${join(mini.home, "Documents", "clips.csv")}`,
        size: bytes.length,
        sha256: sha256(bytes),
      },
    });
    expect(readFileSync(into).equals(bytes)).toBe(true);
    expect(statSync(into).mode & 0o777).toBe(0o600);
    expect(asked.filter((channel) => channel === "inf:files:read").length).toBeGreaterThan(1);
    expect(asked.at(-1)).toBe("inf:files:release");
    expect(notes).toEqual([
      {
        task: "task-home",
        text: `copied ${join(mini.home, "Documents", "clips.csv")} from Kun's Mac mini into its hand-over folder (8.0 MB)`,
      },
    ]);
    expect(leftIn(mini.stagingDir)).toEqual([]);
    expect(leftIn(fetchedDir)).toEqual([]);
  });

  it("copies the home's database in use for a crewmate on a computer that runs work", async () => {
    const { home, router, handover, asked } = setUp();
    const file = join(home.userData, "firstmate.db");
    const db = new Database(file);
    try {
      db.pragma("journal_mode = WAL");
      db.exec("create table tasks (key text); insert into tasks values ('INF-2468')");
      const copied = await router.forTask("task-mini").copy(`home:${file}`);
      expect(copied.data).toMatchObject({
        from: `Kun's MacBook Pro:${file}`,
        database: "copied through its own backup, so it is complete",
      });
      const kept = String(copied.data?.copied);
      expect(kept.startsWith(handover.get("task-mini") ?? "-")).toBe(true);
      const copy = new Database(kept, { readonly: true });
      try {
        expect(copy.prepare("select key from tasks").all()).toEqual([{ key: "INF-2468" }]);
      } finally {
        copy.close();
      }
    } finally {
      db.close();
    }
    expect(asked).toEqual([]);
    expect(leftIn(home.stagingDir)).toEqual([]);
  });

  it("refuses in words a crewmate can act on, and copies nothing", async () => {
    const { home, mini, router, notes, handover } = setUp();
    writeFileSync(join(home.home, "Documents", "a.txt"), "a");
    writeFileSync(join(mini.home, "Documents", "b.txt"), "b");
    const cases: [string, string, string][] = [
      [
        "task-mini",
        "Kun's Mac mini:~/Documents/b.txt",
        "~/Documents/b.txt is on Kun's Mac mini, where this task runs: read it there with your own tools.",
      ],
      [
        "task-home",
        "Garage PC:~/x",
        "No computer is called Garage PC: name one of Kun's MacBook Pro, Kun's Mac mini, Old iMac, Studio.",
      ],
      ["task-home", "Studio:~/x", "Studio is out of reach now; ask again once it is back."],
      [
        "task-home",
        "Old iMac:~/x",
        "Infinitary on Old iMac must be updated before its files can be read.",
      ],
      [
        "task-home",
        "~/Documents/a.txt",
        "Name a computer and a path, such as home:~/Documents; run infinitary-files-axi for the computers' names.",
      ],
      [
        "task-closed",
        "Kun's Mac mini:~/Documents/b.txt",
        "Nothing was copied: this task is not running, so it has no hand-over folder to save into.",
      ],
      [
        "task-home",
        `Kun's Mac mini:${join(mini.userData, "accounts", "registry.json")}`,
        "is protected. The files command never copies the app's own sign-ins or keys.",
      ],
    ];
    for (const [task, target, words] of cases) {
      const answer = await router.forTask(task).copy(target);
      expect(answer.refused).toBe("refused");
      expect(answer.text).toContain(words);
    }
    expect(notes).toEqual([]);
    for (const dir of handover.values()) expect(leftIn(dir)).toEqual([]);
  });

  it("refuses a copy that did not arrive whole, and delivers nothing", async () => {
    const { mini, router, notes, handover, fetchedDir } = setUp({ tamper: true });
    writeFileSync(join(mini.home, "Documents", "b.txt"), "the real words");
    const answer = await router.forTask("task-home").copy("Kun's Mac mini:~/Documents/b.txt");
    expect(answer).toEqual({
      text: "The copy from Kun's Mac mini did not arrive whole; ask for it again.",
      refused: "refused",
    });
    expect(leftIn(handover.get("task-home") ?? "")).toEqual([]);
    expect(leftIn(fetchedDir)).toEqual([]);
    expect(leftIn(mini.stagingDir)).toEqual([]);
    expect(notes).toEqual([]);
  });

  it("reads a home file for another user on this Mac as that user, never one only the captain can read nor their private folders", async () => {
    const { home, builder, closedToBuilder, router, notes, orders, handover } = setUp({
      otherUsers: true,
    });
    const homeReads = vi.spyOn(home.reach, "snapshot");
    // A file only the captain can read: in a folder of theirs closed to every other user.
    const project = join(home.home, "Projects", "private");
    mkdirSync(project, { recursive: true, mode: 0o700 });
    writeFileSync(join(project, "plan.txt"), "the captain's plan", { mode: 0o600 });
    closedToBuilder.push(project);
    writeFileSync(join(home.home, "Documents", "letter.txt"), "dear");
    mkdirSync(join(home.home, ".ssh"));
    writeFileSync(join(home.home, ".ssh", "id_ed25519"), "key");
    mkdirSync(join(home.home, "Public"));
    const shared = Buffer.from("for everyone on this Mac");
    writeFileSync(join(home.home, "Public", "shared.txt"), shared);
    // A link outside the private folders that leads into one, followed as that user reads it.
    symlinkSync(join(home.home, "Documents"), join(home.home, "Public", "letters"));
    const files = router.forTask("task-builder");

    // What that user can read itself arrives, read on its own computer and noted as the home's.
    const copied = await files.copy("home:~/Public/shared.txt");
    expect(copied.data).toMatchObject({
      from: `Kun's MacBook Pro:${join(home.home, "Public", "shared.txt")}`,
      size: shared.length,
      sha256: sha256(shared),
    });
    expect(
      orders
        .filter((order) => order.channel === "inf:files:snapshot")
        .map((order) => [order.machine, order.args]),
    ).toEqual([[BUILDER, [{ path: join(home.home, "Public", "shared.txt") }]]]);

    const privateWords =
      "is in a private folder - Desktop, Documents, Library or ~/.ssh - which the files command never copies for another user on the same computer.";
    const cases: [string, string][] = [
      ["home:~/Documents/letter.txt", `~/Documents/letter.txt ${privateWords}`],
      ["home:~/.ssh/id_ed25519", `~/.ssh/id_ed25519 ${privateWords}`],
      ["home:~/Public/letters/letter.txt", `~/Public/letters/letter.txt ${privateWords}`],
      [
        `home:${join(home.userData, "accounts", "registry.json")}`,
        "is protected. The files command never copies the app's own sign-ins or keys.",
      ],
    ];
    // macOS closes the captain's 0700 folder to that user; a test run as root reads every folder.
    if (process.getuid?.() !== 0)
      cases.push([
        "home:~/Projects/private/plan.txt",
        `${join(project, "plan.txt")} could not be read: this computer's user may not read it.`,
      ]);
    for (const [target, words] of cases) {
      const answer = await files.copy(target);
      expect(answer.refused).toBe("refused");
      expect(answer.text).toContain(words);
    }
    expect(notes).toEqual([
      {
        task: "task-builder",
        text: `copied ${join(home.home, "Public", "shared.txt")} from Kun's MacBook Pro into its hand-over folder (${shared.length} bytes)`,
      },
    ]);
    expect(leftIn(handover.get("task-builder") ?? "")).toEqual([
      handoverFileName("shared.txt", sha256(shared)),
    ]);
    expect(homeReads).not.toHaveBeenCalled();
    expect(leftIn(builder.stagingDir)).toEqual([]);

    const listing = await files.list("home:~");
    const kinds = Object.fromEntries(
      ((listing.data?.entries ?? []) as { name: string; kind: string }[]).map((entry) => [
        entry.name,
        entry.kind,
      ]),
    );
    expect(kinds).toEqual({
      ".ssh": "protected",
      Documents: "protected",
      Library: "protected",
      Projects: "folder",
      Public: "folder",
    });

    // A task on another Mac keeps the full reach: the file only the captain can read arrives.
    const full = await router.forTask("task-mini").copy("home:~/Projects/private/plan.txt");
    expect(full.data).toMatchObject({
      from: `Kun's MacBook Pro:${join(project, "plan.txt")}`,
      size: "the captain's plan".length,
    });
    expect(homeReads).toHaveBeenCalledTimes(1);
  });

  // The reach INF-2468 set for a task that runs as another user on this Mac (docs/files.md, "Another user on this Mac").
  it("shows a task that runs as another user on this Mac every computer but the home and its own as closed", async () => {
    const { computers, router } = setUp({ otherUsers: true });
    const reaches = async (task: string) => {
      const { computers } = (await router.forTask(task).computers()).data as {
        computers: { name: string; reach: string }[];
      };
      return Object.fromEntries(computers.map((row) => [row.name, row.reach]));
    };
    // As the devices list has it there, and as the home finds it there (docs/files/another-user.md, "How the home knows").
    for (const listed of [true, false]) {
      for (const row of computers) if (row.id === BUILDER) row.onThisMac = listed;
      expect(await reaches("task-builder"), `listed: ${listed}`).toEqual({
        "Kun's MacBook Pro": "in reach",
        "Kun's Mac mini": "closed to this task",
        "Old iMac": "closed to this task",
        Studio: "closed to this task",
        Builder: "in reach",
        Painter: "closed to this task",
      });
    }
    const open = {
      "Kun's MacBook Pro": "in reach",
      "Kun's Mac mini": "in reach",
      "Old iMac": "needs Infinitary updated",
      Studio: "out of reach",
      Builder: "in reach",
      Painter: "in reach",
    };
    for (const task of ["task-home", "task-mini"]) expect(await reaches(task), task).toEqual(open);
  });

  // docs/files/another-user.md, "How the home knows": "nothing is read, and the task is told to ask again".
  it("reads nothing for a task while its computer does not answer where it runs, and finds it again on the next command", async () => {
    const { home, router, looks, silent, orders, notes, everyUsers, handover } = setUp();
    writeFileSync(join(home.home, "Documents", "letter.txt"), "dear");
    const listed = vi.spyOn(home.reach, "list");
    const copied = vi.spyOn(home.reach, "snapshot");
    const files = router.forTask("task-mini");
    const commands = [
      () => files.computers(),
      () => files.list("home:~/Documents"),
      () => files.copy("home:~/Documents/letter.txt"),
    ];
    silent.add(MINI);
    for (const command of commands)
      expect(await command()).toEqual({
        refused: "refused",
        text: "Nothing was read: the computer where your first mate lives could not check with Kun's Mac mini where this task runs (That computer is out of reach, so nothing was sent). Ask again, and if it stays so, report what you need with needs_firstmate.",
      });
    expect(listed).not.toHaveBeenCalled();
    expect(copied).not.toHaveBeenCalled();
    expect(orders).toEqual([]);
    expect(notes).toEqual([]);
    expect(leftIn(handover.get("task-mini") ?? "")).toEqual([]);

    silent.delete(MINI);
    for (const command of commands) expect((await command()).refused).toBeUndefined();
    expect(looks).toEqual(new Array(6).fill(MINI));
    expect(leftIn(everyUsers)).toEqual([]);
  });

  // The same rule over every pair of a task's computer and a file's, each way the home learns where
  // the task runs, each reach a computer can have and both commands: a task that runs as another user
  // on this Mac reads what that user may at the home and files on no other computer, one whose
  // computer does not answer reads nothing, and every other task keeps its reach.
  it("reads a file for a task only where that task may read, for every pair of computers", async () => {
    const {
      home,
      mini,
      builder,
      painter,
      computers,
      router,
      notes,
      orders,
      looks,
      silent,
      handover,
    } = setUp({ otherUsers: true });
    const places = [
      { task: "task-home", id: LOCAL_MACHINE_ID, name: "Kun's MacBook Pro", onHomeDisk: true },
      { task: "task-mini", id: MINI, name: "Kun's Mac mini", onHomeDisk: false },
      { task: "task-builder", id: BUILDER, name: "Builder", onHomeDisk: true },
      { task: "task-painter", id: PAINTER, name: "Painter", onHomeDisk: true },
    ];
    for (const computer of [home, mini, builder, painter])
      for (const folder of ["Public", "Documents"]) {
        mkdirSync(join(computer.home, folder), { recursive: true });
        writeFileSync(join(computer.home, folder, "plan.txt"), "plan");
      }
    const ways = [
      { listed: true, answers: true },
      { listed: false, answers: true },
      { listed: false, answers: false },
    ];
    const atHome = [
      { folder: "Public", inReach: true, answers: true, words: undefined },
      { folder: "Documents", inReach: true, answers: true, words: undefined },
    ];
    const elsewhere = [
      { folder: "Public", inReach: true, answers: true, words: undefined },
      { folder: "Public", inReach: false, answers: true, words: "is out of reach now" },
      {
        folder: "Public",
        inReach: true,
        answers: false,
        words: "must be updated before its files can be read",
      },
    ];
    let cases = 0;
    for (const from of places)
      for (const way of from.id === LOCAL_MACHINE_ID ? ways.slice(0, 1) : ways)
        for (const at of places)
          for (const state of at.id === LOCAL_MACHINE_ID ? atHome : elsewhere)
            for (const command of ["list", "copy"] as const) {
              // A task's own computer is asking, so it is in reach and current.
              if (from === at && state.words) continue;
              const runs = computers.find((computer) => computer.id === from.id);
              if (runs) runs.onThisMac = way.listed;
              if (!way.answers) silent.add(from.id);
              const row = computers.find((computer) => computer.id === at.id);
              if (row) Object.assign(row, { inReach: state.inReach, answers: state.answers });
              const taken = leftIn(handover.get(from.task) ?? "");
              orders.length = 0;
              notes.length = 0;
              looks.length = 0;
              const answer = await router
                .forTask(from.task)
                [command](`${at.name}:~/${state.folder}${command === "copy" ? "/plan.txt" : ""}`);
              const label = `${command} of ${state.folder} on ${at.name} for ${from.task}, ${JSON.stringify(way)}, ${state.words ?? "in reach"}`;
              const runsHere = from.id === LOCAL_MACHINE_ID;
              const anotherUser = !runsHere && (way.listed || from.onHomeDisk);
              const refusal = !way.answers
                ? `could not check with ${from.name} where this task runs`
                : from === at
                  ? "where this task runs: read it there with your own tools"
                  : anotherUser && at.id !== LOCAL_MACHINE_ID
                    ? `cannot read files on ${at.name}: report what you need from there with needs_firstmate`
                    : anotherUser && state.folder === "Documents"
                      ? "is in a private folder"
                      : state.words;
              expect(looks, label).toEqual(runsHere || way.listed ? [] : [from.id]);
              if (refusal) {
                expect(answer.refused, label).toBe("refused");
                expect(answer.text, label).toContain(refusal);
                expect(orders, label).toEqual([]);
                expect(notes, label).toEqual([]);
                expect(leftIn(handover.get(from.task) ?? ""), label).toEqual(taken);
              } else {
                expect(answer.refused, label).toBeUndefined();
                expect(answer.data, label).toMatchObject(
                  command === "copy"
                    ? { size: 4 }
                    : { computer: at.name, entries: [{ name: "plan.txt", kind: "file" }] },
                );
                // A home file is read by the home itself, or by the other user's own computer.
                const reader = at.id !== LOCAL_MACHINE_ID ? at.id : anotherUser ? from.id : null;
                expect([...new Set(orders.map((order) => order.machine))], label).toEqual(
                  reader ? [reader] : [],
                );
                expect(notes.length, label).toBe(command === "copy" ? 1 : 0);
              }
              if (row) Object.assign(row, { inReach: true, answers: true });
              silent.clear();
              cases += 1;
            }
    // Two commands. A task at the home: two folders there, and three computers in three states each.
    // A task on each of three other computers, found three ways: two folders at the home, its own
    // computer, and two others in three states each.
    expect(cases).toBe(2 * (2 + 3 * 3 + 3 * 3 * (2 + 1 + 2 * 3)));
  });

  // Outside issue #1396: the home misread a drive path after a Windows computer's name.
  it("copies a file a Windows computer names by drive, share or home folder, under the file's own name", async () => {
    const { mini, router, orders, handover } = setUp({ windows: true });
    const bytes = Buffer.from("Boiler visit notes\nPressure 0.4 bar, relief valve replaced.\n");
    writeFileSync(join(mini.home, "Documents", "notes.txt"), bytes);
    const files = router.forTask("task-home");
    const paths = [
      "C:\\Users\\sam\\project\\notes.txt",
      "C:/Users/sam/project/notes.txt",
      "\\\\nas\\plans\\notes.txt",
      "~/project\\notes.txt",
    ];
    for (const path of paths) {
      const copied = await files.copy(`Kun's Mac mini:${path}`);
      expect(copied.data, path).toMatchObject({ sha256: sha256(bytes) });
    }
    expect(
      orders.filter((order) => order.channel === "inf:files:snapshot").map((order) => order.args),
    ).toEqual(paths.map((path) => [{ path }]));
    expect(leftIn(handover.get("task-home") ?? "")).toEqual([
      `${sha256(bytes).slice(0, 16)}-notes.txt`,
    ]);
  });

  // docs/files.md, "The command": "A path is absolute, or starts with `~`", on whichever system wrote it.
  it("reads back every computer and path written as one target", () => {
    const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"];
    const paths = [
      ...letters.flatMap((letter) => [`${letter}:\\Users\\sam`, `${letter}:/Users/sam`]),
      "\\\\nas\\plans\\a.txt",
      "/Users/sam/a:b.txt",
      "/",
      "~",
      "~/Documents",
      "~\\Documents",
    ];
    for (const computer of ["home", "Kun's Mac mini", "Studio PC", "lab:1"])
      for (const path of paths)
        expect(splitTarget(`${computer}:${path}`), `${computer}:${path}`).toEqual({
          computer,
          path,
        });
  });

  it("splits a target at the colon that starts its path", () => {
    expect(splitTarget("Kun's Mac mini:~/Documents")).toEqual({
      computer: "Kun's Mac mini",
      path: "~/Documents",
    });
    expect(splitTarget("home:/a:b.txt")).toEqual({ computer: "home", path: "/a:b.txt" });
    expect(splitTarget("home:")).toEqual({ computer: "home", path: "~" });
    expect(splitTarget("lab:1:/data")).toEqual({ computer: "lab:1", path: "/data" });
    expect(splitTarget("~/Documents")).toBeUndefined();
    expect(splitTarget(":/x")).toBeUndefined();
  });
});
