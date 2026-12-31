import { writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The command GitHub runs a step's script file with: bash stopping at the
 * first failure when the step names no shell, with pipefail as well when it
 * names bash, and otherwise the step's own words around `{0}`, the script.
 */
export function stepCommand(shell: string | undefined, script: string): string[] {
  const words =
    shell === undefined
      ? "bash -e {0}"
      : shell === "bash"
        ? "bash --noprofile --norc -eo pipefail {0}"
        : shell;
  return words.split(" ").map((word) => word.replace("{0}", script));
}

/**
 * Puts Linux's `setsid --wait` in `bin` on a system without the program, as a
 * Mac is: Perl makes the same system call before it becomes the command. The
 * call refuses a process that already leads a group, where Linux's program
 * would fork first, which no step's command is.
 */
export function provideSetsid(bin: string): void {
  if (process.platform === "linux") return;
  writeFileSync(
    join(bin, "setsid"),
    [
      "#!/usr/bin/perl",
      "use POSIX;",
      'shift @ARGV if $ARGV[0] eq "--wait";',
      'defined(POSIX::setsid()) or die "setsid: $!\\n";',
      'exec { $ARGV[0] } @ARGV or die "$ARGV[0]: $!\\n";',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
}
