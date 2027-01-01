import { basename, dirname, join } from "node:path";
import type * as PlainFs from "../../src/core/plainFs";
import type * as Platform from "../../src/core/platform";

/**
 * What a computer says of the disks and folders mounted on it, as
 * `src/core/folderMounts.ts` reads it, for a test with something mounted in
 * a task's folder: a real mount takes an administrator on Linux and Windows.
 * The folder a test names in `mounts.at` keeps its own files, which stand
 * for the mounted disk's.
 *
 * Every line and number was read on a real computer with such a mount:
 * Ubuntu 24.04, macOS 27 and Windows Server 2025. Only the place something
 * is mounted on, and on the Mac the person's name, are a test's own. A test
 * mocks the platform and the file system through this file:
 *
 * ```ts
 * vi.mock("./platform", async (load) =>
 *   (await import("../../tests/helpers/mounts")).platformWithMounts(load),
 * );
 * vi.mock("./plainFs", async (load) =>
 *   (await import("../../tests/helpers/mounts")).plainFsWithMounts(load),
 * );
 * ```
 */
export const mounts = {
  platform: "linux" as "linux" | "darwin" | "win32",
  /** The full paths something is mounted on. */
  at: [] as string[],
  /** In place of what the computer answers: other text, or the read's own failure. */
  answer: undefined as string | Error | undefined,
  /** The disk numbers folders and files apart, as a sandboxed Linux's does (issue #1728). */
  numbersApart: false,
};

export function nothingMounted(platform: typeof mounts.platform = "linux"): void {
  Object.assign(mounts, { platform, at: [], answer: undefined, numbersApart: false });
}

const LINUX = [
  "29 34 0:26 / /proc rw,nosuid,nodev,noexec,relatime shared:13 - proc proc rw",
  "34 2 252:0 / / rw,relatime shared:1 - ext4 /dev/mapper/cow-root rw,discard,journal_async_commit,nobarrier,errors=remount-ro,commit=30,data=writeback",
  "36 30 0:30 / /dev/shm rw,nosuid,nodev shared:4 - tmpfs tmpfs rw,inode64",
  "41 29 0:35 / /proc/sys/fs/binfmt_misc rw,relatime shared:14 - autofs systemd-1 rw,fd=32,pgrp=1,timeout=0,minproto=5,maxproto=5,direct,pipe_ino=2389",
  "50 34 7:1 / /snap/snapd/28332 ro,nodev,relatime shared:30 - squashfs /dev/loop1 ro,errors=continue,threads=single",
  // A container's network, whose fourth field is no path.
  "531 520 0:5 net:[4026532752] /run/netns/probe rw shared:469 - nsfs nsfs rw",
  // From inside a container, where the optional field before the dash is missing.
  "615 611 0:60 / /dev/mqueue rw,nosuid,nodev,noexec,relatime - mqueue mqueue rw",
];

/** A folder of the same disk: `mount --bind`, whose device number is the disk's own. */
const linuxLine = (place: string) =>
  `99 34 252:0 /tmp/tmp.V3UFOJPyyR/outside ${place.replace(
    /[ \t\n\\]/g,
    (char) => `\\${char.charCodeAt(0).toString(8).padStart(3, "0")}`,
  )} rw,relatime shared:1 - ext4 /dev/mapper/cow-root rw,discard,journal_async_commit,nobarrier,errors=remount-ro,commit=30,data=writeback`;

const MAC = [
  "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
  "devfs on /dev (devfs, local, nobrowse)",
  "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)",
  "map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)",
];
const macLine = (place: string) =>
  `/dev/disk13s1 on ${place} (apfs, local, nodev, nosuid, journaled, noowners, nobrowse, mounted by sam)`;

/** What `/proc/self/mountinfo` or `/sbin/mount` says there, before any `answer`. */
export function mountList(): string {
  const lines =
    mounts.platform === "darwin"
      ? [...MAC, ...mounts.at.map(macLine)]
      : [...LINUX, ...mounts.at.map(linuxLine)];
  return `${lines.join("\n")}\n`;
}

export async function answeredMounts(): Promise<string> {
  if (mounts.answer instanceof Error) throw mounts.answer;
  return mounts.answer ?? mountList();
}

export async function platformWithMounts(load: <T>() => Promise<T>): Promise<typeof Platform> {
  return { ...(await load<typeof Platform>()), hostPlatform: () => mounts.platform };
}

const WINDOWS_DISK = 4174668494;
const WINDOWS_MOUNTED = 705582175;

export async function plainFsWithMounts(load: <T>() => Promise<T>): Promise<typeof PlainFs> {
  const real = await load<typeof PlainFs>();
  const under = (path: string) =>
    mounts.at.some((place) => path === place || path.startsWith(join(place, "/")));
  const numbered = (stat: Awaited<ReturnType<typeof real.lstat>>, path: string) => {
    if (mounts.numbersApart) return Object.assign(stat, { dev: stat.isDirectory() ? 20 : 18 });
    if (mounts.platform !== "win32") return stat;
    if (mounts.answer instanceof Error && under(path)) throw mounts.answer;
    return Object.assign(stat, { dev: under(path) ? WINDOWS_MOUNTED : WINDOWS_DISK });
  };
  // A link above the asked path is followed, as the computer's own reading does.
  const placed = async (path: string) => join(await real.realpath(dirname(path)), basename(path));
  const lstat = async (path: string) => numbered(await real.lstat(path), await placed(path));
  const stat = async (path: string) => numbered(await real.stat(path), await real.realpath(path));
  // Windows lists a mounted volume as a link, while its own reading is a folder's.
  const readdir = async (path: string, options?: { withFileTypes?: boolean }) => {
    if (mounts.platform !== "win32" || !options?.withFileTypes)
      return real.readdir(path, options as { withFileTypes: true });
    const folder = await real.realpath(path);
    return (await real.readdir(path, { withFileTypes: true })).map((entry) =>
      mounts.at.includes(join(folder, entry.name))
        ? Object.assign(Object.create(entry), {
            isDirectory: () => false,
            isSymbolicLink: () => true,
          })
        : entry,
    );
  };
  const readFile = (...args: Parameters<typeof real.readFile>) =>
    args[0] === "/proc/self/mountinfo" ? answeredMounts() : real.readFile(...args);
  return { ...real, lstat, stat, readdir, readFile } as typeof PlainFs;
}
