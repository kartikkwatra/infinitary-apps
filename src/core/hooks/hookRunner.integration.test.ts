import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { HookRun } from "@shared/hooks";
import { afterEach, describe, expect, it } from "vitest";
import { belowTaskScore } from "../../../tests/helpers/belowTaskScore";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { configureGitRoute } from "../hostEnv";
import { TASK_OOM_SCORE_ADJ } from "../taskPrograms";
import { afterCall, beforeCall, type CrewHooks } from "./hookStep";

/**
 * docs/hooks.md, "Answers" and "Where it runs": a hook whose program cannot
 * be found or started stops the call before it and fails its result after
 * it, on every system, while any other non-zero exit but 2 lets the call go
 * on. Each hook runs through the real system shell: sh on a Mac or Linux,
 * and on Windows cmd.exe, which answers a missing program with exit 1, the
 * code a hook's own failure gives. The Windows cases run in the Windows
 * check's tests job (.github/workflows/windows.yml).
 */

const windows = process.platform === "win32";
const work = scratchDir("inf-hook-runner-");
const unique = randomUUID().slice(0, 8);

function crew(
  command: string,
  event: HookRun["event"],
  organization: boolean,
  args?: string[],
): CrewHooks {
  const hook: HookRun = {
    id: "hook",
    name: organization ? "Your organization: guard" : "Claude Code user settings: guard",
    ...(organization ? { organization: true as const } : {}),
    event,
    matcher: "Bash",
    timeout: 30,
    parts: [command],
    ...(args ? { args } : {}),
    files: [],
  };
  return {
    runs: () => [hook],
    context: { copies: undefined, owner: "task-1" },
    sessionId: () => "s",
  };
}

const CALL = { command: "npm test" };

const before = (command: string, organization = false, args?: string[]) =>
  beforeCall(crew(command, "PreToolUse", organization, args), "claude", work, "Bash", CALL);

const after = (command: string, organization = false, args?: string[]) =>
  afterCall(crew(command, "PostToolUse", organization, args), "claude", work, "Bash", CALL, {
    stdout: "ok",
  });

/** The answer before and after a call for a hook whose program cannot be found or started. */
async function expectStopped(
  command: string,
  organization: boolean,
  words: string,
  args?: string[],
) {
  const pre = await before(command, organization, args);
  expect(pre.stop).toMatchObject({ answer: "deny" });
  expect(pre.stop?.words).toContain("it could not start");
  expect(pre.stop?.words).toContain(words);
  const post = await after(command, organization, args);
  expect(post.fail?.words).toContain("it could not start");
  expect(post.fail?.words).toContain(words);
}

/** A hook that ran: its exit lets the call go on, and its words reach the crewmate. */
async function expectWent(command: string, words?: string, args?: string[]) {
  const pre = await before(command, false, args);
  expect(pre.stop).toBeUndefined();
  if (words) expect(pre.notes.join("\n")).toContain(words);
  const post = await after(command, false, args);
  expect(post.fail).toBeUndefined();
}

describe.runIf(windows)("a hook on Windows, under cmd.exe", () => {
  const absent = `C:\\Program Files\\Infinitary hook test ${unique}\\command-guard.exe`;
  const warn = join(work, "warn.cmd");
  const deny = join(work, "deny.cmd");
  writeFileSync(warn, "@echo off\r\necho this repository builds with make 1>&2\r\nexit /b 1\r\n");
  writeFileSync(deny, "@echo off\r\necho no bulk deletes 1>&2\r\nexit /b 2\r\n");

  it("stops the call when an organization's program is not installed", async () => {
    await expectStopped(`"${absent}" --check`, true, `${absent} was not found`);
  });

  it("stops the call when a program named by its name is on no search path", async () => {
    const name = `infinitary-missing-guard-${unique}`;
    await expectStopped(`${name} --check`, false, `${name} was not found`);
  });

  it("stops the call when a folder holds no such program", async () => {
    const program = join(work, "missing-guard.exe");
    await expectStopped(`"${program}"`, false, `${program} was not found`);
  });

  it("stops the call when the line's last command names a program not installed", async () => {
    await expectStopped(`echo checking & "${absent}"`, true, `${absent} was not found`);
  });

  it("lets the call go on when a hook's own program exits 1, with its words", async () => {
    await expectWent(`"${warn}"`, "this repository builds with make");
  });

  it("lets the call go on for exit 3 from cmd.exe's own command", async () => {
    await expectWent("exit 3");
  });

  it("lets the call go on when a later command answers, as sh does", async () => {
    await expectWent(`"${absent}" & exit 0`);
  });

  it("runs a program found on the search path", async () => {
    await expectWent("whoami");
  });

  it("still stops the call on exit 2", async () => {
    const pre = await before(`"${deny}"`);
    expect(pre.stop).toMatchObject({ answer: "deny" });
    expect(pre.stop?.words).toContain("no bulk deletes");
  });

  // Every line form below with every kind of search path entry, whether or
  // not the app's own environment turns off Windows' search of the folder a
  // program starts in: the Claude SDK does so in the app, not in this test.
  describe("that names its program with no folder", () => {
    const SEARCH_OFF = "NoDefaultCurrentDirectoryInExePath";
    const inherited = { path: process.env.PATH, off: process.env[SEARCH_OFF] };
    afterEach(() => {
      process.env.PATH = inherited.path;
      if (inherited.off === undefined) delete process.env[SEARCH_OFF];
      else process.env[SEARCH_OFF] = inherited.off;
    });

    const tools = scratchDir("inf-hook-tools-");
    const inBoth = `guard-both-${unique}`;
    const inWork = `guard-work-${unique}`;
    const saying = (words: string) => `@echo off\r\necho ${words} 1>&2\r\nexit /b 1\r\n`;
    mkdirSync(join(work, "bin"));
    for (const folder of [work, join(work, "bin")])
      for (const name of [inBoth, inWork])
        writeFileSync(join(folder, `${name}.cmd`), saying("from the working copy"));
    writeFileSync(join(tools, `${inBoth}.cmd`), saying("from the search path"));

    /** Lines whose program the runner looks up before they run. */
    const lookedUp = (name: string) => [name, `${name}.cmd --check`, `"${name}"`, `(${name})`];
    /** Lines whose program is left to cmd.exe to find. */
    const leftToCmd = (name: string) => [
      `echo checking & ${name}`,
      `echo {} | ${name}`,
      `call ${name}`,
      `cmd /c ${name}`,
      `if 1==1 ${name}`,
      `for %i in (1) do @${name}`,
    ];
    const answer = async (command: string) => {
      const pre = await before(command);
      return { stopped: pre.stop !== undefined, words: pre.stop?.words ?? pre.notes.join("\n") };
    };

    const ENTRIES = ["", ".", "bin", ".\\bin", `${work.slice(0, 2)}bin`];
    it.each(ENTRIES.flatMap((entry) => [undefined, "1"].map((off) => ({ entry, off }))))(
      "runs the search path's program, never the working copy's (entry $entry, search off $off)",
      async ({ entry, off }) => {
        process.env.PATH = [entry, tools, inherited.path].join(delimiter);
        if (off === undefined) delete process.env[SEARCH_OFF];
        else process.env[SEARCH_OFF] = off;

        for (const command of [...lookedUp(inBoth), ...leftToCmd(inBoth)]) {
          const { stopped, words } = await answer(command);
          expect(words, command).toContain("from the search path");
          expect(stopped, command).toBe(false);
        }
        for (const command of lookedUp(inWork)) {
          const { stopped, words } = await answer(command);
          expect(words, command).toMatch(/guard-work-\w+(?:\.cmd)? was not found/);
          expect(stopped, command).toBe(true);
        }
        for (const command of leftToCmd(inWork))
          expect((await answer(command)).words, command).not.toContain("from the working copy");
      },
    );
  });
});

describe.skipIf(windows)("a hook under sh", () => {
  const absent = `/nonexistent-${unique}/command-guard`;
  const unrunnable = join(work, "guard.sh");
  writeFileSync(unrunnable, "#!/bin/sh\nexit 0\n", { mode: 0o600 });

  it("stops the call when an organization's program is not installed", async () => {
    await expectStopped(`${absent} --check`, true, absent);
  });

  it("stops the call when a program named by its name is on no search path", async () => {
    const name = `infinitary-missing-guard-${unique}`;
    await expectStopped(`${name} --check`, false, name);
  });

  it("stops the call when its program cannot be run", async () => {
    await expectStopped(`'${unrunnable}'`, false, unrunnable);
  });

  it("stops the call when the line's last command names a program not installed", async () => {
    await expectStopped(`echo checking; ${absent}`, true, absent);
  });

  it("lets the call go on when a hook exits 1, with its words", async () => {
    await expectWent(
      `cat >/dev/null; echo "this repository builds with make" >&2; exit 1`,
      "this repository builds with make",
    );
  });

  it("lets the call go on for exit 3", async () => {
    await expectWent("exit 3");
  });

  it("lets the call go on when a later command answers", async () => {
    await expectWent(`${absent}; exit 0`);
  });

  // #480: on Linux a hook is a task's program, which the kernel's out-of-memory killer stops before the app.
  it.runIf(process.platform === "linux")(
    "runs the hook at a task program's out-of-memory score",
    async () => {
      belowTaskScore();
      await expectWent(
        `cat >/dev/null; echo "score $(cat /proc/self/oom_score_adj)" >&2; exit 1`,
        `score ${TASK_OOM_SCORE_ADJ}`,
      );
    },
  );

  it("still stops the call on exit 2", async () => {
    const pre = await before(`echo "no bulk deletes" >&2; exit 2`);
    expect(pre.stop).toMatchObject({ answer: "deny" });
    expect(pre.stop?.words).toContain("no bulk deletes");
  });
});

// docs/hooks.md, "A hook with args" (INF-23612): Claude Code's exec form
// starts one program with its arguments as written and no shell, on every
// system, so what cmd.exe or sh would change arrives unchanged.
describe("a hook with args", () => {
  const PRINT = "console.error(JSON.stringify(process.argv.slice(1)));";

  it("hands its program each argument as written, with no shell between", async () => {
    const args = ["a b", '"q"', "it's", "$HOME", "%PATH%", "a^b & echo c > d", "C:\\x\\", "", "é"];
    await expectWent(process.execPath, JSON.stringify(args), [
      "-e",
      `${PRINT} process.exitCode = 1;`,
      ...args,
    ]);
  });

  it("stops the call on exit 2", async () => {
    const script = "console.error('no bulk deletes'); process.exitCode = 2;";
    const pre = await before(process.execPath, false, ["-e", script]);
    expect(pre.stop).toMatchObject({ answer: "deny" });
    expect(pre.stop?.words).toContain("no bulk deletes");
  });

  it("stops the call when its program is not installed", async () => {
    const name = `infinitary-missing-guard-${unique}`;
    await expectStopped(name, false, name, ["--check"]);
  });

  // docs/hooks.md, "Where it runs": the crewmate writes its working copy, where Windows looks first.
  it.runIf(windows)("starts a program named by its name from the search path alone", async () => {
    const name = `args-guard-${unique}`;
    copyFileSync(process.execPath, join(work, `${name}.exe`));
    for (const command of [name, `${name}.exe`])
      await expectStopped(command, false, `${command} was not found`, ["-e", "0"]);
    await expectWent("whoami", undefined, ["/user"]);
  });

  // Windows starts a batch file only through cmd.exe, which would read the arguments its own way.
  it.runIf(windows)("stops the call when its program is a batch file", async () => {
    const batch = join(work, "args-guard.cmd");
    writeFileSync(batch, "@echo off\r\nexit /b 0\r\n");
    await expectStopped(batch, false, "", ["--check"]);
  });
});

// docs/forge.md, "Crew git through the app": a hook runs for its task, so
// its git carries that task's key to the app's git endpoint, as the task's
// shell does, never the key every other child carries.
describe.runIf(!windows)("a hook's git", () => {
  it("carries its task's key for the app's git endpoint", async () => {
    configureGitRoute({
      endpoint: "http://127.0.0.1:9",
      helper: "/helper",
      hosts: () => ["github.com"],
      resetHosts: () => ["github.com"],
      taskKey: (taskId) => `/keys/${taskId}.key`,
      fetchKey: () => "/keys/fetch.key",
      operationKey: () => ({ file: "/keys/operation.key", done: () => {} }),
    });
    try {
      await expectWent('printf "key %s" "$INFINITARY_GIT_KEY" >&2; exit 1', "key /keys/task-1.key");
    } finally {
      configureGitRoute(undefined);
    }
  });
});
