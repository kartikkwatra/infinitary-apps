import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import koffi from "koffi";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { unsharedBytes } from "./macFiles";
import { cleanFiles, shareFiles } from "./sharedFiles";

const NAME = "file.bin";
const BYTES = Buffer.alloc(32 * 1024, 1);

// With a Mac's own disk and its own list of open files; every order of a
// program's steps and the pass's is in sharedFiles.bounded.test.ts.
describe.runIf(process.platform === "darwin")("a file a program has open as it is shared", () => {
  /**
   * Shares a copy whose folders `one` and `two` each hold a file with a clean
   * twin. `before` runs just before the first of them is compared and `after`
   * once it was shared, each with that file.
   */
  async function shareWhile(before: (file: string) => void, after: (file: string) => void) {
    const root = realpathSync(scratchDir("infinitary-sharing-"));
    const [clean, copy, scratch] = ["clean", "copy", "scratch"].map((name) => join(root, name)) as [
      string,
      string,
      string,
    ];
    for (const dir of [clean, copy])
      for (const name of ["one", "two"]) {
        mkdirSync(join(dir, name), { recursive: true });
        writeFileSync(join(dir, name, NAME), BYTES);
      }
    // In the order the pass meets them.
    const [first = "", second = ""] = readdirSync(copy).map((name) => join(copy, name, NAME));
    let asked = 0;
    await shareFiles(copy, await cleanFiles(clean), {
      scratch,
      goOn: () => {
        asked++;
        if (asked === 1) before(first);
        if (asked === 2) after(first);
        return true;
      },
    });
    const inClean = readdirSync(clean).map((name) => readFileSync(join(clean, name, NAME)));
    expect(inClean.every((bytes) => bytes.equals(BYTES))).toBe(true);
    return { first, second, scratch };
  }

  const starts = (file: string) => readFileSync(file, "latin1").slice(0, "written late".length);

  it("puts it back, so a write long after is at its path", async () => {
    let open = -1;
    const { first, second, scratch } = await shareWhile(
      (file) => {
        open = openSync(file, "r+");
      },
      () => undefined,
    );
    writeSync(open, "written late", 0);
    closeSync(open);
    expect(starts(first)).toBe("written late");
    expect(readdirSync(dirname(first))).toEqual([NAME]);
    expect([unsharedBytes(second), existsSync(scratch)]).toEqual([0, false]);
  });

  it("puts it back when the program has it mapped and closed", async () => {
    const system = koffi.load("/usr/lib/libSystem.B.dylib");
    const mmap = system.func("void *mmap(void *, size_t, int, int, int, int64_t)");
    const munmap = system.func("int munmap(void *, size_t)");
    let mapped: unknown;
    const { first } = await shareWhile(
      (file) => {
        const open = openSync(file, "r+");
        // PROT_READ | PROT_WRITE, MAP_SHARED
        mapped = mmap(null, BYTES.length, 0x1 | 0x2, 0x1, open, 0);
        closeSync(open);
      },
      () => undefined,
    );
    koffi.encode(mapped, koffi.array("uint8", 12), Buffer.from("written late"));
    munmap(mapped, BYTES.length);
    expect(starts(first)).toBe("written late");
  });

  it("puts back what a program wrote before it closed the file", async () => {
    let open = -1;
    const { first } = await shareWhile(
      (file) => {
        open = openSync(file, "r+");
      },
      () => {
        writeSync(open, "written late", 0);
        closeSync(open);
      },
    );
    expect(starts(first)).toBe("written late");
  });

  it("keeps both versions when the file at the path was written too", async () => {
    let open = -1;
    const { first } = await shareWhile(
      (file) => {
        open = openSync(file, "r+");
      },
      (file) => {
        writeSync(open, "written late", 0);
        writeFileSync(file, "saved at the path");
      },
    );
    closeSync(open);
    expect(readFileSync(first, "utf8")).toBe("saved at the path");
    const other = readdirSync(dirname(first)).filter((name) => name !== NAME);
    expect(other).toHaveLength(1);
    expect(starts(join(dirname(first), other[0] ?? ""))).toBe("written late");
  });

  it("shares the others when one file's folder is gone, and keeps what was written to it", async () => {
    let open = -1;
    const { second, scratch } = await shareWhile(
      (file) => {
        open = openSync(file, "r+");
      },
      (file) => {
        writeSync(open, "written late", 0);
        rmSync(dirname(file), { recursive: true });
      },
    );
    closeSync(open);
    expect(unsharedBytes(second)).toBe(0);
    const aside = readdirSync(scratch).filter((name) => !name.endsWith(".json"));
    expect(aside.map((name) => starts(join(scratch, name)))).toEqual(["written late"]);
  });
});
