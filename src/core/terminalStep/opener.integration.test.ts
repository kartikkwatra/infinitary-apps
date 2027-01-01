import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { POWERSHELL_7_MODULE_PATH } from "../../../tests/fixtures/powershell7ModulePath";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { Systemctl } from "../helper/serviceLifecycle";
import { setWorkDisplay } from "../helper/workDisplay";
import { hostEnv } from "../hostEnv";
import { onPath, runInTerminal } from "./opener";

// The #399 plan's opener (docs/required-actions.md, "Opening it"): the
// wrapper goes into a fresh private folder, the system's opener gets its
// path, the result comes back from the folder, and the folder is removed
// once the result is read. A stand-in opener plays the person's terminal: it
// runs the wrapper under /bin/sh with what the person typed.

function opener(answer: string | undefined): { program: string; record: string } {
  const root = scratchDir("infinitary-terminal-opener-");
  const record = join(root, "opened");
  const program = join(root, "open");
  const typed = answer === undefined ? "/dev/null" : join(root, "typed");
  if (answer !== undefined) writeFileSync(typed, answer);
  writeFileSync(
    program,
    `#!/bin/sh\nprintf '%s' "$1" > '${record}'\n( SHELL=/bin/sh /bin/sh "$1" < '${typed}' > /dev/null 2>&1 & )\n`,
    { mode: 0o700 },
  );
  return { program, record };
}

/**
 * A stand-in terminal whose input stays open after `typed`, so the wrapper
 * waits as it would in a window, until the test ends its process.
 */
function heldOpener(typed: string): { program: string; record: string } {
  const root = scratchDir("infinitary-terminal-opener-");
  const record = join(root, "opened");
  const program = join(root, "open");
  writeFileSync(
    program,
    `#!/bin/sh\nprintf '%s' "$1" > '${record}'\n( { printf '${typed}'; sleep 5; } | SHELL=/bin/sh /bin/sh "$1" > /dev/null 2>&1 & )\n`,
    { mode: 0o700 },
  );
  return { program, record };
}

/**
 * Ends the wrapper's process with no word of its own, once `mark` is in its
 * folder, and gives back the process group the opener started it in.
 */
async function killWrapper(record: string, mark: "pid" | "running"): Promise<number> {
  for (;;) {
    const wrapper = existsSync(record) ? readFileSync(record, "utf8") : undefined;
    if (wrapper && existsSync(join(dirname(wrapper), mark))) {
      const pid = Number(readFileSync(join(dirname(wrapper), "pid"), "utf8"));
      const group = Number(
        execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }),
      );
      process.kill(pid, "SIGKILL");
      return group;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Ends what the killed wrapper left running - the command and the `tee`
 * holding its output file - and waits until none is left. The opener starts
 * the terminal detached, so this group is never the test runner's own.
 */
async function endGroup(group: number): Promise<void> {
  const own = Number(
    execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }),
  );
  expect(group).not.toBe(own);
  try {
    process.kill(-group, "SIGKILL");
  } catch {
    return;
  }
  for (;;) {
    try {
      process.kill(-group, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const RUN = {
  runId: "run-1",
  task: "task-1",
  generation: 2,
  title: "Rebuild this Mac's system",
  command: "printf 'switched\\n'; exit 3",
};

// cmd.exe answers 0 once `start` has launched PowerShell, which can exit before the wrapper
// writes its pid (a stricter execution policy, say). Wait a bounded time for the wrapper's
// pid or status, then say no terminal opened so the card comes back.
describe("a Windows terminal that never opens", () => {
  it("says no terminal opened when the opener exits 0 and writes nothing", async () => {
    const root = scratchDir("infinitary-terminal-opener-");
    let program: string;
    if (process.platform === "win32") {
      // sort.exe exits 0 after reading the argument file and writes nothing into its folder.
      program = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "sort.exe");
    } else {
      program = join(root, "open");
      writeFileSync(program, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    }
    expect(
      await runInTerminal(RUN, {
        platform: "win32",
        standIn: program,
        pollMs: 50,
        openWaitMs: 200,
      }),
    ).toEqual({ status: "no-terminal" });
  });
});

describe.skipIf(process.platform === "win32")("opening a step in a terminal", () => {
  it("hears the exit status and output, then removes the private folder", async () => {
    const { program, record } = opener("\n");
    const result = await runInTerminal(RUN, {
      platform: process.platform,
      standIn: program,
      pollMs: 50,
    });
    expect(result).toEqual({ status: "ran", exit: 3, output: "switched" });
    const wrapper = readFileSync(record, "utf8");
    expect(wrapper).toMatch(/infinitary-step-[^/]+\/step\.command$/);
    expect(existsSync(dirname(wrapper))).toBe(false);
  });

  it("hears that nothing ran when the terminal closed before Return", async () => {
    const { program } = opener(undefined);
    expect(
      await runInTerminal(RUN, { platform: process.platform, standIn: program, pollMs: 50 }),
    ).toEqual({
      status: "not-run",
      reason: "closed",
    });
  });

  // A Windows terminal is Windows PowerShell, which cannot load a module Windows ships when it is
  // handed the module path PowerShell 7 gives the programs it starts, here the app. The stand-in
  // terminal keeps what it was handed.
  it("hands a Windows terminal no module path of PowerShell 7's", async () => {
    const root = scratchDir("infinitary-terminal-opener-");
    const record = join(root, "module-path");
    const program = join(root, "open");
    writeFileSync(
      program,
      `#!/bin/sh\nprintf '%s' "\${PSModulePath-none}" > '${record}'\nprintf 'not-run closed\\n' > "$(dirname "$1")/status"\n`,
      { mode: 0o700 },
    );
    vi.stubEnv("PSModulePath", POWERSHELL_7_MODULE_PATH);
    try {
      expect(await runInTerminal(RUN, { platform: "win32", standIn: program, pollMs: 50 })).toEqual(
        { status: "not-run", reason: "closed" },
      );
    } finally {
      vi.unstubAllEnvs();
    }
    expect(readFileSync(record, "utf8")).toBe("none");
  });

  it("says no terminal opened when the opener fails", async () => {
    expect(
      await runInTerminal(RUN, {
        platform: process.platform,
        standIn: "/usr/bin/false",
        pollMs: 50,
      }),
    ).toEqual({
      status: "no-terminal",
    });
  });

  // Review finding F3: a terminal that ends with no word of its own, such as a
  // killed one, must not leave the step waiting a day for a result.
  it("hears that nothing ran when the terminal ended before Return with no word", async () => {
    const { program, record } = heldOpener("");
    const result = runInTerminal(RUN, { platform: process.platform, standIn: program, pollMs: 50 });
    const group = await killWrapper(record, "pid");
    expect(await result).toEqual({ status: "not-run", reason: "closed" });
    await endGroup(group);
  });

  it("calls the outcome unknown when the terminal ended while the command ran", async () => {
    const { program, record } = heldOpener("\\n");
    const result = runInTerminal(
      { ...RUN, command: "sleep 3" },
      { platform: process.platform, standIn: program, pollMs: 50 },
    );
    const group = await killWrapper(record, "running");
    expect(await result).toEqual({ status: "unknown" });
    await endGroup(group);
  });
});

// The captain's computer (SCR-989's report): a run the computer started before
// the desktop saved no screen and opened no terminal until it next restarted.
// The press now reads the desktop's screen from the user's systemd, through the
// real choice of terminal: `$TERMINAL` is a stand-in that keeps what it was
// handed.
describe.skipIf(process.platform === "win32")("a run that started with no screen", () => {
  const BOOTED = "HOME=/home/sam\nXDG_RUNTIME_DIR=/run/user/1000";
  const DESKTOP = `DISPLAY=:0\n${BOOTED}\nWAYLAND_DISPLAY=wayland-1`;

  /** The work mode's own display is `:99`; `session` is what it replaced. */
  async function press(
    session: { DISPLAY?: string },
    manager: { ok: boolean; output: string } | null,
  ) {
    const root = scratchDir("infinitary-terminal-screen-");
    const record = join(root, "screen");
    const terminal = join(root, "terminal");
    writeFileSync(
      terminal,
      `#!/bin/sh\nprintf '%s|%s' "\${DISPLAY-}" "\${WAYLAND_DISPLAY-}" > '${record}'\nprintf 'not-run closed\\n' > "$(dirname "$3")/status"\n`,
      { mode: 0o700 },
    );
    let asked = 0;
    let opened = 0;
    vi.stubEnv("TERMINAL", terminal);
    vi.stubEnv("DISPLAY", ":99");
    vi.stubEnv("WAYLAND_DISPLAY", undefined);
    setWorkDisplay({ display: ":99", session });
    try {
      const result = await runInTerminal(RUN, {
        platform: "linux",
        pollMs: 50,
        onOpened: () => opened++,
        systemctl: () =>
          manager &&
          (Object.assign(async () => {
            asked++;
            return manager;
          }) as Systemctl),
      });
      const screen = existsSync(record) ? readFileSync(record, "utf8") : undefined;
      return { result: result.status, screen, asked, opened };
    } finally {
      setWorkDisplay(undefined);
      vi.unstubAllEnvs();
    }
  }

  it("opens on the desktop that came up after it, asking again at each press", async () => {
    expect(await press({}, { ok: true, output: BOOTED })).toEqual({
      result: "no-terminal",
      screen: undefined,
      asked: 1,
      opened: 0,
    });
    expect(await press({}, { ok: true, output: DESKTOP })).toEqual({
      result: "not-run",
      screen: ":0|wayland-1",
      asked: 1,
      opened: 1,
    });
  });

  it("keeps the screen a run inside the desktop saved, asking nothing", async () => {
    expect(await press({ DISPLAY: ":1" }, { ok: true, output: DESKTOP })).toEqual({
      result: "not-run",
      screen: ":1|",
      asked: 0,
      opened: 1,
    });
  });

  it("opens no terminal where the user's systemd fails, is missing, or names only the hidden screen", async () => {
    for (const manager of [
      { ok: false, output: DESKTOP },
      null,
      { ok: true, output: "DISPLAY=:99" },
    ])
      expect(await press({}, manager)).toMatchObject({ result: "no-terminal", opened: 0 });
  });
});

function onThePath(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

describe.runIf(process.platform === "win32")("opening a step on a Windows PC", () => {
  it("counts an App Execution Alias as a program on the search path", () => {
    const root = scratchDir("infinitary-terminal-opener-");
    const alias = join(root, "wt.exe");
    // Windows Terminal's App Execution Alias is a reparse point whose target
    // Windows refuses to stat; a junction to a missing target splits existsSync
    // and lstatSync the same way under a standard account.
    symlinkSync(join(root, "missing"), alias, "junction");
    expect(existsSync(alias)).toBe(false);
    expect(onPath({ PATH: root })("wt.exe")).toBe(alias);
  });

  it("runs the Windows PowerShell fallback and writes the wrapper's pid", {
    timeout: 60_000,
  }, async () => {
    const root = scratchDir("infinitary-terminal-opener-");
    const temp = join(root, "R&D");
    mkdirSync(temp);
    const base = hostEnv();
    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(base))
      if (name.toLowerCase() !== "path") env[name] = value;
    env.PATH = (base.PATH ?? base.Path ?? "")
      .split(delimiter)
      .filter((folder) => folder && !onThePath(join(folder, "wt.exe")))
      .join(delimiter);
    env.TEMP = temp;
    env.TMP = temp;
    vi.stubEnv("TEMP", temp);
    vi.stubEnv("TMP", temp);
    let pid = 0;
    const endWrapper = () => {
      if (pid > 0) {
        try {
          process.kill(pid);
        } catch {
          // The wrapper already closed its window.
        }
      }
    };
    try {
      const result = runInTerminal(RUN, {
        platform: "win32",
        env,
        pollMs: 50,
        openWaitMs: 15_000,
        waitMs: 15_000,
      });
      let wrapper: string | undefined;
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && pid === 0) {
        const folder = readdirSync(temp).find((name) => name.startsWith("infinitary-step-"));
        if (folder) {
          const pidFile = join(temp, folder, "pid");
          if (existsSync(pidFile)) {
            pid = Number(readFileSync(pidFile, "utf8").trim());
            wrapper = join(temp, folder, "step.ps1");
          }
        }
        if (pid === 0) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(pid).toBeGreaterThan(0);
      expect(wrapper !== undefined && existsSync(wrapper)).toBe(true);
      endWrapper();
      expect(await result).toEqual({ status: "not-run", reason: "closed" });
      expect(wrapper !== undefined && existsSync(dirname(wrapper))).toBe(false);
    } finally {
      endWrapper();
      vi.unstubAllEnvs();
    }
  });
});
