import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { answeredMounts, mountList, mounts, nothingMounted } from "../../tests/helpers/mounts";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { folderMounts } from "./folderMounts";

// The test setup loads some of these modules before the mocks below.
vi.hoisted(() => vi.resetModules());
vi.mock("./platform", async (load) =>
  (await import("../../tests/helpers/mounts")).platformWithMounts(load),
);
vi.mock("./plainFs", async (load) =>
  (await import("../../tests/helpers/mounts")).plainFsWithMounts(load),
);
/** Answers `/sbin/mount`, the one program the check starts. */
vi.mock("node:child_process", async (load) => ({
  ...(await load<typeof import("node:child_process")>()),
  execFile: (
    file: string,
    _args: readonly string[],
    _options: object,
    done: (error: Error | null, output?: { stdout: string; stderr: string }) => void,
  ) => {
    if (file !== "/sbin/mount") throw new Error(`${file} is no part of this check`);
    answeredMounts().then(
      (stdout) => done(null, { stdout, stderr: "" }),
      (error: Error) => done(error),
    );
  },
}));

/**
 * Formal verification (bounded check), from INF-21923's goal and issue
 * #1728: a folder may go only when nothing is mounted on it, inside it, or
 * between it and the task's own folder; mounts that cannot be read count as
 * a reason to stay; and a folder that is only unreadable is no mount.
 *
 * The check runs on every place below, for a task's whole folder, a folder
 * in it and a file in it, asked by its own path and through a link, on each
 * of the three systems.
 */

const PLATFORMS = ["linux", "darwin", "win32"] as const;

/** What is asked about, in a task's folder at `task`. */
const ASKED = ["task", "task/work/lab", "task/note.txt"] as const;

/** Each place something is mounted on, with which of `ASKED` it holds there. */
const PLACES: Record<
  string,
  { holds: [task: boolean, lab: boolean, note: boolean]; not?: "win32" }
> = {
  // The folder over the task's: everything of the task is on one disk.
  "": { holds: [false, false, false] },
  task: { holds: [true, true, true] },
  "task/work": { holds: [true, true, false] },
  "task/work/lab": { holds: [true, true, false] },
  "task/work/lab/deep/volume": { holds: [true, true, false] },
  "task/work/lab/my volume (1) on x": { holds: [true, true, false] },
  // Windows takes neither a backslash nor a line break in a name.
  "task/work/lab/back\\slash\nline": { holds: [true, true, false], not: "win32" },
  "task/work/other": { holds: [true, false, false] },
  // Names that begin as the asked one does.
  "task/work/lab-2": { holds: [true, false, false] },
  "task-2/volume": { holds: [false, false, false] },
  // One file: Windows mounts only whole volumes.
  "task/note.txt": { holds: [true, false, true], not: "win32" },
};

function laidOut() {
  const root = realpathSync(scratchDir("infinitary-mounts-"));
  // Linux writes a space in a mount's place as octal, so the task's own path holds one.
  const home = join(root, "my home");
  for (const place of Object.keys(PLACES)) {
    if (!place.endsWith(".txt")) mkdirSync(join(home, place), { recursive: true });
  }
  writeFileSync(join(home, "task", "note.txt"), "note");
  symlinkSync(home, join(root, "linked"));
  return { home, linked: join(root, "linked") };
}

beforeEach(() => nothingMounted());

describe("whether something is mounted in a task's folder", () => {
  it("is answered right for every place, asked folder, path and system", async () => {
    const { home, linked } = laidOut();
    let cases = 0;
    const wrong: unknown[] = [];
    for (const platform of PLATFORMS) {
      for (const place of [null, ...Object.keys(PLACES)]) {
        const expected = place === null ? null : PLACES[place];
        if (expected?.not === platform) continue;
        nothingMounted(platform);
        if (place !== null) mounts.at = [join(home, place)];
        for (const [index, asked] of ASKED.entries()) {
          for (const through of [home, linked]) {
            const answer = await folderMounts(join(through, asked), join(through, "task"));
            if (answer !== (expected?.holds[index] ? "mounted" : "none"))
              wrong.push({ platform, place, asked, linked: through === linked, answer });
            cases++;
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    // Three systems by 12 places, less two Windows cannot have, by 3 by 2.
    expect(cases).toBe(204);
  });

  // INF-21985 ran the Mac's own check of main on such a folder: it read as a mount.
  it.each(PLATFORMS)("takes no unreadable folder for a mount on %s", async (platform) => {
    const { home } = laidOut();
    const closed = join(home, "task", "work", "lab", "deep");
    chmodSync(closed, 0o000);
    onTestFinished(() => chmodSync(closed, 0o755));
    nothingMounted(platform);
    expect(await folderMounts(join(home, "task"))).toBe("none");
  });

  // Issue #1728: a sandboxed Linux disk numbers folders and files apart with nothing mounted.
  it("goes by Linux's own list, whatever the device numbers say", async () => {
    const { home } = laidOut();
    mounts.numbersApart = true;
    expect(await folderMounts(join(home, "task"))).toBe("none");
  });

  it.each<[system: (typeof PLATFORMS)[number], answers: string, answer: () => string | Error]>([
    ["linux", "an error", () => Object.assign(new Error("permission denied"), { code: "EACCES" })],
    ["linux", "no such list", () => Object.assign(new Error("no /proc"), { code: "ENOENT" })],
    ["linux", "nothing", () => ""],
    ["linux", "a list cut inside its last line", () => mountList().slice(0, -140)],
    ["linux", "a line of another shape", () => `${mountList()}/dev/sda1 /mnt ext4 rw 0 0\n`],
    ["darwin", "an error", () => new Error("Command failed: /sbin/mount")],
    ["darwin", "nothing", () => ""],
    ["win32", "an error", () => Object.assign(new Error("i/o error"), { code: "EIO" })],
  ])("lets nothing go when %s answers %s", async (platform, _answers, answer) => {
    const { home } = laidOut();
    const task = join(home, "task");
    nothingMounted(platform);
    mounts.at = [join(task, "work", "lab")];
    mounts.answer = answer();
    expect(await folderMounts(task)).toBe("unknown");
  });

  it.each(PLATFORMS)("holds back neither a missing folder nor a link on %s", async (platform) => {
    const { home, linked } = laidOut();
    nothingMounted(platform);
    mounts.at = [home];
    mounts.answer = new Error("unread");
    expect(await folderMounts(join(home, "gone"))).toBe("none");
    expect(await folderMounts(join(home, "task", "note.txt", "under a file"))).toBe("none");
    expect(await folderMounts(linked, dirname(linked))).toBe("none");
  });
});
