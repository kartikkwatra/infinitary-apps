import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hookRunSchema } from "@shared/hooks";
import { describe, expect, it } from "vitest";
import { type crewOf, personHooks, turnOnAll } from "../../../tests/helpers/personHooks";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { beforeCall } from "./hookStep";

/**
 * The ask (INF-23612): a user or project hook in Claude Code's exec form
 * "runs with its args exactly as written, or is listed as Not run with that
 * reason; it never runs its command alone".
 */

const SEED = 23612;
const CASES = 240;
/** Each case starts a real program; this many people's cases run at once, so the file ends within seconds. */
const PEOPLE = 8;

/** Records how many arguments it got and each one, ended by a NUL, which no argument can hold. */
const RECORDER = `#!/bin/sh
cat >/dev/null
{ printf '%s\\0' "$#"; for each; do printf '%s\\0' "$each"; done; } > "$CLAUDE_PROJECT_DIR/argv"
`;

const PROJECT = "${CLAUDE_PROJECT_DIR}";

/** Texts a shell would change, split, expand or drop, and ones Claude Code itself reads. */
const PIECES = [
  ...[
    "$HOME",
    "~",
    "~/notes",
    "*",
    "?",
    "[a-z]",
    "{a,b}",
    "`id`",
    "$(id)",
    "$$",
    "$&",
    "$1",
    "%PATH%",
  ],
  ...['"', "'", "\\", "\\n", '"quoted text"', "it's", " ", "  ", "\t", "\n", "\r\n", ""],
  ...[";", "&&", "|", ">", "#", "!", "=", "-", "--", "--deny", "-c", "rm -rf", "Bash(git *)"],
  ...[
    "src/",
    "é",
    "日本語",
    "🪝",
    "a".repeat(300),
    `=${PROJECT}/src`,
    PROJECT,
    "$CLAUDE_PROJECT_DIR",
  ],
  ...["./x", "../x", "\u0000"],
];

/** A text that starts at the project's folder, which is the crewmate's working copy when the hook runs. */
const fromWorkingCopy = (text: string) =>
  ["./", "../", PROJECT].some((start) => text.startsWith(start)) ||
  /^\$CLAUDE_PROJECT_DIR(?![A-Za-z0-9_])/.test(text);

/** One person, with a recorder and a file it can be handed under the home and under the project. */
function person() {
  const made = personHooks();
  const under = (folder: string) => ({
    recorder: made.file(join(folder, ".claude", "hooks", "record.sh"), RECORDER, 0o755),
    file: made.file(join(folder, ".claude", "hooks", "rules with spaces.txt"), "rules\n"),
  });
  return { ...made, user: under(made.home), shop: under(made.project.path) };
}

type Person = ReturnType<typeof person>;
type Case = {
  name: string;
  command: string;
  before: string[];
  args: string[];
  file: string;
  project: boolean;
};

/**
 * Formal verification, property test. The rule: a hook a person wrote with
 * arguments starts its program with exactly those arguments, in their order
 * and with nothing added, dropped or changed but a kept file's copy in its
 * file's place and the working copy in the placeholder's, or it is Not run,
 * or it stops the call; its command never runs with other arguments, on the
 * home or on a computer that is sent the hook.
 */
describe("a hook's arguments, from the settings file to the program", () => {
  it(`arrive as written in ${CASES} generated hooks, or the program never starts`, {
    timeout: 30_000,
  }, async () => {
    const next = seededRandom(SEED);
    const pick = <T>(items: readonly T[]): T => pickFrom(next, items);
    const seen = { exact: 0, notRun: 0, stopped: 0, keptFile: 0, none: 0 };

    const one = async (made: Case, person: Person) => {
      const { file } = made;
      const args = [...made.before, ...made.args];
      const hook = { type: "command", command: made.command, args };
      const hooks = { PreToolUse: [{ matcher: "Bash", hooks: [hook] }] };
      person.writeUser(made.project ? {} : hooks);
      person.writeProject(made.project ? hooks : {});
      person.settings.setHooks({ enabled: false, approved: [], written: [] });
      const record = join(person.work, "argv");
      rmSync(record, { force: true });
      const home = person.open();
      await turnOnAll(home);
      const [row] = (await home.view()).rows;
      const label = `${made.name} ${JSON.stringify(args)}`;
      expect(
        row?.hook.args?.map((arg) => arg.text),
        label,
      ).toEqual(args);

      // As a computer that runs work reads it off the wire.
      const runs = home
        .runsFor(person.project.id)
        .map((run) => hookRunSchema.parse(JSON.parse(JSON.stringify(run))));
      const crew: ReturnType<typeof crewOf> = {
        runs: () => runs,
        context: { copies: home.copies(), owner: "task-1" },
        sessionId: () => "session-1",
      };
      const call = await beforeCall(crew, "claude", person.work, "Bash", { command: "ls" });
      const started = existsSync(record);

      const decidedByWorkingCopy = made.args.some(fromWorkingCopy);
      expect(row?.hook.notRun, label).toBe(decidedByWorkingCopy ? "working-copy-file" : undefined);
      if (row?.hook.notRun) {
        expect([started, call.stop], label).toEqual([false, undefined]);
        seen.notRun += 1;
        return;
      }
      if (made.args.some((arg) => arg.includes("\u0000"))) {
        expect([started, call.stop?.answer], label).toEqual([false, "deny"]);
        seen.stopped += 1;
        return;
      }
      expect(call.stop, label).toBeUndefined();
      const [count, ...got] = readFileSync(record, "utf8").split("\u0000").slice(0, -1);
      expect(Number(count), label).toBe(made.args.length);
      expect(got.length, label).toBe(made.args.length);
      made.args.forEach((arg, place) => {
        const arrived = got[place] ?? "";
        if (arg !== file) {
          expect(arrived, label).toBe(arg.split(PROJECT).join(person.work));
          return;
        }
        expect(arrived.startsWith(`${home.copies()}/`), label).toBe(true);
        expect(readFileSync(arrived, "utf8"), label).toBe(readFileSync(file, "utf8"));
        seen.keptFile += 1;
      });
      seen.exact += 1;
      if (made.args.length === 0) seen.none += 1;
    };

    const written = (from: Person): Case => {
      const project = next() < 0.4;
      const { recorder, file } = project ? from.shop : from.user;
      const text = () =>
        next() < 0.08
          ? file
          : Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick(PIECES)).join("");
      // A NUL or a working-copy file ends a case early, so most hold neither.
      const mostlyRuns = () => {
        for (;;) {
          const made = text();
          if (next() < 0.2 || !(made.includes("\u0000") || fromWorkingCopy(made))) return made;
        }
      };
      const args = Array.from({ length: Math.floor(next() * 6) }, mostlyRuns);
      const name = pick(project ? ["path", "script", "placeholder"] : ["path", "script"]);
      const placed = `${PROJECT}/.claude/hooks/record.sh`;
      return {
        name,
        project,
        args,
        file,
        command: name === "script" ? "sh" : name === "path" ? recorder : placed,
        before: name === "script" ? [recorder] : [],
      };
    };
    const people = Array.from({ length: PEOPLE }, () => {
      const each = person();
      return { each, cases: Array.from({ length: CASES / PEOPLE }, () => written(each)) };
    });
    await Promise.all(
      people.map(async ({ each, cases }) => {
        for (const made of cases) await one(made, each);
      }),
    );

    // Every way a hook can end was tried, most of them by running it.
    expect(seen.exact).toBeGreaterThan(CASES / 2);
    for (const [end, count] of Object.entries(seen)) expect(count, end).toBeGreaterThan(5);
  });
});
