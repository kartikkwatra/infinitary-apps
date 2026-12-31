import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { folderOwners, ownersAmong, under, workingFoldersFromLsof } from "./workingFolders";

/**
 * INF-4072 finding 3: a program counts against the task whose folders it works in.
 * The listing's shape is this Mac's `lsof -a -d cwd -u <uid> -F pn`.
 */
describe("a program's working folder names its task", () => {
  it("matches a working folder the system names by its real path to the task's folder", async () => {
    const tasksDir = scratchDir("infinitary-working-folders-");
    const work = join(tasksDir, "worktrees", "task-a");
    const temp = join(tasksDir, "tasks", "task-a", "temp");
    const other = join(tasksDir, "worktrees", "task-b");
    for (const dir of [work, temp, other]) mkdirSync(dir, { recursive: true });
    // macOS lists a working folder under /private/var for a task folder under /var.
    const listing = [
      "p255",
      "fcwd",
      "n/",
      "p4211",
      "fcwd",
      `n${join(realpathSync(work), "packages", "app")}`,
      "p4300",
      "fcwd",
      `n${realpathSync(temp)}`,
      "p4301",
      "fcwd",
      `n${realpathSync(other)}`,
      "p4302",
      "fcwd",
      `n${realpathSync(work)}-sibling`,
      "",
    ].join("\n");
    const folders = workingFoldersFromLsof(listing);
    expect(folders.get(255)).toBe("/");
    const owners = await folderOwners(folders, [
      { taskId: "task-a", folders: [work, temp] },
      { taskId: "task-b", folders: [`${other}/`] },
    ]);
    expect(Object.fromEntries(owners)).toEqual({ 4211: "task-a", 4300: "task-a", 4301: "task-b" });
  });
});

/**
 * INF-23458: a reading looks each program's working folder up in one index of
 * the open tasks' folders. The expected owner is worked out here from the rule
 * itself, by cutting the path at its separators, not by the code's own index.
 */
describe("bounded check: a program counts as the first listed task whose folder holds it", () => {
  /** Every text of 1 to `length` characters from `letters`. */
  function texts(letters: readonly string[], length: number): string[] {
    let level = [""];
    const all: string[] = [];
    for (let size = 1; size <= length; size++) {
      level = level.flatMap((text) => letters.map((letter) => text + letter));
      all.push(...level);
    }
    return all;
  }

  it("holds for every path up to 4 characters and two tasks' folders up to 2, on either system", () => {
    const letters = ["a", "A", "/", "\\"];
    const paths = texts(letters, 4);
    const taskFolders = texts(letters, 2);
    const programs = new Map(paths.map((path, pid) => [pid, path]));
    let cases = 0;
    const differ: object[] = [];
    for (const separator of ["/", "\\"]) {
      const same = (text: string) => (separator === "\\" ? text.toLowerCase() : text);
      const holders = paths.map((path) => {
        const folders = new Set([same(path)]);
        for (let at = 0; at < path.length; at++)
          if (path[at] === separator) folders.add(same(path.slice(0, at)));
        return folders;
      });
      for (const first of taskFolders)
        for (const second of taskFolders) {
          const owners = ownersAmong(
            programs,
            [
              { taskId: "first", prefixes: [first] },
              { taskId: "second", prefixes: [second] },
            ],
            separator,
          );
          for (const [pid, folders] of holders.entries()) {
            const expected = folders.has(same(first))
              ? "first"
              : folders.has(same(second))
                ? "second"
                : undefined;
            if (owners.get(pid) !== expected)
              differ.push({ separator, path: paths[pid], first, second, expected });
            cases++;
          }
        }
    }
    expect(differ.slice(0, 5)).toEqual([]);
    expect(cases).toBe(2 * 20 * 20 * 340);
  });
});

describe("a Windows folder holds a path", () => {
  it("whatever case Windows names either in, and never a neighbour that only starts the same", () => {
    // Windows names one folder in more than one case (INF-4253): a program's
    // working folder reads as the shell wrote it, the task's as the app did.
    const task = ["C:\\Users\\kun\\AppData\\Roaming\\infinitary\\work\\worktrees\\858b7095"];
    expect(
      under(
        "c:\\users\\kun\\appdata\\roaming\\infinitary\\work\\worktrees\\858b7095\\src",
        task,
        "\\",
      ),
    ).toBe(true);
    expect(
      under("C:\\Users\\kun\\AppData\\Roaming\\infinitary\\work\\worktrees\\858b7095", task, "\\"),
    ).toBe(true);
    expect(
      under(
        "C:\\Users\\kun\\AppData\\Roaming\\infinitary\\work\\worktrees\\858b7095-old",
        task,
        "\\",
      ),
    ).toBe(false);
  });
});
