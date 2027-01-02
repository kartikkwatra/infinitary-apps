/**
 * Installing our own Mac build keeps the old copy, checks that the new one
 * starts and goes back if it does not (docs/our-copy.md, "Building and
 * installing the Mac app"). So however an install goes, the Mac ends with the
 * new build only if it stayed up, and otherwise as it was.
 *
 * Every case of the bound below runs the real swap-mac.sh. The macOS commands
 * it calls are stood in by shell functions over a folder, which also keeps a
 * signal from reaching any real process.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { scratchDir } from "./helpers/scratchDirs";

const SWAP = resolve(__dirname, "../own-main-build/swap-mac.sh");
const AGENT = "com.getinfinitary.infinitary.work";

// String.raw keeps the backslash that stops a shell expansion being read as the template's own.
const STAND_INS = String.raw`
sleep() { :; }
codesign() { ! has unsigned; }
has() { case " $FAULTS " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
copy_of() { cat "$1/Contents/marker" 2>/dev/null; }
spawn() { # command
  local pid=$(( 90000000 + $(cat "$S/next") ))
  echo $(( pid - 90000000 + 1 )) > "$S/next"
  echo "$pid $1" >> "$S/procs"
}
end() { grep -v "^$1 " "$S/procs" > "$S/procs.new"; command mv "$S/procs.new" "$S/procs"; }
ps() {
  local pid command
  while read -r pid command; do
    case "$*" in
      *" -p "*) [ "$pid" != "\${!#}" ] || echo "$pid 1 S $command" ;;
      *command=*) echo "$pid $command" ;;
      *) echo "$pid \${command%% work run}" ;;
    esac
  done < "$S/procs"
}
kill() {
  has process-stuck && [ "$2" = 90000000 ] && return 0
  end "$2"
}
open() {
  local app="\${!#}"
  case $(copy_of "$app") in
    new) has open-fails && return 1; has new-dies && return 0 ;;
    "") return 1 ;;
  esac
  spawn "$app/Contents/MacOS/Infinitary"
}
launchctl() {
  case $1 in
    print)
      [ -f "$S/loaded" ] || return 1
      local program=$(cat "$AGENT_FILE")
      if has agent-dies && [ "$(copy_of "\${program%/Contents/*}")" = new ]; then
        echo "state = spawn scheduled"
      else
        echo "state = running"
      fi ;;
    bootout)
      case $2 in */${AGENT}) ;; *) return 1 ;; esac
      has agent-stuck && return 0
      rm -f "$S/loaded"
      grep -v " work run$" "$S/procs" > "$S/procs.new"; command mv "$S/procs.new" "$S/procs" ;;
    bootstrap) touch "$S/loaded"; spawn "$(cat "$3") work run" ;;
  esac
}
mv() {
  { has refused-target && [ "$1" = "$TARGET" ]; } && return 1
  { has refused-also && [ "$1" = "$ALSO" ]; } && return 1
  command mv "$@"
}
ditto() {
  local broken=
  { has copy-fails-target && [ "$2" = "$TARGET" ]; } && broken=1
  { has copy-fails-also && [ "$2" = "$ALSO" ]; } && broken=1
  { has copy-fails-fallback && [ "$2" = "$FALLBACK" ]; } && broken=1
  mkdir -p "$2/Contents"
  [ -n "$broken" ] && { echo partial > "$2/Contents/marker"; return 1; }
  cp "$1/Contents/marker" "$2/Contents/marker"
}
plutil() {
  case "$1 $2" in
    "-extract CFBundleShortVersionString") echo 0.0.0 ;;
    "-extract ProgramArguments.0") cat "\${!#}" ;;
    "-replace ProgramArguments.0") echo "$4" > "\${!#}" ;;
  esac
}
`.replaceAll("\\${", "${");

type Setup = { installed: boolean; also: boolean; agent: boolean; window: boolean };

const SETUPS: Setup[] = [true, false].flatMap((installed) =>
  [true, false].flatMap((also) =>
    [true, false].flatMap((agent) =>
      [true, false]
        .map((window) => ({ installed, also, agent, window }))
        // With no app installed there is no window, kept copy or background work.
        .filter((s) => s.installed || !(s.also || s.agent || s.window)),
    ),
  ),
);

type Outcome = "installed" | "went back" | "unchanged";

/** Each way an install can go, the setups it can happen in, and how it must end. */
const CASES: { faults: string; needs?: (s: Setup) => boolean; ends: Outcome }[] = [
  { faults: "", ends: "installed" },
  { faults: "unsigned", ends: "unchanged" },
  { faults: "agent-stuck", needs: (s) => s.agent, ends: "unchanged" },
  { faults: "process-stuck", needs: (s) => s.window, ends: "unchanged" },
  { faults: "copy-fails-target", ends: "unchanged" },
  { faults: "copy-fails-also", needs: (s) => s.also, ends: "unchanged" },
  { faults: "refused-also", needs: (s) => s.also, ends: "unchanged" },
  { faults: "new-dies", ends: "went back" },
  { faults: "open-fails", ends: "went back" },
  { faults: "agent-dies", needs: (s) => s.agent, ends: "went back" },
  { faults: "refused-target", needs: (s) => s.installed, ends: "installed" },
  { faults: "refused-target copy-fails-fallback", needs: (s) => s.installed, ends: "unchanged" },
  { faults: "refused-target new-dies", needs: (s) => s.installed, ends: "went back" },
  {
    faults: "refused-target agent-dies",
    needs: (s) => s.installed && s.agent,
    ends: "went back",
  },
  {
    faults: "refused-target copy-fails-also",
    needs: (s) => s.installed && s.also,
    ends: "unchanged",
  },
];

async function swap(setup: Setup, faults: string) {
  const root = scratchDir("patched-mac-swap-");
  const state = join(root, "state");
  const target = join(root, "Applications", "Infinitary.app");
  const fallback = join(root, "home", "Applications", "Infinitary.app");
  const also = join(root, "kept", "Infinitary.app");
  const staged = join(root, "staged", "Infinitary.app");
  const keep = join(root, "Application Support", "kept copies");
  const agentFile = join(state, `${AGENT}.plist`);
  const put = (app: string, marker: string) => {
    mkdirSync(join(app, "Contents"), { recursive: true });
    writeFileSync(join(app, "Contents", "marker"), `${marker}\n`);
  };
  mkdirSync(state, { recursive: true });
  put(staged, "new");
  if (setup.installed) put(target, "old");
  if (setup.also) put(also, "old");
  const program = `${setup.also ? also : target}/Contents/MacOS/Infinitary`;
  const procs: string[] = [];
  if (setup.window) procs.push(`90000000 ${target}/Contents/MacOS/Infinitary`);
  if (setup.agent) {
    writeFileSync(agentFile, `${program}\n`);
    writeFileSync(join(state, "loaded"), "");
    procs.push(`90000001 ${program} work run`);
  }
  writeFileSync(join(state, "procs"), procs.map((line) => `${line}\n`).join(""));
  writeFileSync(join(state, "next"), "2\n");
  writeFileSync(join(root, "stand-ins.sh"), STAND_INS);

  const args = [SWAP, "--staged", staged, "--target", target, "--fallback", fallback];
  args.push("--requirement", "ours", "--keep", keep);
  if (setup.also) args.push("--also", also);
  if (setup.agent) args.push("--agent", agentFile);
  const env = {
    PATH: process.env.PATH,
    HOME: join(root, "home"),
    BASH_ENV: join(root, "stand-ins.sh"),
    S: state,
    FAULTS: faults,
    TARGET: target,
    ALSO: also,
    FALLBACK: fallback,
    AGENT_FILE: agentFile,
  };
  const out = await promisify(execFile)("bash", args, { env }).then(
    ({ stdout }) => stdout,
    (error: { stdout: string }) => error.stdout,
  );

  const copy = (app: string) =>
    existsSync(app) ? readFileSync(join(app, "Contents", "marker"), "utf8").trim() : null;
  const running = readFileSync(join(state, "procs"), "utf8").split("\n").filter(Boolean);
  const windowOf = (app: string) =>
    running.some((line) => line.endsWith(` ${app}/Contents/MacOS/Infinitary`));
  return {
    paths: { target, fallback, also },
    program,
    said: /^RESULT: (installed|went back|unchanged)/m.exec(out)?.[1],
    copies: { target: copy(target), fallback: copy(fallback), also: copy(also) },
    window: [target, fallback].filter(windowOf),
    agent: setup.agent
      ? {
          loaded: existsSync(join(state, "loaded")),
          program: readFileSync(agentFile, "utf8").trim(),
        }
      : null,
  };
}

describe("swapping in our Mac build", () => {
  it.each(CASES)(
    "ends as it must when it meets '$faults'",
    async ({ faults, needs, ends }) => {
      for (const setup of SETUPS.filter(needs ?? (() => true))) {
        const end = await swap(setup, faults);
        const { target, fallback } = end.paths;
        const moved = ends === "installed" && faults.includes("refused-target");
        const done = ends === "installed";
        const old = setup.installed ? "old" : null;
        const movedProgram = end.program.replace(target, fallback);
        expect({
          setup,
          said: end.said,
          copies: end.copies,
          window: end.window,
          agent: end.agent,
        }).toEqual({
          setup,
          said: ends,
          copies: {
            target: done && !moved ? "new" : old,
            fallback: moved ? "new" : null,
            also: setup.also ? (done ? "new" : "old") : null,
          },
          window: setup.window ? [moved ? fallback : target] : [],
          agent: setup.agent ? { loaded: true, program: moved ? movedProgram : end.program } : null,
        });
      }
    },
    60_000,
  );
});
