import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { SESSION_COPY_FROM_MAX } from "@shared/work";
import { PLACED_COPY_CHUNK_BYTES } from "@shared/workIdentity";
import { describe, expect, it } from "vitest";
import {
  LINK_ROWS,
  outside,
  snapshot,
  swapForLink,
  writeFiles,
} from "../../../tests/helpers/folderTrip";
import { stepsRead, writeSteps } from "../../../tests/helpers/leftDatabases";
import { type Answer, homeCopy, TASK, trip } from "../../../tests/helpers/recordTrip";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  ANTIGRAVITY_TOKEN_FILE_NAME,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE_NAME,
  applyAntigravityLink,
} from "../antigravity/antigravityFolder";
import { antigravityCrewHome } from "../antigravity/antigravityHomes";
import { removeInterruptedReturns } from "./recordCopy";

/**
 * A placed task's record on its way home: the work computer's real copy
 * (`PlacedTasks.copy`) answers the home's real copy (`RecordCopy`) order by
 * order, as the connection carries them. Part copies-never-follow-links of
 * the approved structural-cures plan: neither end reads or writes a file
 * outside the record by way of a link, and the Antigravity sign-in stays
 * out on both ends (170935822b, 9c6fc326e4).
 */

const SIGN_INS = [ANTIGRAVITY_TOKEN_FILE_NAME, ANTIGRAVITY_UNIFIED_TOKEN_FILE_NAME];

/** A sent piece of a file whole, as an older work computer's answer carries it. */
function piece(name: string, text: string): Answer["files"][number] {
  const data = Buffer.from(text);
  return { name, size: data.length, offset: 0, data: data.toString("base64") };
}

function plainFilesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => lstatSync(join(dir, name)).isFile())
    .map((name) => name.split(sep).join("/"))
    .sort();
}

/** INF-20701: return accepts earlier workers' history, never their machine-local store. */
it("keeps the live Antigravity store when an earlier worker sends its own", async () => {
  const root = scratchDir("record-return-legacy-");
  const recordDir = join(root, "sessions");
  const store = "antigravity/antigravity-cli/conversations/c1.db";
  writeFiles(recordDir, [store]);
  const copy = homeCopy(recordDir, async () => ({
    files: [piece(store, "earlier worker's conversation"), piece("s1.jsonl", "returned history")],
    more: false,
  }));
  await copy.copyAgain();
  expect(readFileSync(join(recordDir, store), "utf8")).toBe(`content of ${store}\n`);
  expect(readFileSync(join(recordDir, "s1.jsonl"), "utf8")).toBe("returned history");
});

/** Outside issue #2400: an older database's log left beside the newer one loses its newest rows. */
it("brings a database in the record home whole over an older one left with its log", async () => {
  const root = scratchDir("record-return-database-");
  const { sessions, recordDir, copy } = trip(root);
  writeSteps(join(recordDir, "notes.db"), 1, 33, "its log");
  writeSteps(join(sessions, "notes.db"), 1, 111, "closed");
  await copy.copyAgain();
  expect(stepsRead(join(recordDir, "notes.db"), root)).toBe(
    "111 rows to step 111, 0 half made, check ok",
  );
});

/** INF-20701: an interrupted return cannot leave an unswept second copy in a live task folder. */
it("continues clearing interrupted returns if a worker's earlier copy cannot be removed", async () => {
  const root = scratchDir("record-return-boot-");
  const refused = "message-draft";
  writeFiles(root, [
    `${refused}/sessions.returning/sessions/s1.jsonl`,
    `${TASK}/sessions.returning/sessions/s1.jsonl`,
    `${TASK}/sessions/s1.jsonl`,
  ]);
  const blocked = join(root, refused, "sessions.returning");
  const failures: unknown[] = [];
  await removeInterruptedReturns(
    [join(root, refused, "sessions"), join(root, TASK, "sessions")],
    (error) => failures.push(error),
    async (path) => {
      if (path === blocked) throw Object.assign(new Error("file in use"), { code: "EBUSY" });
      await rm(path, { recursive: true, force: true });
    },
  );
  expect(failures).toHaveLength(1);
  expect(existsSync(blocked)).toBe(true);
  expect(existsSync(join(root, TASK, "sessions.returning"))).toBe(false);
  expect(readFileSync(join(root, TASK, "sessions/s1.jsonl"), "utf8")).toBe(
    `content of ${TASK}/sessions/s1.jsonl\n`,
  );
});

describe("a placed task's record copied home", () => {
  it.each(LINK_ROWS)(
    "brings the record home and nothing reached through $row on the work computer",
    async ({ plant, plain }) => {
      const root = scratchDir("record-trip-work-");
      const outsideDir = outside(root);
      const before = snapshot(outsideDir);
      const { sessions, recordDir, copy } = trip(root);
      writeFiles(sessions, ["session-1.jsonl", "sub/notes.md"]);
      plant(join(sessions, "sub", "x"), outsideDir);

      await copy.copy();

      expect(plainFilesUnder(recordDir)).toEqual(
        plain ? ["session-1.jsonl", "sub/notes.md", "sub/x"] : ["session-1.jsonl", "sub/notes.md"],
      );
      expect(readFileSync(join(recordDir, "sub", "notes.md"), "utf8")).toBe(
        "content of sub/notes.md\n",
      );
      expect(snapshot(outsideDir)).toEqual(before);
    },
  );

  it.each(LINK_ROWS)(
    "writes nothing through $row at a sent name or a folder above it in the home's copy",
    async ({ plant }) => {
      const root = scratchDir("record-trip-home-");
      const outsideDir = outside(root);
      const before = snapshot(outsideDir);
      const { sessions, recordDir, copy } = trip(root);
      writeFiles(sessions, ["session-1.jsonl", "a.md", "sub/b.md"]);
      mkdirSync(recordDir, { recursive: true });
      plant(join(recordDir, "a.md"), outsideDir);
      plant(join(recordDir, "sub"), outsideDir);
      const home = snapshot(recordDir);

      await copy.copy();

      expect(snapshot(outsideDir)).toEqual(before);
      expect(snapshot(recordDir)).toEqual({
        ...home,
        "session-1.jsonl": "file content of session-1.jsonl\n",
      });
    },
  );

  // Review of part copies-never-follow-links: a refused file that filled an order's budget came back in every order.
  it.each(LINK_ROWS)(
    "goes on past a file over one order's budget it refuses at $row",
    async ({ plant }) => {
      const root = scratchDir("record-trip-refused-");
      const outsideDir = outside(root);
      const before = snapshot(outsideDir);
      const { sessions, recordDir, copy, sent } = trip(root);
      writeFileSync(join(sessions, "a.jsonl"), Buffer.alloc(PLACED_COPY_CHUNK_BYTES + 1, "a"));
      writeFiles(sessions, ["b.md"]);
      mkdirSync(recordDir, { recursive: true });
      plant(join(recordDir, "a.jsonl"), outsideDir);

      await copy.copy();

      expect(sent).toEqual(["a.jsonl", "b.md"]);
      expect(readFileSync(join(recordDir, "b.md"), "utf8")).toBe("content of b.md\n");
      expect(snapshot(outsideDir)).toEqual(before);
    },
  );

  // Review of part copies-never-follow-links: refused names pushed an order past what one order may name.
  it("names no more than one order may once refused names join a copy holding many staged files", async () => {
    const root = scratchDir("record-trip-refused-many-");
    const outsideDir = outside(root);
    const recordDir = join(root, "home", "sessions");
    writeFiles(recordDir, ["session-1.jsonl"]);
    for (let index = 0; index < SESSION_COPY_FROM_MAX - 1; index += 1)
      writeFiles(recordDir, [`staged/s1/skills/file-${index}.md`]);
    for (const name of ["a.md", "b.md"])
      symlinkSync(join(outsideDir, "file.md"), join(recordDir, name));
    const named: number[] = [];
    const answers: Answer[] = [
      { files: [piece("a.md", "first\n"), piece("b.md", "second\n")], more: true },
      { files: [], more: false },
    ];
    const copy = homeCopy(recordDir, async (order) => {
      named.push(order.from.length);
      return answers.shift() as Answer;
    });

    await copy.copy();

    expect(named).toHaveLength(2);
    expect(named.every((count) => count <= SESSION_COPY_FROM_MAX)).toBe(true);
  });

  it("writes nothing under a folder of the home's copy swapped for a link mid-copy", async () => {
    const root = scratchDir("record-trip-swap-");
    const outsideDir = outside(root);
    const before = snapshot(outsideDir);
    const recordDir = join(root, "home", "sessions");
    const answers: Answer[] = [
      { files: [piece("sub/one.md", "first\n")], more: true },
      { files: [piece("sub/two.md", "second\n")], more: false },
    ];
    const copy = homeCopy(recordDir, async () => {
      const next = answers.shift() as Answer;
      if (answers.length === 0) swapForLink(join(recordDir, "sub"), outsideDir);
      return next;
    });

    await copy.copy();

    expect(snapshot(outsideDir)).toEqual(before);
    expect(lstatSync(join(recordDir, "sub")).isSymbolicLink()).toBe(true);
  });
});

describe("the Antigravity sign-in on a record's way home", () => {
  const kinds = [
    { kind: "a symbolic link", platform: "linux" },
    { kind: "a hard link", platform: "win32" },
  ] as const;

  it.each(SIGN_INS.flatMap((name) => kinds.map((link) => ({ name, ...link }))))(
    "never sends $name the work computer holds as $kind",
    async ({ name, platform }) => {
      const root = scratchDir("record-trip-sign-in-");
      const account = join(root, "account", "antigravity-cli");
      mkdirSync(account, { recursive: true });
      writeFileSync(join(account, name), "fake-token-not-a-real-sign-in");
      const { sessions, recordDir, copy, sent } = trip(root);
      const program = join(await antigravityCrewHome(sessions), "antigravity-cli");
      applyAntigravityLink({ from: join(program, name), to: join(account, name) }, platform);
      writeFiles(program, ["conversations/c1.pb"]);
      writeFiles(sessions, ["session-1.jsonl"]);

      await copy.copy();

      // Nor its conversations beside it: a copy here would keep words from outside
      // that computer had removed (INF-17920).
      expect(sent).toEqual(["session-1.jsonl"]);
      expect(plainFilesUnder(recordDir)).toEqual(["session-1.jsonl"]);
    },
  );

  it.each(SIGN_INS)(
    "never sends %s the program wrote into the task's folder itself",
    async (name) => {
      const root = scratchDir("record-trip-own-");
      const { sessions, recordDir, copy, sent } = trip(root);
      const program = join(await antigravityCrewHome(sessions), "antigravity-cli");
      mkdirSync(program, { recursive: true });
      writeFileSync(join(program, name), "fake-token");
      writeFiles(sessions, ["session-1.jsonl"]);

      await copy.copy();

      expect(sent).toEqual(["session-1.jsonl"]);
      expect(plainFilesUnder(recordDir)).toEqual(["session-1.jsonl"]);
    },
  );

  // A work computer from before its copy left the sign-in out still sends
  // it, and a run on the home links the same name to the home's own account.
  it.each(kinds)(
    "leaves the home's own sign-in a run there linked as $kind as it was",
    async ({ platform }) => {
      const root = scratchDir("record-trip-older-");
      const account = join(root, "account", ANTIGRAVITY_TOKEN_FILE_NAME);
      mkdirSync(join(root, "account"), { recursive: true });
      writeFileSync(account, "fake-token-of-this-home");
      const recordDir = join(root, "home", "sessions");
      const link = join(
        await antigravityCrewHome(recordDir),
        "antigravity-cli",
        ANTIGRAVITY_TOKEN_FILE_NAME,
      );
      applyAntigravityLink({ from: link, to: account }, platform);
      const copy = homeCopy(recordDir, async () => ({
        files: [
          ...SIGN_INS.map((name) =>
            piece(`antigravity/antigravity-cli/${name}`, "fake-token-from-there"),
          ),
          piece("session-1.jsonl", '{"type":"user"}\n'),
        ],
        more: false,
      }));

      await copy.copy();

      expect(readFileSync(account, "utf8")).toBe("fake-token-of-this-home");
      if (platform === "win32") expect(statSync(link).ino).toBe(statSync(account).ino);
      else expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(existsSync(join(dirname(link), ANTIGRAVITY_UNIFIED_TOKEN_FILE_NAME))).toBe(false);
      expect(readFileSync(join(recordDir, "session-1.jsonl"), "utf8")).toBe('{"type":"user"}\n');
    },
  );
});
