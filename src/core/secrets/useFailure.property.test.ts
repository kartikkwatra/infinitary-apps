import { join } from "node:path";
import { secretUseFailureSchema } from "@shared/secretUseFailure";
import { describe, expect, it } from "vitest";
import { failureOf, libraryNotLoaded, NO_CHANNEL_CODE, NO_CHANNEL_LEADS } from "./useFailure";

/**
 * Intent: INF-7917's approved plan, part 2, the captain's choice "A reason
 * from the fixed list only; the output stays private" (docs/secrets.md, "Why
 * a run failed"). The rule, over seeded random error and standard output
 * built from the pieces real failures print - the run's own folder paths,
 * file argument copies, the launcher's lines, words that look like reason
 * names, paths elsewhere and a private marker:
 *
 * Whatever a failed run writes, the reason Infinitary works out is either
 * none or one value of the closed list, and holds no text the run wrote.
 */
const SEED = 7917;
const CASES = 2000;

function random(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % n;
  };
}

const RUN = "/private/var/folders/xy/T/infinitary-secret-run-5d1c";
const SLOTS = [join(RUN, "inputs", "program"), join(RUN, "inputs", "interpreter")];
const INPUT = join(RUN, "inputs", "1", "wrapper.sh");
const COPIES = SLOTS.map((slot) => join(slot, "run.sh"));
const MARKER = "private-output-7f3a";

/** Lines of the shapes a failed run prints, some naming Infinitary's own strings. */
function line(next: (n: number) => number): string {
  const slot = SLOTS[next(SLOTS.length)] ?? RUN;
  const name = [`${MARKER}.js`, "lib.sh", `tool ${MARKER}`, "../../../etc/passwd", ""][next(5)];
  switch (next(10)) {
    case 0:
      return `${slot}/run.sh: line 3: ${slot}/${name}: No such file or directory`;
    case 1:
      return `Error: Cannot find module '${slot}/${name}'`;
    case 2:
      return `${slot}/run.sh: line 2: ${INPUT}: Permission denied`;
    case 3:
      return `${NO_CHANNEL_LEADS[next(NO_CHANNEL_LEADS.length)]}${MARKER} cannot reach its task`;
    case 4:
      return NO_CHANNEL_CODE;
    case 5:
      return (
        ["missing-beside", "names-copy", "task-command", "SIGKILL", "not-started"][next(5)] ?? ""
      );
    case 6:
      return `${MARKER}: token refused by /tmp/elsewhere/${MARKER}`;
    case 7:
      return `${RUN}${MARKER}/not-inside`;
    case 8:
      return `${slot}/${MARKER}"'\`:()`;
    default:
      return `${MARKER} ${"x".repeat(next(40))}`;
  }
}

function output(next: (n: number) => number): string {
  const lines: string[] = [];
  for (let count = next(8); count > 0; count -= 1) lines.push(line(next));
  return lines.join(next(2) === 0 ? "\n" : "\r\n");
}

describe("a failed run's reason", () => {
  it("is none or one closed value, holding nothing the run wrote", async () => {
    const next = random(SEED);
    const seen = new Set<string>();
    for (let index = 0; index < CASES; index += 1) {
      const ended =
        next(6) === 0
          ? { signal: ["SIGABRT", "SIGKILL", "SIGSEGV", MARKER, "unknown"][next(5)] ?? "unknown" }
          : { exitCode: [1, 2, 126, 127, 0][next(5)] ?? 1 };
      const tails = { errors: output(next), output: output(next) };
      // The script's and file argument's copies are there; the helper beside
      // them is there in half the runs.
      const beside = next(2) === 0 ? ["run.sh"] : ["run.sh", "lib.sh"];
      const present = new Set([
        INPUT,
        ...SLOTS.flatMap((slot) => beside.map((name) => join(slot, name))),
      ]);
      const failure = await failureOf(
        ended,
        tails,
        { slotFolders: SLOTS, inputs: [INPUT], copies: [...COPIES, INPUT] },
        async (path) => present.has(path),
      );
      if (failure === undefined) continue;
      seen.add(failure.reason);
      const case_ = JSON.stringify({ ended, tails, failure });
      expect(secretUseFailureSchema.safeParse(failure).success, case_).toBe(true);
      expect(JSON.stringify(failure), case_).not.toContain(MARKER);
      expect(JSON.stringify(failure), case_).not.toContain(RUN);
    }
    // The generated outputs reach every reason that comes from output, so the rule is tried on each.
    expect([...seen].sort()).toEqual([
      "missing-beside",
      "names-copy",
      "read-only-copy",
      "signal",
      "task-command",
    ]);
  });
});

/**
 * Intent: SCR-394, rebuilt as the captain chose ("Rebuild as a short reason",
 * docs/secrets.md, "Why a run failed"). The rule, over every signal below and
 * every error output of up to three of these lines:
 *
 * A run is said to have failed to load a library only when SIGABRT ended it
 * and a line of its error output is the loader's own.
 */
describe("a library the loader could not load", () => {
  const lines = [
    { text: "dyld[612]: Library not loaded: @rpath/libvendor.dylib", loaders: true },
    { text: "dyld: Library not loaded: /usr/local/lib/libvendor.dylib", loaders: true },
    { text: "  Referenced from: <06C1352B> /opt/tool", loaders: false },
    { text: "warning: dyld[612]: Library not loaded: quoted in a log", loaders: false },
    { text: "dyld[612]: Symbol not found: _vendor_open", loaders: false },
    { text: "Library not loaded: @rpath/libvendor.dylib", loaders: false },
  ];
  const signals = ["SIGABRT", "SIGKILL", "SIGSEGV", "SIGTRAP", "unknown"];

  it("is claimed only for SIGABRT with the loader's line", () => {
    let outputs: (typeof lines)[] = [[]];
    for (let length = 0; length < 3; length += 1)
      outputs = [[], ...outputs.flatMap((output) => lines.map((line) => [...output, line]))];
    expect(outputs).toHaveLength(1 + 6 + 36 + 216);
    for (const signal of signals)
      for (const output of outputs)
        for (const end of ["\n", "\r\n"]) {
          const errors = output.map((line) => line.text).join(end);
          expect(libraryNotLoaded(signal, errors), JSON.stringify({ signal, errors })).toBe(
            signal === "SIGABRT" && output.some((line) => line.loaders),
          );
        }
  });
});
