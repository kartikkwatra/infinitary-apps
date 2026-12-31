import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor, crewmateHandoverDir } from "../paths";
import { openInMemoryDatabase } from "../storage/db";
import { CLOSED_TASK_FILES_KEPT_MS, ClosedTaskFiles } from "./closedTaskFiles";
import {
  deliverHandoverFile,
  heldFileWords,
  keepHandoverFiles,
  keptHandoverFiles,
  verifyHandoverFiles,
} from "./handoverFiles";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";
import { TaskTempFiles } from "./taskTemp";

/**
 * Files one task hands another (INF-992, direction B: "a second task can
 * hand files to the waiting task"), under the captain's words on it: "make
 * sure file content never gets printed or leaked because it's possible the
 * file can contain secrets". The transfer between two computers is
 * `placedCallbacks.test.ts`'s; this file owns the copies on one computer.
 */

const SECRET = `client_secret=${createHash("sha256").update("INF-992").digest("hex")}`;

function clientFile(): string {
  const file = join(scratchDir("infinitary-handover-source-"), "client secret.json");
  writeFileSync(file, `{"installed":{"${SECRET}"}}\n`);
  return file;
}

describe("files one task hands another", () => {
  it("keeps a verified private copy of a reported file and delivers it into a hand-over folder", async () => {
    const source = clientFile();
    const out = join(scratchDir("infinitary-handover-out-"), "handover-out");
    const [kept] = await keepHandoverFiles([source], out);
    const sha256 = createHash("sha256").update(readFileSync(source)).digest("hex");
    expect(kept).toEqual({
      file: `${sha256.slice(0, 16)}-client_secret.json`,
      size: statSync(source).size,
      sha256,
    });
    const copy = join(out, kept?.file ?? "");
    expect(readFileSync(copy)).toEqual(readFileSync(source));
    expect(statSync(copy).mode & 0o777).toBe(0o600);
    expect(statSync(out).mode & 0o777).toBe(0o700);
    await expect(verifyHandoverFiles(out, kept ? [kept] : [])).resolves.toBeUndefined();

    const [listed] = await keptHandoverFiles(out);
    const into = join(scratchDir("infinitary-handover-in-"), "temp", "handover");
    const delivered = await deliverHandoverFile(listed?.path ?? "", into, listed?.file ?? "");
    expect(delivered).toBe(join(into, kept?.file ?? ""));
    expect(readFileSync(delivered)).toEqual(readFileSync(source));
    expect(statSync(delivered).mode & 0o777).toBe(0o600);
  });

  // INF-8051's review: a picture is named by the digest its message recorded, so its copy
  // must hold those bytes, not whatever the kept file holds when it is copied.
  it("delivers a copy only when it holds the bytes of the digest it is named by", async () => {
    const source = clientFile();
    const recorded = createHash("sha256").update(readFileSync(source)).digest("hex");
    writeFileSync(source, "changed after the message kept it\n");
    const into = join(scratchDir("infinitary-handover-in-"), "temp", "handover");
    const file = `${recorded.slice(0, 16)}-client_secret.json`;
    await expect(deliverHandoverFile(source, into, file, recorded)).rejects.toThrow(
      "A handed file changed while it was copied; report it again.",
    );
    expect(existsSync(join(into, file))).toBe(false);
  });

  it("refuses what is not one whole file, naming the path and never the content", async () => {
    const source = clientFile();
    const out = join(scratchDir("infinitary-handover-out-"), "handover-out");
    const empty = join(scratchDir("infinitary-handover-empty-"), "empty.txt");
    writeFileSync(empty, "");
    const refusals = await Promise.all(
      [["client secret.json"], [join(source, "..")], [`${source}.gone`], [empty]].map((paths) =>
        keepHandoverFiles(paths, out).then(
          () => "kept",
          (error: Error) => error.message,
        ),
      ),
    );
    expect(refusals).toEqual([
      "Hand on files by absolute path: client secret.json is not one.",
      `${join(source, "..")} is not a file; hand on files, never a folder.`,
      `There is no file at ${source}.gone to hand on.`,
      `${empty} is empty, so there is nothing to hand on.`,
    ]);
    // A copy that does not match what the report declared is refused, by name alone.
    const [kept] = await keepHandoverFiles([source], out);
    if (!kept) throw new Error("The file was not kept.");
    writeFileSync(join(out, kept.file), "changed");
    const refused = await verifyHandoverFiles(out, [kept]).catch((error: Error) => error.message);
    expect(refused).toBe(`${kept.file} did not arrive whole; report it again.`);
    expect(JSON.stringify(refusals) + refused).not.toContain(SECRET);
  });

  // INF-19405's lab: four held files at once kept every thread of Node's shared file pool,
  // and an unrelated file read in the app waited 1.4 seconds behind them.
  describe("a file the system holds", () => {
    const heldFs = resolve(__dirname, "../../../tests/helpers/heldFileSystem.cjs");

    it("gives up when nothing moves for the limit, naming the held path, and holds up no other read", async () => {
      const source = clientFile();
      const outs = [0, 1, 2, 3, 4].map((n) =>
        join(scratchDir("infinitary-handover-out-"), `o${n}`),
      );
      const held = [0, 1, 2, 3, 4].map((n) => {
        const file = join(scratchDir("infinitary-handover-held-"), `held-${n}.log`);
        writeFileSync(file, `log ${n}\n`);
        return file;
      });
      const started = performance.now();
      const keeps = held.map((file, n) =>
        keepHandoverFiles([source, file], outs[n] ?? "", { stallMs: 300, fs: heldFs }).then(
          () => "kept",
          (error: Error) => error.message,
        ),
      );
      // Five keeps are held at once, more than Node's pool has threads, and a pool read still answers.
      const unrelated = performance.now();
      await expect(readFile(source, "utf8")).resolves.toContain(SECRET);
      expect(performance.now() - unrelated).toBeLessThan(250);
      const refusals = await Promise.all(keeps);
      expect(refusals).toEqual(held.map((file) => heldFileWords(file, 300)));
      expect(performance.now() - started).toBeLessThan(2_000);
      // The file kept before the held one is not left behind as a copy no report names.
      for (const out of outs) expect(readdirSync(out)).toEqual([]);
      expect(JSON.stringify(refusals)).not.toContain(SECRET);
      // A held thread is never handed the next keep.
      const [kept] = await keepHandoverFiles([source], outs[0] ?? "", { stallMs: 300, fs: heldFs });
      expect(readFileSync(join(outs[0] ?? "", kept?.file ?? ""))).toEqual(readFileSync(source));
    });

    it("keeps a slow file that keeps moving, however long past the limit it takes", async () => {
      const source = join(scratchDir("infinitary-handover-slow-"), "slow-trace.bin");
      writeFileSync(source, "a slow disk answers every read, late\n");
      const out = join(scratchDir("infinitary-handover-out-"), "handover-out");
      const started = performance.now();
      const [kept] = await keepHandoverFiles([source], out, {
        stallMs: 300,
        fs: heldFs,
        chunkBytes: 4,
      });
      // The source is read twice, ten reads each at 40 ms, so the keep runs well past the
      // 300 ms limit; the copy's own read-back is not slow.
      expect(performance.now() - started).toBeGreaterThan(750);
      expect(readFileSync(join(out, kept?.file ?? ""))).toEqual(readFileSync(source));
      expect(readdirSync(out)).toEqual([kept?.file]);
    });

    it("tells the crewmate what holds the file and what to do", () => {
      expect(heldFileWords("/Volumes/Share/a.log", 4_000, "darwin")).toBe(
        "Reading /Volumes/Share/a.log stopped for 4 seconds, so no file was handed on: the system is holding it. macOS may be asking on this Mac's own screen whether Infinitary may open it, and the read waits until someone answers there. Report it again once it is answered, or report without it.",
      );
      expect(heldFileWords("/mnt/share/a.log", 4_000, "linux")).toBe(
        "Reading /mnt/share/a.log stopped for 4 seconds, so no file was handed on: the system is holding it. Report it again once the disk answers, or report without it.",
      );
    });
  });

  it("outlives its task's close, so a later steer still delivers it, and goes with the week-old leftovers", async () => {
    // The session audit's finding: 3 of 10 hand-overs in a day were lost,
    // because the source task closed before the first mate's steer handed
    // its files on. A hand-over after the close must still arrive.
    const paths = appPathsFor(scratchDir("infinitary-handover-close-"));
    let now = 1;
    const tasks = new TaskService({ db: openInMemoryDatabase(), now: () => now, strict: true });
    seedTask(tasks, { id: "t-here", title: "Find the W-9", status: "cancelled" });
    seedTask(tasks, { id: "t-there", title: "Find the client file", status: "cancelled" });
    tasks.placement.setDevice("t-there", "mac-mini");
    seedTask(tasks, { id: "t-held", title: "Find the log", status: "cancelled" });
    seedTask(tasks, {
      id: "t-waiting",
      title: "Read the log",
      status: "running",
      shape: { kind: "implement", basis: "t-held" },
    });
    const source = clientFile();
    for (const id of ["t-here", "t-there", "t-held"])
      await keepHandoverFiles([source], crewmateHandoverDir(paths, id));
    const temp = new TaskTempFiles({
      paths,
      tasks,
      deleteInBackground: () => {},
      now: () => now,
      removePlaced: async () => ({ status: "absent", bytes: 0 }),
    });
    now = 2;
    await temp.sweep();
    for (const id of ["t-here", "t-there", "t-held"])
      expect(await keptHandoverFiles(crewmateHandoverDir(paths, id))).toHaveLength(1);

    const [listed] = await keptHandoverFiles(crewmateHandoverDir(paths, "t-here"));
    const into = join(scratchDir("infinitary-handover-in-"), "temp", "handover");
    const delivered = await deliverHandoverFile(listed?.path ?? "", into, listed?.file ?? "");
    expect(readFileSync(delivered)).toEqual(readFileSync(source));

    // A week on, the kept files go with the task's other leftovers, wherever it
    // ran, and stay while live work still builds on the task.
    const leftovers = new ClosedTaskFiles({
      paths,
      tasks,
      deleteInBackground: () => {},
      now: () => now,
      placed: { inReach: () => true, remove: async () => ({ removedFiles: [], bytes: 0 }) },
    });
    now = 2 + CLOSED_TASK_FILES_KEPT_MS;
    await leftovers.sweep();
    expect(existsSync(crewmateHandoverDir(paths, "t-here"))).toBe(false);
    expect(existsSync(crewmateHandoverDir(paths, "t-there"))).toBe(false);
    expect(await keptHandoverFiles(crewmateHandoverDir(paths, "t-held"))).toHaveLength(1);
  });
});
