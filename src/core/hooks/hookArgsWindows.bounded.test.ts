import { copyFileSync, existsSync, linkSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { crewOf, personHooks, turnOnAll } from "../../../tests/helpers/personHooks";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { beforeCall } from "./hookStep";

/**
 * The ask (INF-23612): a hook with `args` "runs with its args exactly as
 * written, or is listed as Not run with that reason", with either slash in
 * a path on Windows (docs/hooks.md, "A hook with args").
 */

const windows = process.platform === "win32";
const bash = (hook: object) => ({
  PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", ...hook }] }],
});

const SCRIPT = "guard.cjs";
const PROGRAM = "guard.exe";
const RAN = "ran.txt";
/** Writes down whose file ran, in the working copy. */
const writes = (who: string) =>
  `require("node:fs").appendFileSync(process.env.CLAUDE_PROJECT_DIR + "/${RAN}", "${who}");`;

type Folder = {
  /** As a hook writes it, each `/` standing for either slash. */
  written: string;
  /** Where it leads from the folder the hook runs in, or from the project's. */
  leads: string;
};
/** The folders that name the project's wherever they stand. */
const STARTS: Folder[] = [
  { written: "./", leads: "." },
  { written: "./scripts/", leads: "scripts" },
  { written: "../work/", leads: "../work" },
  { written: "${CLAUDE_PROJECT_DIR}/", leads: "." },
  { written: "${CLAUDE_PROJECT_DIR}/scripts/", leads: "scripts" },
];
/** The ones that name it where the hook runs the file; `C:` stands for the working copy's drive. */
const RELATIVE: Folder[] = [
  { written: "scripts/", leads: "scripts" },
  { written: "C:", leads: "." },
  { written: "C:scripts/", leads: "scripts" },
];

type Place = {
  name: string;
  folders: Folder[];
  /** `run` is Node under a name Infinitary does not know as an interpreter's. */
  hook: (path: string, run: string) => { command: string; args?: string[] };
  file?: string;
};
const PLACES: Place[] = [
  { name: "an argument", folders: STARTS, hook: (path, run) => ({ command: run, args: [path] }) },
  {
    name: "a later argument",
    folders: STARTS,
    hook: (path, run) => ({ command: run, args: ["--no-warnings", path] }),
  },
  {
    name: "an option's value",
    folders: STARTS,
    hook: (path) => ({ command: process.execPath, args: ["--require", path, "-e", "0"] }),
  },
  {
    name: "an interpreter's script",
    folders: [...STARTS, ...RELATIVE, { written: "", leads: "." }],
    hook: (path) => ({ command: process.execPath, args: [path] }),
  },
  {
    name: "the program",
    folders: [...STARTS, ...RELATIVE],
    hook: (path) => ({ command: path, args: ["-e", writes("task")] }),
    file: PROGRAM,
  },
  {
    name: "a word of a line",
    folders: STARTS,
    hook: (path, run) => ({ command: `"${run}" "${path}"` }),
  },
];

/** Who has the hook, and whether the project's own folder holds the file. */
const OWNERS = ["user", "project", "project with the file"] as const;

/** One person whose crewmate's working copy holds a file at each path a hook names. */
function person(run: string) {
  const made = personHooks();
  for (const folder of [made.work, join(made.work, "scripts")]) {
    made.file(join(folder, SCRIPT), writes("task"));
    linkSync(run, join(folder, PROGRAM));
  }
  return made;
}

/**
 * Formal verification, bounded check. The rule: on Windows, when a hook
 * names a file by a path that starts in the folder it runs in, written with
 * either slash, the crewmate's working copy's file there never runs: the
 * kept copy of the project's own runs, or the hook is Not run.
 */
describe.runIf(windows)("a hook's paths on Windows, with either slash", () => {
  it("never run the working copy's file, wherever the hook names it", {
    timeout: 120_000,
  }, async () => {
    const run = join(scratchDir("inf-hook-run-"), "run.exe");
    copyFileSync(process.execPath, run);
    const cases = PLACES.flatMap((place) =>
      place.folders.flatMap((folder) =>
        [...new Set([folder.written, folder.written.replaceAll("/", "\\")])].flatMap((written) =>
          OWNERS.filter((owner) => owner !== "project with the file" || !place.file).map(
            (owner) => ({ place, folder, written, owner }),
          ),
        ),
      ),
    );
    // Four places of 10 texts and a script's 16 for each owner, and a program's 15 for the first two.
    expect(cases).toHaveLength(56 * 3 + 15 * 2);

    const wrong: string[] = [];
    const one = async (made: (typeof cases)[number], each: ReturnType<typeof person>) => {
      const { place, folder, written, owner } = made;
      const path = `${written.replace(/^C:/, each.work.slice(0, 2))}${place.file ?? SCRIPT}`;
      const holds = owner === "project with the file";
      const own = resolve(each.project.path, folder.leads, SCRIPT);
      const ran = join(each.work, RAN);
      for (const old of [own, ran]) rmSync(old, { force: true });
      if (holds) each.file(own, writes("approved"));
      const hook = bash(place.hook(path, run));
      each.writeUser(owner === "user" ? hook : {});
      each.writeProject(owner === "user" ? {} : hook);
      each.settings.setHooks({ enabled: false, approved: [], written: [] });

      const hooks = each.open();
      await turnOnAll(hooks);
      const [row] = (await hooks.view()).rows;
      const crew = crewOf(hooks, each.project.id);
      await beforeCall(crew, "claude", each.work, "Bash", { command: "ls" });
      const who = existsSync(ran) ? readFileSync(ran, "utf8") : "none";
      const end = `${row?.hook.notRun ?? row?.state}, ${row?.hook.files.length} kept, ran ${who}`;
      const right = holds ? "on, 1 kept, ran approved" : "working-copy-file, 0 kept, ran none";
      if (end !== right) wrong.push(`${place.name} ${path} (${owner}): ${end}`);
    };
    const lanes = Array.from({ length: 8 }, () => person(run));
    await Promise.all(
      lanes.map(async (each, lane) => {
        for (let at = lane; at < cases.length; at += lanes.length) {
          const made = cases[at];
          if (made) await one(made, each);
        }
      }),
    );
    expect(wrong.sort()).toEqual([]);
  });

  it("are not read in an argument that starts elsewhere", async () => {
    const each = personHooks();
    const args = [".", "..", ".env", "rules\\strict.json", "C:\\tools\\rules.json", "^\\w+$"];
    each.writeUser(bash({ command: "C:\\tools\\run.exe", args }));
    const hooks = each.open();
    await turnOnAll(hooks);
    expect((await hooks.view()).rows.map((row) => row.state)).toEqual(["on"]);
  });
});

describe.skipIf(windows)("an argument that starts with .\\ on a Mac or Linux", () => {
  it("is text, such as a pattern, and names no file", async () => {
    const each = personHooks();
    each.writeUser(bash({ command: "/opt/guards/deny", args: [".\\w+$", "..\\d"] }));
    const hooks = each.open();
    await turnOnAll(hooks);
    expect((await hooks.view()).rows.map((row) => row.state)).toEqual(["on"]);
  });
});
