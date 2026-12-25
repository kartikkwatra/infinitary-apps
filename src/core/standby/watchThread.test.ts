import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SKIPPED_IN_TASK } from "../homeMove/record";
import { type WatchHeard, type WatchPlace, WatchThread, watchHere } from "./watchThread";

/**
 * Outside issue #1697: a Linux home's watch on its tasks' folders held the
 * main thread for minutes when a task's temporary folder full of packages
 * was removed, since Node's recursive watch there tracks every entry it
 * finds. The watch skips what the record skips, on every system, and on
 * a thread of its own it still names what changed.
 */

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

type Opened = { heard: Set<string>; lost: number; failed: string[] };

/** A tasks' folder shaped as a home's: a task's evidence beside its temporary and move folders. */
function tasksFolder(): string {
  const crewmates = join(scratchDir("infinitary-watch-thread-"), "crewmates");
  for (const folder of ["evidence", "temp", "move"])
    mkdirSync(join(crewmates, "t1", folder), { recursive: true });
  return crewmates;
}

const ways: [string, (places: WatchPlace[], opened: Opened) => () => void][] = [
  [
    "on the main thread",
    (places, opened) => watchHere(places, [...SKIPPED_IN_TASK], heardInto(opened)),
  ],
  [
    "on a thread of its own",
    (places, opened) => {
      const thread = new WatchThread(places, [...SKIPPED_IN_TASK], heardInto(opened), (why) =>
        opened.failed.push(why),
      );
      return () => thread.close();
    },
  ],
];

function heardInto(opened: Opened): WatchHeard {
  return {
    touched: (paths) => {
      for (const path of paths) opened.heard.add(path);
    },
    lost: () => {
      opened.lost += 1;
    },
    failed: (dir, why) => opened.failed.push(`${dir}: ${why}`),
  };
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Writes a file until the watch names it: a watch on a Mac may name nothing for its first moments. */
async function heardWrite(opened: Opened, abs: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!opened.heard.has(abs)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${abs}`);
    writeFileSync(abs, `${Date.now()}\n`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe.each(ways)("the watch on tasks' folders %s", (_way, open) => {
  it("names a task's evidence, even a folder named temp inside it, and nothing in its temporary or move folder", async () => {
    const crewmates = tasksFolder();
    const opened: Opened = { heard: new Set(), lost: 0, failed: [] };
    closing.push(open([{ dir: crewmates, recursive: true, inTasks: true }], opened));
    await heardWrite(opened, join(crewmates, "t1", "evidence", "first.log"));

    for (let index = 0; index < 50; index++) {
      writeFileSync(join(crewmates, "t1", "temp", `scratch-${index}.txt`), "this computer's only");
      writeFileSync(join(crewmates, "t1", "move", `pack-${index}.bin`), "this computer's only");
    }
    mkdirSync(join(crewmates, "t1", "temp", "node_modules", "left-pad"), { recursive: true });
    writeFileSync(join(crewmates, "t1", "temp", "node_modules", "left-pad", "index.js"), "");
    rmSync(join(crewmates, "t1", "move"), { recursive: true });
    mkdirSync(join(crewmates, "t1", "evidence", "temp"), { recursive: true });
    // Written after the rest, so the watch named whatever it would of them first.
    await heardWrite(opened, join(crewmates, "t1", "evidence", "temp", "kept.txt"));

    const inTask = [...opened.heard]
      .map((path) => relative(crewmates, path).split(sep))
      .filter((parts) => parts[1] === "temp" || parts[1] === "move");
    expect(inTask).toEqual([]);
    expect(opened.failed).toEqual([]);
  });

  it("names every file of a large kept folder removed at once, itself or by a folder that held it", async () => {
    const crewmates = tasksFolder();
    const packages = join(crewmates, "t1", "evidence", "packages");
    const files: string[] = [];
    for (let pkg = 0; pkg < 30; pkg++) {
      mkdirSync(join(packages, `pkg-${pkg}`, "lib"), { recursive: true });
      for (let file = 0; file < 100; file++) {
        const abs = join(packages, `pkg-${pkg}`, "lib", `module-${file}.js`);
        writeFileSync(abs, "module.exports = {};\n");
        files.push(abs);
      }
    }
    const opened: Opened = { heard: new Set(), lost: 0, failed: [] };
    closing.push(open([{ dir: crewmates, recursive: true, inTasks: true }], opened));
    await heardWrite(opened, join(crewmates, "t1", "evidence", "first.log"));

    rmSync(packages, { recursive: true });
    // A file is named by itself or by a removed folder that held it: the stream follows a folder through what it held.
    const unnamed = () => {
      const named = [...opened.heard].filter(
        (path) => path === packages || path.startsWith(`${packages}${sep}`),
      );
      return files.filter(
        (abs) => !named.some((path) => abs === path || abs.startsWith(`${path}${sep}`)),
      );
    };
    await until(() => opened.lost > 0 || unnamed().length === 0, "every removed file named");
    expect(unnamed()).toEqual([]);
    expect(opened.failed).toEqual([]);
  });
});
