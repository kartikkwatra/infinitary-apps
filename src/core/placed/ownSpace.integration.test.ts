import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { measureOwnSpace, type OwnSpaceFolder, type OwnSpaceMessage } from "./ownSpace";

/**
 * The captain's approved plan for naming the largest open tasks: "count only space no other file
 * shares", since a task folder that listed 52.8 GB held 0.9 GB of its own.
 */

const MIB = 1024 ** 2;

async function measured(folders: OwnSpaceFolder[]) {
  const messages: OwnSpaceMessage[] = [];
  const device = statSync(folders[0]?.path ?? "", { bigint: true }).dev;
  await measureOwnSpace({ devices: [device], folders }, (message) => messages.push(message));
  return messages;
}

async function ownBytes(path: string): Promise<number | undefined> {
  const messages = await measured([{ taskId: "479823ee", root: "temp", path }]);
  return messages.flatMap((each) => ("ownBytes" in each ? [each.ownBytes] : []))[0];
}

it("counts a file once and only when each of its names is inside, for every way to place up to three names", async () => {
  const places = ["top", "nested", "outside"] as const;
  type Place = (typeof places)[number];
  const ways = (count: number): Place[][] =>
    count === 0 ? [[]] : ways(count - 1).flatMap((way) => places.map((place) => [...way, place]));
  let tried = 0;
  for (const way of [1, 2, 3].flatMap(ways)) {
    const base = scratchDir("infinitary-own-space-");
    const at = {
      top: join(base, "task"),
      nested: join(base, "task", "build", "output"),
      outside: join(base, "store"),
    };
    mkdirSync(at.nested, { recursive: true });
    mkdirSync(at.outside);
    const names = way.map((place, index) => join(at[place], `name-${index}`));
    const [first, ...others] = names;
    if (!first) continue;
    writeFileSync(first, Buffer.alloc(MIB, 7));
    for (const name of others) linkSync(first, name);
    const expected = way.includes("outside") ? 0 : MIB;
    expect({ way, bytes: await ownBytes(at.top) }).toEqual({ way, bytes: expected });
    tried++;
  }
  expect(tried).toBe(39);
}, 30_000);

it.runIf(hostPlatform() === "darwin")(
  "counts only the blocks a Mac clone alone holds, and leaves out a folder on another disk",
  async () => {
    const base = scratchDir("infinitary-own-space-");
    const task = join(base, "task");
    mkdirSync(task);
    writeFileSync(join(base, "dependency"), Buffer.alloc(8 * MIB, 7));
    execFileSync("/bin/cp", ["-c", join(base, "dependency"), join(task, "dependency")], {
      env: hostEnv(),
    });
    writeFileSync(join(task, "output"), Buffer.alloc(3 * MIB, 7));
    const [placed, size] = await measured([
      { taskId: "479823ee", root: "working-copy", path: task },
      { taskId: "54246eef", root: "temp", path: "/dev" },
    ]);
    expect(placed).toEqual({
      placed: [{ folder: 0, device: statSync(task, { bigint: true }).dev }],
    });
    expect(size).toEqual({ folder: 0, ownBytes: 3 * MIB, basis: "unshared" });
  },
  30_000,
);

it("follows no link out, and leaves out a folder two tasks work in and one that was never made", async () => {
  const base = scratchDir("infinitary-own-space-");
  const [own, shared, elsewhere] = ["own", "shared", "elsewhere"].map((name) => join(base, name));
  if (!own || !shared || !elsewhere) return;
  for (const folder of [own, shared, elsewhere]) {
    mkdirSync(folder);
    writeFileSync(join(folder, "file"), Buffer.alloc(MIB, 7));
  }
  symlinkSync(elsewhere, join(own, "linked"));
  const messages = await measured([
    { taskId: "479823ee", root: "temp", path: own },
    { taskId: "479823ee", root: "working-copy", path: shared },
    { taskId: "54246eef", root: "working-copy", path: shared },
    { taskId: "54246eef", root: "temp", path: join(base, "never-made") },
  ]);
  expect(messages).toMatchObject([{ placed: [{ folder: 0 }] }, { folder: 0, ownBytes: MIB }]);
}, 30_000);
