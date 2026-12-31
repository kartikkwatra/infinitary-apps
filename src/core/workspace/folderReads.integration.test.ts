import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { builtToRunAlone } from "../../../tests/helpers/runAlone";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

// A folder read macOS holds behind its privacy question keeps a pool thread
// in the kernel, and a Node process ends only once its pool's threads have:
// in a throwaway virtual Mac the app had not quit 20 seconds after it was
// asked to. The reads now run in a process the app kills as it exits. A named
// pipe with no writer stands in for macOS: opening it to read holds open()
// in the kernel the same way, until a writer comes.

const runAlone = await builtToRunAlone(
  "tests/fixtures/folderReadsAlone.ts",
  "src/core/workspace/folderReadProcess.ts",
);

const FIXTURE = "tests/fixtures/folderReadsAlone.ts";

/** A spawner over the built read process that prints each process it starts. */
const APART = `const fork = thread.forkChildProcess(thread.readProcessEntry);
const started = [];
const spawner = { spawn: () => { const child = fork.spawn(); started.push(child.pid); return child; } };`;

function heldPipe(): string {
  const pipe = join(scratchDir("infinitary-held-read-"), "held");
  execFileSync("mkfifo", [pipe]);
  return pipe;
}

function gone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

// Windows has no named pipe at a file path whose open waits for a writer.
describe.skipIf(process.platform === "win32")("a process whose folder read is held", () => {
  it("exits at once with its own code, and its read process ends with it", async () => {
    const pipe = heldPipe();
    const ran = runAlone(
      FIXTURE,
      `${APART}
thread.readFoldersApart(spawner);
await thread.pathKind(${JSON.stringify(pipe)});
const answered = await Promise.race([
  thread.textAt(${JSON.stringify(pipe)}).then(() => "answered"),
  new Promise((settle) => setTimeout(() => settle("held"), 300)),
]);
console.log(JSON.stringify({ answered, started }));
process.exit(7);`,
    );
    await vi.waitFor(() => expect(ran.ended, "the process never exited").toBeDefined());
    expect({ ended: ran.ended, errors: ran.errors }).toEqual({
      ended: { code: 7, signal: null },
      errors: "",
    });
    const { answered, started } = JSON.parse(ran.output) as {
      answered: string;
      started: number[];
    };
    expect(answered).toBe("held");
    expect(started).toHaveLength(1);
    await vi.waitFor(() => expect(gone(started[0] as number)).toBe(true));
  });

  it("does not exit while the read is held in its own thread pool", async () => {
    const pipe = heldPipe();
    const ran = runAlone(
      FIXTURE,
      `thread.textAt(${JSON.stringify(pipe)});
await new Promise((settle) => setTimeout(settle, 300));
console.log("exiting");
process.exit(7);`,
    );
    await vi.waitFor(() => expect(ran.output).toBe("exiting\n"));
    await new Promise((settle) => setTimeout(settle, 1_500));
    expect(ran.ended, "the stand-in no longer holds an exit").toBeUndefined();
  });

  it("answers a held read as unread once its read process ends, and reads again in a new one", async () => {
    const pipe = heldPipe();
    const dir = scratchDir("infinitary-read-again-");
    const ran = runAlone(
      FIXTURE,
      `${APART}
const stop = thread.readFoldersApart(spawner);
await thread.pathKind(${JSON.stringify(dir)});
const held = thread.textAt(${JSON.stringify(pipe)});
setTimeout(() => process.kill(started[0], "SIGKILL"), 200);
const text = await held;
const kind = await thread.pathKind(${JSON.stringify(dir)});
stop();
console.log(JSON.stringify({ text: text ?? null, kind, processes: started.length }));`,
    );
    await vi.waitFor(() => expect(ran.ended, "the process never ended on its own").toBeDefined());
    expect({ ended: ran.ended, errors: ran.errors }).toEqual({
      ended: { code: 0, signal: null },
      errors: "",
    });
    expect(JSON.parse(ran.output)).toEqual({ text: null, kind: "folder", processes: 2 });
  });
});

describe("folder reads in the read process", () => {
  it("answer as the same reads in the app's own process, and the read process ends when idle", async () => {
    const root = scratchDir("infinitary-read-apart-");
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, ".hidden"));
    writeFileSync(join(root, "AGENTS.md"), "\uFEFFRead me first.\n");
    const outside = join(scratchDir("infinitary-read-outside-"), "notes.md");
    writeFileSync(outside, "Not this project's.\n");
    symlinkSync(outside, join(root, "notes.md"));
    const reads = `const at = ${JSON.stringify(root)};
const answers = {
  folders: await thread.childFolders(at),
  kinds: [await thread.pathKind(at), await thread.pathKind(at + "/AGENTS.md"), await thread.pathKind(at + "/none")],
  text: await thread.textAt(at + "/AGENTS.md"),
  missing: (await thread.textAt(at + "/none")) ?? null,
  inside: await thread.insideFile(at, "AGENTS.md"),
  outside: await thread.insideFile(at, "notes.md"),
  folder: await thread.insideFolder(at, "."),
};
console.log(JSON.stringify(answers));`;
    const here = runAlone(FIXTURE, reads);
    const apart = runAlone(FIXTURE, `${APART}\nthread.readFoldersApart(spawner, 200);\n${reads}`);
    for (const ran of [here, apart]) {
      await vi.waitFor(() => expect(ran.ended, "the process never ended on its own").toBeDefined());
      expect({ ended: ran.ended, errors: ran.errors }).toEqual({
        ended: { code: 0, signal: null },
        errors: "",
      });
    }
    expect(apart.output).toBe(here.output);
    expect(JSON.parse(apart.output)).toMatchObject({
      folders: ["src"],
      kinds: ["folder", "other", "none"],
      text: "\uFEFFRead me first.\n",
      missing: null,
      inside: { text: "Read me first.\n" },
      outside: "outside",
    });
  });
});
