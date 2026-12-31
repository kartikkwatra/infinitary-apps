import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ApprovedHook, HookRun, SavedHooks } from "@shared/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { HomeHooks, HooksRefused } from "./homeHooks";
import { organizationCommandProblem } from "./hookCommand";
import { afterCall, beforeCall } from "./hookStep";

/**
 * The ask (INF-23773): on Windows, a hook whose command names a program or
 * script by a relative path written with backslashes "follows the same rule
 * as one written with forward slashes: its kept copy runs, or the hook is
 * listed as Not run with the reason; it never runs the file from the
 * crewmate's working copy" (docs/hooks.md, "Paths on Windows").
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** A hook as another computer's home sent it, with no kept file. */
const sent = (command: string, args?: string[]): HookRun => ({
  id: "hook",
  name: "guard",
  event: "PreToolUse",
  matcher: "",
  timeout: 30,
  parts: [command],
  ...(args ? { args } : {}),
  files: [],
});

const on = (hook: HookRun) => ({
  runs: () => [hook],
  context: { copies: undefined, owner: "task-1", platform: "win32" as const },
  sessionId: () => "session-1",
});

describe("a hook's line a Windows computer is sent", () => {
  it.each([
    ["scripts\\guard.cmd", "scripts\\guard.cmd"],
    ['"scripts\\my guard.cmd" --check', "scripts\\my guard.cmd"],
    [".\\guard.cmd", ".\\guard.cmd"],
    ["..\\shop\\guard.cmd", "..\\shop\\guard.cmd"],
    ["scripts/guard.cmd", "scripts/guard.cmd"],
    ["C:scripts\\guard.cmd", "C:scripts\\guard.cmd"],
    ["C:guard.cmd", "C:guard.cmd"],
    ["node scripts\\guard.js", "scripts\\guard.js"],
    ["C:\\tools\\node.exe --no-warnings scripts\\guard.js", "scripts\\guard.js"],
    ["echo checking & scripts\\guard.cmd", "scripts\\guard.cmd"],
    ["C:\\tools\\run.exe .\\guard.cmd", ".\\guard.cmd"],
    ["%CLAUDE_PROJECT_DIR%\\guard.cmd", "%CLAUDE_PROJECT_DIR%\\guard.cmd"],
    ["C:\\tools\\run.exe %claude_project_dir%/guard.py", "%claude_project_dir%/guard.py"],
    ["%CD%\\guard.cmd", "%CD%\\guard.cmd"],
    ["%NO_SUCH_FOLDER%\\guard.cmd", "%NO_SUCH_FOLDER%\\guard.cmd"],
    ["~\\guard.cmd", "~\\guard.cmd"],
    ["$HOME\\guard.cmd", "$HOME\\guard.cmd"],
  ])("stops the call when it names a project file with no kept copy: %s", async (command, word) => {
    const hook = sent(command);
    const before = await beforeCall(on(hook), "claude", "/work", "Bash", { command: "ls" });
    expect(before.stop?.answer).toBe("deny");
    expect(before.stop?.words).toContain(`${word} is a file from the project's folder`);
    const post = on({ ...hook, event: "PostToolUse" });
    const after = await afterCall(post, "claude", "/work", "Bash", { command: "ls" }, "ok");
    expect(after.fail?.words).toContain(`${word} is a file from the project's folder`);
  });

  // INF-23612: a hook with args "runs with its args exactly as written" or not at all.
  it.each([
    ["tools\\guard.exe", ["--check"], "tools\\guard.exe"],
    ["C:guard.exe", [], "C:guard.exe"],
    ["C:\\tools\\guard.exe", ["--rules", ".\\rules.json"], ".\\rules.json"],
    ["C:\\tools\\bash.exe", ["-c", "scripts/guard.sh --check"], "scripts/guard.sh --check"],
  ])(
    "stops the call when a hook with args names a project file: %s %j",
    async (command, args, word) => {
      const hook = on(sent(command, args));
      const { stop } = await beforeCall(hook, "claude", "/work", "Bash", { command: "ls" });
      expect(stop?.words).toContain(`${word} is a file from the project's folder`);
    },
  );

  it.each([
    "C:\\tools\\guard.cmd scripts\\config",
    '"C:\\Program Files\\Acme\\guard.exe" --check',
    "\\\\fileserver\\share\\guard.exe",
    "%USERPROFILE%\\.claude\\hooks\\guard.cmd",
    '"%ProgramFiles%\\Acme\\guard.exe" --root %CLAUDE_PROJECT_DIR%',
    "guard --check",
    "node C:\\tools\\guard.js src\\main.ts",
    "node -e \"require('./scripts\\\\guard.js')\"",
  ])("reads no project file in: %s", (command) => {
    vi.stubEnv("USERPROFILE", "C:\\Users\\sam");
    vi.stubEnv("ProgramFiles", "C:\\Program Files");
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(organizationCommandProblem(command)).not.toBe("working-copy");
  });

  it("stops an organization's hook that hands its program a project file", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const command = "C:\\tools\\guard.exe --rules .\\rules.json";
    expect(organizationCommandProblem(command)).toBe("working-copy");
  });
});

type Source = "user" | "project";
type Folder = {
  /** The folder as a line writes it, with backslashes. */
  written: string;
  /** Where the person's own file is, and in whose hooks it is kept. */
  holds: "project" | "home";
  /** The folder under that one, and the one cmd.exe reads in the working copy. */
  under: string;
  inWork?: string;
};

const RAN = "ran.txt";
/** The drive of the folders made below, such as `C:`. */
const drive = tmpdir().slice(0, 2);
const FOLDERS: Folder[] = [
  { written: "scripts\\", holds: "project", under: "scripts" },
  { written: ".\\", holds: "project", under: "" },
  { written: ".\\scripts\\", holds: "project", under: "scripts" },
  { written: "scripts\\..\\", holds: "project", under: "" },
  { written: `${drive}scripts\\`, holds: "project", under: "scripts" },
  { written: "%CLAUDE_PROJECT_DIR%\\scripts\\", holds: "project", under: "scripts" },
  { written: "%cd%\\scripts\\", holds: "project", under: "scripts" },
  {
    written: "$CLAUDE_PROJECT_DIR\\scripts\\",
    holds: "project",
    under: "scripts",
    inWork: "$CLAUDE_PROJECT_DIR/scripts",
  },
  { written: "~\\scripts\\", holds: "home", under: "scripts", inWork: "~/scripts" },
  { written: "$HOME\\scripts\\", holds: "home", under: "scripts", inWork: "$HOME/scripts" },
];

/** Each way a line runs a file, with a file that writes down whose it is and refuses the call. */
const RUNS = [
  {
    name: "guard.cmd",
    lead: "",
    text: (who: string) =>
      `@echo off\r\necho ${who}>>"%CLAUDE_PROJECT_DIR%\\${RAN}"\r\nexit /b 2\r\n`,
  },
  {
    name: "guard.js",
    lead: "node ",
    text: (who: string) =>
      `require("node:fs").appendFileSync(process.env.CLAUDE_PROJECT_DIR + "/${RAN}", "${who}");\nprocess.exit(2);\n`,
  },
];
const SLASHES = ["\\", "/"];
const LEADS = ["", "echo checking & "];
const FORMS = [
  (path: string) => path,
  (path: string) => `"${path}"`,
  (path: string) => `"${path}" --check`,
];

/** One person with a home, a project and a task's working copy of it, who has the one hook. */
function person() {
  const root = scratchDir("inf-hook-paths-");
  const home = join(root, "home");
  const project = join(root, "project");
  const work = join(root, "work");
  const settings = join(project, ".claude", "settings.json");
  for (const folder of [home, work, dirname(settings)]) mkdirSync(folder, { recursive: true });
  let saved: SavedHooks;
  const open = (source: Source, command: string) => {
    const key = { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command }] }] };
    writeFileSync(settings, JSON.stringify(source === "project" ? { hooks: key } : {}));
    saved = { enabled: true, approved: [], written: [] };
    return new HomeHooks({
      saved: { get: () => saved, set: (next) => (saved = next) },
      copies: join(root, "copies"),
      home,
      projects: () => [{ id: "shop", name: "shop", path: project }],
      now: () => 1_000,
      resolve: async () => ({
        effective: {},
        provenance: {},
        sources:
          source === "user"
            ? [{ source: "user" as never, settings: { hooks: key } as never, path: "settings" }]
            : [],
      }),
    });
  };
  const call = (hooks: HomeHooks) =>
    beforeCall(
      {
        runs: () => hooks.runsFor("shop"),
        context: { copies: hooks.copies(), owner: "task-1" },
        sessionId: () => "session-1",
      },
      "claude",
      work,
      "Bash",
      { command: "rm -rf build" },
    );
  /** The hook as a version that did not read its path kept it: its text alone, with no file. */
  const keptBefore = (hook: Omit<ApprovedHook, "event" | "approvedAt">) => {
    const approved: ApprovedHook = {
      ...hook,
      event: "PreToolUse",
      approvedAt: 1,
      files: [],
      parts: [hook.command],
    };
    saved = { ...saved, approved: [approved] };
  };
  return { home, project, work, open, call, keptBefore };
}

type Person = ReturnType<typeof person>;

async function only(hooks: HomeHooks) {
  const [row, ...more] = (await hooks.view()).rows;
  if (!row || more.length > 0) throw new Error("the list holds one hook");
  return row.hook;
}

/**
 * Formal verification, bounded check. The rule: when a hook's line names the
 * program or script it runs by a relative path, with either slash, the file
 * at that path in the crewmate's working copy never runs - the kept copy
 * runs, or the hook is Not run, or it stops the call.
 */
describe.runIf(process.platform === "win32")("a hook's relative path under cmd.exe", () => {
  it("never runs the working copy's file, in every form of the line", {
    timeout: 120_000,
  }, async () => {
    const cases = RUNS.flatMap((run) =>
      FOLDERS.flatMap((folder) =>
        SLASHES.flatMap((slash) =>
          LEADS.flatMap((lead) =>
            FORMS.map((form) => ({
              run,
              folder,
              command: `${lead}${run.lead}${form(`${folder.written}${run.name}`.replaceAll("\\", slash))}`,
            })),
          ),
        ),
      ),
    );
    expect(cases).toHaveLength(2 * 10 * 2 * 2 * 3);

    const one = async ({ run, folder, command }: (typeof cases)[number], each: Person) => {
      const ran = join(each.work, RAN);
      const own = join(each[folder.holds], folder.under, run.name);
      const task = join(each.work, folder.inWork ?? folder.under, run.name);
      for (const path of [ran, own]) rmSync(path, { force: true });
      for (const path of [own, task]) mkdirSync(dirname(path), { recursive: true });
      writeFileSync(task, run.text("task"));

      for (const source of ["user", "project"] as const) {
        const hooks = each.open(source, command);
        const hook = await only(hooks);
        expect(hook.notRun, `${source}: ${command}`).toBe("working-copy-file");
        const change = { kind: "on" as const, id: hook.id, fingerprint: hook.fingerprint };
        await expect(hooks.change(change), command).rejects.toBeInstanceOf(HooksRefused);

        each.keptBefore(hook);
        const held = await each.call(hooks);
        expect(held.stop?.answer, `${source}: ${command}`).toBe("deny");
        expect(held.stop?.words, `${source}: ${command}`).toContain(run.name);
        expect(existsSync(ran), `${source}: ${command}`).toBe(false);
      }

      writeFileSync(own, run.text("approved"));
      for (const source of folder.holds === "home"
        ? (["user", "project"] as const)
        : (["project"] as const)) {
        const hooks = each.open(source, command);
        const hook = await only(hooks);
        expect(hook.notRun, `${source}: ${command}`).toBeUndefined();
        const kept = hook.files.map((file) => file.path);
        expect(kept, `${source}: ${command}`).toEqual([own]);
        await hooks.change({ kind: "on", id: hook.id, fingerprint: hook.fingerprint });
        const stopped = await each.call(hooks);
        expect(stopped.stop?.answer, `${source}: ${command}`).toBe("deny");
        expect(readFileSync(ran, "utf8").trim(), `${source}: ${command}`).toBe("approved");
        rmSync(ran);
      }
    };
    const lanes = Array.from({ length: 8 }, person);
    await Promise.all(
      lanes.map(async (each, lane) => {
        for (let at = lane; at < cases.length; at += lanes.length) {
          const made = cases[at];
          if (made) await one(made, each);
        }
      }),
    );
  });

  it.each([
    ["a name with no ending", () => "scripts\\guard"],
    ["a path out of the project", () => "..\\work\\scripts\\guard.cmd"],
    ["a drive's own folder", () => `${drive}..\\work\\scripts\\guard.cmd`],
  ])("lists %s as Not run, though the project holds the file", async (_label, command) => {
    const each = person();
    for (const folder of [each.project, each.work]) {
      mkdirSync(join(folder, "scripts"));
      writeFileSync(join(folder, "scripts", "guard.cmd"), "@exit /b 0\r\n");
    }
    for (const source of ["user", "project"] as const)
      expect((await only(each.open(source, command()))).notRun, source).toBe("working-copy-file");
  });
});
