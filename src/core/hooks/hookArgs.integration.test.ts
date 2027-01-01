import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { ACTIONS } from "@shared/actions";
import { approvedHookSchema, type HookRow, hookRowState, type SavedHooks } from "@shared/hooks";
import { describe, expect, it } from "vitest";
import { crewOf, personHooks, turnOnAll } from "../../../tests/helpers/personHooks";
import { HooksRefused } from "./homeHooks";
import { afterCall, beforeCall } from "./hookStep";

/**
 * The ask (INF-23612): "a user or project hook in Claude Code's exec form
 * (command plus args) runs with its args exactly as written, or is listed as
 * Not run with that reason; it never runs its command alone", and the reader
 * "says what it does with a hook's shell and if fields". The bug: a guard
 * written as an interpreter with its script in `args` was turned on, the
 * interpreter ran alone and read the call as its program, and `rm -rf` went
 * on. What each field means is Claude Code's own hooks reference, "Exec form
 * and shell form".
 */

/** A guard as a person writes one: it reads Claude Code's input and refuses each text it is given. */
const GUARD = `import { readFileSync } from "node:fs";
const call = JSON.parse(readFileSync(0, "utf8"));
const denied = process.argv.slice(3).find((text) => (call.tool_input.command ?? "").includes(text));
if (denied) {
  console.error("no " + denied + " here");
  process.exit(2);
}
`;

const bash = (hooks: unknown[]) => ({ PreToolUse: [{ matcher: "Bash", hooks }] });
const RM = { command: "rm -rf build" };

/** What keeps a listed hook from running, as the row words it: the field when it names one. */
const reason = ({ hook }: HookRow) => hook.notRunField ?? hook.notRun;

describe("a person's hook with args", () => {
  it("starts its program with its args, so the guard stops the call it was written for", async () => {
    const person = personHooks();
    const guard = person.file(join(person.home, ".claude", "hooks", "guard.mjs"), GUARD);
    person.writeUser(
      bash([{ type: "command", command: "node", args: [guard, "--deny", "rm -rf"] }]),
    );
    const hooks = person.open();
    await turnOnAll(hooks);
    const [row] = (await hooks.view()).rows;
    expect(row?.state).toBe("on");
    expect(row?.hook.command).toBe("node");
    expect(row?.hook.args).toEqual([
      { text: guard, file: 0 },
      { text: "--deny" },
      { text: "rm -rf" },
    ]);
    expect(row?.hook.files.map((file) => file.path)).toEqual([guard]);

    const stopped = await beforeCall(crewOf(hooks), "pi", person.work, "bash", RM);
    expect(stopped.stop).toMatchObject({ answer: "deny" });
    expect(stopped.stop?.words).toContain("no rm -rf here");
    expect(stopped.stop?.hook).toContain(`node ${guard} --deny 'rm -rf'`);
    const went = await beforeCall(crewOf(hooks), "pi", person.work, "bash", { command: "ls" });
    expect(went.stop).toBeUndefined();

    // Its script is a kept copy: a source changed since shows Changed, and what was approved runs.
    person.file(guard, "process.exit(0);\n");
    expect((await hooks.view()).rows[0]?.state).toBe("changed");
    const kept = await beforeCall(crewOf(hooks), "pi", person.work, "bash", RM);
    expect(kept.stop?.words).toContain("no rm -rf here");
  });

  it("shows Changed when only an argument changed", async () => {
    const person = personHooks();
    const written = (deny: string) =>
      bash([{ type: "command", command: "node", args: ["/opt/guards/guard.mjs", "--deny", deny] }]);
    person.writeUser(written("rm -rf"));
    const hooks = person.open();
    await turnOnAll(hooks);
    person.writeUser(written("nothing"));
    const [row] = (await hooks.view()).rows;
    expect(row?.state).toBe("changed");
    expect(row?.approved?.args?.map((arg) => arg.text)).toEqual([
      "/opt/guards/guard.mjs",
      "--deny",
      "rm -rf",
    ]);
  });

  it("runs a project's script from its kept copy, named by Claude Code's placeholder", async () => {
    const person = personHooks();
    const guard = person.file(join(person.project.path, ".claude", "hooks", "guard.mjs"), GUARD);
    person.writeProject(
      bash([
        {
          type: "command",
          command: "node",
          args: ["${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.mjs", "--deny", "rm -rf"],
        },
      ]),
    );
    const hooks = person.open();
    await turnOnAll(hooks);
    expect((await hooks.view()).rows[0]?.hook.files.map((file) => file.path)).toEqual([guard]);
    // The working copy's own guard, which the crewmate can write, lets every call through.
    person.file(join(person.work, ".claude", "hooks", "guard.mjs"), "process.exit(0);\n");
    const crew = crewOf(hooks, person.project.id);
    const stopped = await beforeCall(crew, "claude", person.work, "Bash", RM);
    expect(stopped.stop?.words).toContain("no rm -rf here");
  });
});

describe("a person's hook with args whose program is under the home folder", () => {
  // docs/hooks.md, "Kept copies" (INF-23627): a native program runs where it is installed, unchanged.
  it("runs it there with those args, and stops the call once it is another program", async () => {
    const person = personHooks();
    const program = join(person.home, "bin", "guard-sh");
    mkdirSync(dirname(program));
    symlinkSync("/bin/sh", program);
    const args = ["-c", "echo no bulk deletes >&2; exit 2"];
    person.writeUser(bash([{ type: "command", command: program, args }]));
    const hooks = person.open();
    await turnOnAll(hooks);
    const { files } = (await hooks.view()).rows[0]?.hook ?? {};
    expect(files).toMatchObject([{ path: program, program: true }]);
    const stopped = await beforeCall(crewOf(hooks), "pi", person.work, "bash", RM);
    expect(stopped.stop?.words).toContain("no bulk deletes");

    rmSync(program);
    symlinkSync("/bin/bash", program);
    const other = await beforeCall(crewOf(hooks), "pi", person.work, "bash", RM);
    expect(other.stop?.words).toContain("is not the program this hook was turned on with");
  });
});

describe("a person's hook that cannot run as written", () => {
  // The project's top folder may hold another file by that name (docs/hooks.md, "After the line changes folder").
  it("is one whose script is looked up in the folder an option names, never kept from the top one", async () => {
    const person = personHooks();
    for (const folder of ["", ".claude/hooks"])
      person.file(join(person.project.path, folder, "guard.rb"), "exit 0\n");
    person.writeProject(
      bash([{ type: "command", command: "ruby", args: ["-C", ".claude/hooks", "guard.rb"] }]),
    );
    const [row] = (await person.open().view()).rows;
    expect([row?.hook.notRun, row?.hook.files]).toEqual(["working-copy-file", []]);
  });

  it("is listed as Not run with the field or file at fault, and turns on for no one", async () => {
    const person = personHooks();
    person.writeUser(
      bash([
        // Read from where the hook runs, the crewmate's working copy, which the crewmate writes.
        { type: "command", command: "python3", args: ["guard.py"] },
        { type: "command", command: "python3", args: ["-X", "utf8", "scripts/guard.py"] },
        // node -p with another option next runs the script after it.
        { type: "command", command: "node", args: ["-p", "--no-warnings", "guard.js"] },
        { type: "command", command: "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.sh", args: [] },
        { type: "command", command: "./guard.sh", args: ["--strict"] },
        // No shell reads args, so this is a folder named ~ in the working copy.
        { type: "command", command: "python3", args: ["~/.claude/hooks/guard.py"] },
        { type: "command", command: "echo", args: ["x".repeat(8000), "y".repeat(8000)] },
        { type: "command", command: "exit 2", shell: "powershell" },
      ]),
    );
    person.writeProject(
      bash([
        { type: "command", command: "python3", args: "guard.py" },
        { type: "command", command: "python3", args: ["guard.py", 3] },
        { type: "command", command: "python3", args: null },
        { type: "command", command: "exit 2", shell: "zsh" },
        { type: "command", command: "python3", args: ["missing.py"] },
      ]),
    );
    const hooks = person.open();
    await hooks.change({ kind: "enabled", enabled: true });
    const { rows } = await hooks.view();
    expect(rows.map(reason)).toEqual([
      "working-copy-file",
      "working-copy-file",
      "working-copy-file",
      "working-copy-file",
      "working-copy-file",
      "working-copy-file",
      "long-command",
      "shell",
      "args",
      "args",
      "args",
      "shell",
      "working-copy-file",
    ]);
    // A view that does not know the field still reads each as Not run.
    expect(rows.every((row) => row.hook.notRun !== undefined)).toBe(true);
    for (const { hook } of rows)
      await expect(
        hooks.change({ kind: "on", id: hook.id, fingerprint: hook.fingerprint }),
      ).rejects.toBeInstanceOf(HooksRefused);
    expect(hooks.runsFor(person.project.id)).toEqual([]);
  });

  // An option's value is not the script, even one that is a full path, so the script after it is still checked.
  it.each([
    ["node", "--env-file"],
    ["node", "--watch-path"],
    ["bun", "--cwd"],
    ["bash", "--rcfile"],
    ["bash", "-rcfile"],
    ["bash", "-init-file"],
    ["python3", "-X"],
    ["ruby", "-I"],
    ["perl", "-wI"],
  ])("is one whose script follows %s's %s and a full path", async (command, option) => {
    const person = personHooks();
    const value = person.file(join(person.home, "value"), "");
    person.writeUser(
      bash([
        { type: "command", command, args: [option, value, "guard"] },
        { type: "command", command, args: [option, value, "/opt/guards/guard"] },
      ]),
    );
    const hooks = person.open();
    await hooks.change({ kind: "enabled", enabled: true });
    expect((await hooks.view()).rows.map(reason)).toEqual(["working-copy-file", undefined]);
  });

  // The bug: an option's attached value, or a long option bash takes with one dash, was searched
  // for the letter of an option that takes code or a value.
  it.each([
    ["ruby", "-rfileutils"],
    ["perl", "-Mautodie"],
    ["python3", "-Wonce"],
    ["zsh", "-onoclobber"],
    ["bash", "-login"],
    ["bash", "-restricted"],
    ["bash", "-verbose"],
  ])(
    "is one whose script follows %s's %s, unless Infinitary keeps a copy of it",
    async (command, option) => {
      const person = personHooks();
      const guard = person.file(join(person.project.path, ".claude", "hooks", "guard"), "");
      person.writeProject(
        bash([
          { type: "command", command, args: [option, "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard"] },
          {
            type: "command",
            command: `${command} ${option} "$CLAUDE_PROJECT_DIR"/.claude/hooks/guard`,
          },
          { type: "command", command, args: [option, "hooks/missing"] },
          { type: "command", command: `${command} ${option} hooks/missing` },
        ]),
      );
      const hooks = person.open();
      await hooks.change({ kind: "enabled", enabled: true });
      const { rows } = await hooks.view();
      expect(rows.map(({ hook }) => hook.files.map((file) => file.path))).toEqual([
        [guard],
        [guard],
        [],
        [],
      ]);
      expect(rows.map(reason)).toEqual([
        undefined,
        undefined,
        "working-copy-file",
        "working-copy-file",
      ]);
    },
  );

  it("is not a hook whose args only look like an option's value, inline code or a file it reads", async () => {
    const person = personHooks();
    person.writeUser(
      bash([
        { type: "command", command: "python3", args: ["-X", "utf8", "/opt/guards/guard.py"] },
        { type: "command", command: "bash", args: ["-euo", "pipefail", "/opt/guards/guard.sh"] },
        { type: "command", command: "node", args: ["-e", "process.exit(0)"] },
        { type: "command", command: "perl", args: ["-eprint", "notes.txt"] },
        // perl's code may start with a dash, as its file tests do.
        { type: "command", command: "perl", args: ["-e", '-f "/etc/freeze"', "notes.txt"] },
        { type: "command", command: "npx", args: ["eslint", "src/"] },
        // Claude Code reads no shell beside args, and bash is its own default.
        { type: "command", command: "node", args: ["-e", "0"], shell: "powershell" },
        { type: "command", command: "exit 0", shell: "bash" },
      ]),
    );
    const hooks = person.open();
    await hooks.change({ kind: "enabled", enabled: true });
    expect((await hooks.view()).rows.map(reason)).toEqual(Array(8).fill(undefined));
  });
});

/**
 * The same ask, for the text after a shell's `-c`, which is code. The bug: a
 * path there was replaced by its kept copy's, which the shell split at the
 * space in "Application Support", so the hook stopped every call it covers.
 * Another: a variable the code sets first was read as its program, so a hook
 * was Not run over a path it only writes to.
 */
describe("a person's hook whose shell is given code", () => {
  const forms = (code: string, quoted = `'${code}'`) => [
    { type: "command", command: "bash", args: ["-c", code] },
    { type: "command", command: `bash -c ${quoted}` },
  ];

  it("runs code that is one full path as written, with args or as a line", async () => {
    const person = personHooks();
    const path = join(person.home, ".claude", "hooks", "guard.sh");
    const guard = person.file(path, '#!/bin/sh\necho "guard at $0" >&2\nexit 2\n', 0o755);
    person.writeUser(bash(forms(guard)));
    const hooks = person.open();
    await turnOnAll(hooks);
    for (const { hook, state } of (await hooks.view()).rows) {
      expect([state, hook.files]).toEqual(["on", []]);
      const only = {
        ...crewOf(hooks),
        runs: () => hooks.runsFor(null).filter((r) => r.id === hook.id),
      };
      const stopped = await beforeCall(only, "pi", person.work, "bash", RM);
      expect(stopped.stop?.words).toContain(`guard at ${guard}`);
    }
  });

  it("is Not run when that code starts with a file from the working copy", async () => {
    const person = personHooks();
    const codes = [
      ".claude/hooks/guard.sh",
      ".claude/hooks/guard.sh --strict",
      "./guard.sh",
      "$CLAUDE_PROJECT_DIR/.claude/hooks/guard.sh",
      "node .claude/hooks/guard.mjs",
      "python3 guard.py",
      "STRICT=1 .claude/hooks/guard.sh",
      "LOG=/tmp/guard.log; .claude/hooks/guard.sh",
    ];
    const options = [
      { type: "command", command: "bash", args: ["-euo", "pipefail", "-c", codes[0]] },
      { type: "command", command: `bash -euo pipefail -c '${codes[0]}'` },
    ];
    person.writeUser(bash([...codes.flatMap((code) => forms(code)), ...options]));
    const hooks = person.open();
    await hooks.change({ kind: "enabled", enabled: true });
    expect((await hooks.view()).rows.map(reason)).toEqual(
      Array(codes.length * 2 + options.length).fill("working-copy-file"),
    );
  });

  it("can be turned on when that code runs no file from the working copy", async () => {
    const person = personHooks();
    const codes = [
      "cd src/ && make lint",
      "eslint src/",
      'LOG=/tmp/guard.log; cat >> "$LOG"',
      "PATH=/opt/bin:$PATH guard",
      "LOG=logs/guard.log /opt/guards/guard.sh",
    ];
    const options = [
      { type: "command", command: "bash", args: ["-login", "-c", codes[0]] },
      { type: "command", command: `bash -login -c '${codes[0]}'` },
    ];
    person.writeUser(bash([...codes.flatMap((code) => forms(code)), ...options]));
    const hooks = person.open();
    await hooks.change({ kind: "enabled", enabled: true });
    expect((await hooks.view()).rows.map(reason)).toEqual(
      Array(codes.length * 2 + options.length).fill(undefined),
    );
  });
});

describe("a hook turned on whose source cannot run any more", () => {
  // Its row and the first mate's list read Not run beside a hook that still stops calls.
  it("reads Changed while its approved copy runs", async () => {
    const person = personHooks();
    const hook = { type: "command", command: "echo held >&2; exit 2" };
    person.writeUser(bash([hook]));
    const hooks = person.open();
    await turnOnAll(hooks);
    person.writeUser(bash([{ ...hook, shell: "powershell" }]));
    const view = await hooks.view();
    expect(view.rows.map(reason)).toEqual(["shell"]);
    expect(view.rows.map(hookRowState)).toEqual(["changed"]);
    expect(ACTIONS.hooks.readValue(view)).toMatchObject({ hooks: [{ state: "changed" }] });
    const stopped = await beforeCall(crewOf(hooks), "pi", person.work, "bash", RM);
    expect(stopped.stop?.words).toContain("held");
  });
});

describe("a person's hook with an if rule", () => {
  it("runs on every call its matcher covers, keeps the rule for its row, and stays On when only the rule changes", async () => {
    const person = personHooks();
    const written = (rule: string) =>
      bash([{ type: "command", command: "echo held >&2; exit 2", if: rule }]);
    person.writeUser(written("Bash(git push *)"));
    const hooks = person.open();
    await turnOnAll(hooks);
    expect((await hooks.view()).rows[0]?.hook.if).toBe("Bash(git push *)");
    const stopped = await beforeCall(crewOf(hooks), "pi", person.work, "bash", { command: "ls" });
    expect(stopped.stop?.words).toContain("held");
    person.writeUser(written("Bash(git *)"));
    const [row] = (await hooks.view()).rows;
    expect([row?.state, row?.hook.if]).toEqual(["on", "Bash(git *)"]);
  });
});

/**
 * An approval as the app saved it before it read `args` or `shell`: the
 * command it showed, its fingerprint over the command alone and nothing of
 * the field.
 */
function olderApproval(
  person: ReturnType<typeof personHooks>,
  command: string,
  fingerprint = "0".repeat(64),
): SavedHooks {
  return {
    enabled: true,
    approved: [
      {
        id: "user-f16b2b75084e8c9553553b9c",
        source: "user",
        origin: person.userFile,
        event: "PreToolUse",
        matcher: "Bash",
        type: "command",
        command,
        timeout: 60,
        files: [],
        parts: [command],
        fingerprint,
        approvedAt: 1,
      },
    ],
    written: [],
  };
}

describe("a hook turned on before Infinitary read its args", () => {
  it.each([
    ["args", { type: "command", command: "node", args: ["/opt/guards/guard.mjs"] }],
    ["shell", { type: "command", command: "node", shell: "powershell" }],
  ])(
    "never runs its command alone: without its %s it stops each call until turned on again",
    async (field, hook) => {
      const person = personHooks();
      person.writeUser(bash([hook]));
      person.settings.setHooks(olderApproval(person, "node"));
      const hooks = person.open();
      const [row] = (await hooks.view()).rows;
      expect(row?.state).toBe("changed");
      expect(row?.approved?.fieldMissed).toBe(field);
      expect(ACTIONS.hooks.readValue(await hooks.view())).toMatchObject({
        hooks: [{ state: "stops-every-call" }],
      });
      const stopped = await beforeCall(crewOf(hooks), "claude", person.work, "Bash", RM);
      expect(stopped.stop).toMatchObject({ answer: "deny" });
      expect(stopped.stop?.words).toContain(`without its ${field}`);
      // A later start still knows, and so does one whose source has lost the field since.
      person.writeUser(bash([{ type: "command", command: "node" }]));
      const again = person.open();
      expect((await again.view()).rows[0]?.state).toBe("changed");
      expect(again.runsFor(null)[0]?.refuse).toContain(`without its ${field}`);
    },
  );

  // The bug: a file unread at one start left the approval running its command alone for good.
  it.each([
    ["is not there", (person: ReturnType<typeof personHooks>) => rmSync(person.userFile)],
    [
      "is not JSON",
      (person: ReturnType<typeof personHooks>) => void person.file(person.userFile, "{ hooks: "),
    ],
  ])("is checked at a later start when its settings file %s at the first", async (_name, lose) => {
    const person = personHooks();
    const guard = { type: "command", command: "node", args: ["/opt/guards/guard.mjs"] };
    person.writeUser(bash([guard]));
    lose(person);
    person.settings.setHooks(olderApproval(person, "node"));
    for (let start = 0; start < 2; start += 1)
      expect(person.open().runsFor(null)[0]?.refuse).toBeUndefined();
    person.writeUser(bash([guard]));
    expect(person.open().runsFor(null)[0]?.refuse).toContain("without its args");
  });

  it("is left as the person approved it once they turn it on again, whatever was unread before", async () => {
    const person = personHooks();
    person.writeUser(bash([{ type: "command", command: "node" }]));
    rmSync(person.userFile);
    person.settings.setHooks(olderApproval(person, "node"));
    const hooks = person.open();
    await turnOnAll(hooks);
    person.writeUser(bash([{ type: "command", command: "node", args: ["/opt/guards/guard.mjs"] }]));
    expect(person.open().runsFor(null)[0]?.refuse).toBeUndefined();
  });

  it("runs as written once it is turned on again", async () => {
    const person = personHooks();
    const guard = person.file(join(person.home, ".claude", "hooks", "guard.mjs"), GUARD);
    person.writeUser(
      bash([{ type: "command", command: "node", args: [guard, "--deny", "rm -rf"] }]),
    );
    person.settings.setHooks(olderApproval(person, "node"));
    const hooks = person.open();
    await turnOnAll(hooks);
    expect((await hooks.view()).rows[0]?.state).toBe("on");
    const crew = crewOf(hooks);
    expect((await beforeCall(crew, "pi", person.work, "bash", RM)).stop?.words).toContain(
      "no rm -rf here",
    );
    expect((await beforeCall(crew, "pi", person.work, "bash", { command: "ls" })).stop).toBe(
      undefined,
    );
  });

  // The fingerprint is the one the app wrote for this hook before it read args.
  it("leaves a hook with none On", async () => {
    const person = personHooks();
    const command = "python3 /opt/guards/guard.py";
    person.writeUser(bash([{ type: "command", command }]));
    person.settings.setHooks(
      olderApproval(
        person,
        command,
        "532a564e7cdb9816cb7ce28d567fca75de821f1760a6443dad74b903b3752e57",
      ),
    );
    const hooks = person.open();
    expect((await hooks.view()).rows[0]?.state).toBe("on");
    expect(hooks.runsFor(null)[0]?.refuse).toBeUndefined();
  });
});

describe("a saved hook with args", () => {
  // Going back to a build that reads no args would run the command alone.
  it("comes back whole, in a shape a build that reads no args leaves out", async () => {
    const person = personHooks();
    person.writeUser(
      bash([
        { type: "command", command: "node", args: ["/opt/guards/guard.mjs", ""] },
        { type: "command", command: "/opt/guards/guard.sh" },
      ]),
    );
    const hooks = person.open();
    await turnOnAll(hooks);
    expect(person.settings.getHooks().approved[0]?.args).toEqual([
      { text: "/opt/guards/guard.mjs" },
      { text: "" },
    ]);
    const olderBuild = approvedHookSchema.omit({ args: true, fieldMissed: true });
    expect(person.savedApprovals().map((entry) => olderBuild.safeParse(entry).success)).toEqual([
      false,
      true,
    ]);
  });
});

describe("an after-call hook with args", () => {
  it("fails the result it was written to fail", async () => {
    const person = personHooks();
    person.writeUser({
      PostToolUse: [
        {
          matcher: "Edit",
          hooks: [
            {
              type: "command",
              command: "sh",
              args: ["-c", 'echo "$1" >&2; exit 2', "sh", "3 errors"],
            },
          ],
        },
      ],
    });
    const hooks = person.open();
    await turnOnAll(hooks);
    const edit = { file_path: "a.ts", old_string: "a", new_string: "b" };
    const after = await afterCall(crewOf(hooks), "claude", person.work, "Edit", edit, {});
    expect(after.fail?.words).toContain("3 errors");
  });
});
