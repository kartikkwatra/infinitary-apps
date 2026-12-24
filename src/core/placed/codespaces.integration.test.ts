import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ghCodespaces } from "./codespaces";

/**
 * The fix of a bug a real run found: GitHub's machine "does not answer over
 * ssh" when the temporary folder is long, as macOS's is, because SSH refuses a
 * control socket path past the system's limit.
 */

/** The longest socket path macOS keeps, without its closing zero. */
const SOCKET_PATH_LIMIT = 103;

// Names this run's socket folder apart, so it can be removed.
const install = `test-${process.pid}`;

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(`/tmp/infinitary-cs-${install}`, { recursive: true, force: true });
});

function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o700);
  return path;
}

it("keeps ssh's control socket path short under a long temporary folder", async () => {
  const folder = scratchDir("codespaces-ssh-");
  const temporary = join(folder, "a".repeat(60));
  mkdirSync(temporary);
  const log = join(folder, "ssh.log");
  script(join(folder, "ssh"), `printf '%s\\n' "$@" >>'${log}'`);
  const gh = script(
    join(folder, "gh"),
    `case "$1" in
api) echo '{"state":"Available","machine":{"cpus":2}}' ;;
*) echo 'Host machine' ;;
esac`,
  );
  vi.stubEnv("PATH", `${folder}:${process.env.PATH}`);
  vi.stubEnv("TMPDIR", temporary);
  await ghCodespaces({
    program: () => gh,
    folder: join(folder, "settings"),
    install: async () => install,
  }).reopen("machine", new AbortController().signal);
  const path = /^ControlPath=(.*)$/m.exec(readFileSync(log, "utf8"))?.[1] ?? "";
  // %C is a 40-character digest, and SSH binds a dot and 16 more letters first.
  expect(path.replace("%C", "c".repeat(40)).length + 17).toBeLessThanOrEqual(SOCKET_PATH_LIMIT);
});
