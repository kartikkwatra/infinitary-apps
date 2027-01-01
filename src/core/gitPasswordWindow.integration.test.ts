import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { SSH_SERVER_AVAILABLE, startSshServer } from "../../tests/helpers/sshServer";
import { hostEnv, personEnv } from "./hostEnv";
import { windowsBash } from "./pi/windowsBash";
import { MergeSigner } from "./workspace/signedMerge";

/**
 * Outside issue #3221: git or ssh the app starts opens no password window
 * and fails at once, on each system's own git, ssh and shell, while a
 * terminal the person uses keeps the helper they chose (docs/forge.md,
 * "Crew git through the app"). `gitPasswordWindow.bounded.test.ts` covers
 * the addresses. The same file runs on Windows
 * (.github/windows-tests/git-password-window.yml), whose login shell names a
 * helper of its own.
 */

const windows = process.platform === "win32";
const BASH = windows ? windowsBash() : "bash";

/**
 * How long one program may run before it is ended. A hosted Windows machine starts Git for
 * Windows' own programs slowly the first time: on ten fresh machines the first git case took
 * 1 to 5.1 s, and under 0.5 s when run again on the same one. Windows has no disk-wait counter
 * for the load clock to leave such a wait out of a test's limit
 * (docs/testing/flush-heavy-tests.md). A program that waits on a window still fails its case,
 * by what it said once it is ended.
 */
const PROGRAM_MS = windows ? 90_000 : 30_000;
if (windows) vi.setConfig({ testTimeout: PROGRAM_MS + 30_000 });

let work: string;
let askpass: string;
let asked: string;
let host: Server | undefined;

beforeEach(() => {
  work = scratchDir("infinitary-no-window-");
  askpass = join(work, "askpass").replaceAll("\\", "/");
  asked = join(work, "asked").replaceAll("\\", "/");
  writeFileSync(askpass, `#!/bin/sh\necho "$1" >> '${asked}'\necho yes\n`, { mode: 0o755 });
  // What a desktop session hands every program it starts.
  vi.stubEnv("DISPLAY", ":0");
  vi.stubEnv("SSH_ASKPASS", askpass);
  vi.stubEnv("GIT_ASKPASS", askpass);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) => (host ? host.close(() => resolve()) : resolve()));
  host = undefined;
});

/** One program in a session of its own, so no terminal answers for the window. */
function run(program: string, args: readonly string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ failed: boolean; stderr: string; window: boolean }>((resolve) => {
    const child = execFile(
      program,
      [...args],
      { cwd: work, env, timeout: PROGRAM_MS, detached: true } as Parameters<typeof execFile>[2],
      (error, _stdout, stderr) =>
        resolve({
          failed: error !== null,
          stderr: String(stderr),
          window: existsSync(asked),
        }),
    );
    child.stdin?.end();
  });
}

const own = () => ({
  HOME: work,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: join(work, "gitconfig"),
});

/** A code host the app has no sign-in for, which asks for a password. */
async function askingHost(): Promise<string> {
  const server = createServer((_request, response) => {
    response.writeHead(401, { "WWW-Authenticate": 'Basic realm="Git"' }).end();
  });
  host = server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return `http://octo@127.0.0.1:${(server.address() as AddressInfo).port}/acme/app.git`;
}

describe("a program the app starts", () => {
  it.each([
    ["on its own", []],
    ["from a login shell", ["-l"]],
  ])("runs git %s with no password window", async (_how, login) => {
    if (!BASH) throw new Error("This computer has no bash to use.");
    const address = await askingHost();
    const git = await run(
      BASH,
      [...login, "-c", `git ls-remote '${address}'`],
      hostEnv({ ...own(), GIT_TERMINAL_PROMPT: "0" }),
    );
    expect(git).toMatchObject({ failed: true, window: false });
    expect(git.stderr).toMatch(
      /could not read Password for 'http:\/\/octo@127\.0\.0\.1:\d+': terminal prompts disabled/,
    );
  });

  it("reads a locked SSH key with no password window", async () => {
    if (!BASH) throw new Error("This computer has no bash to use.");
    const key = join(work, "locked").replaceAll("\\", "/");
    const make = `ssh-keygen -q -t ed25519 -N 'a made-up passphrase' -f '${key}'`;
    execFileSync(BASH, ["-c", make], { env: hostEnv(own()), stdio: "ignore" });
    const read = await run(BASH, ["-l", "-c", `ssh-keygen -y -f '${key}'`], hostEnv(own()));
    expect(read).toMatchObject({ failed: true, window: false });
    expect(read.stderr).toContain("incorrect passphrase supplied");
  });

  it.runIf(SSH_SERVER_AVAILABLE)(
    "signs in over SSH with no password window, for a locked key or an unknown server",
    async () => {
      const server = await startSshServer();
      try {
        const ssh = (key: "good" | "locked") => {
          const { program, args } = server.ssh({ key });
          return run(program, [...args, "--", server.address, "true"], hostEnv(own()));
        };
        const locked = await ssh("locked");
        expect(locked).toMatchObject({ failed: true, window: false });
        expect(locked.stderr).toContain("Permission denied (publickey)");
        server.knownHosts("unknown");
        const unknown = await ssh("good");
        expect(unknown).toMatchObject({ failed: true, window: false });
        expect(unknown.stderr).toContain("Host key verification failed");
      } finally {
        await server.stop();
      }
    },
  );
});

describe("a terminal the person uses", () => {
  it("keeps the password helpers they chose, and Git Credential Manager's window", async () => {
    expect(hostEnv()).toMatchObject({ GCM_INTERACTIVE: "0" });
    expect(personEnv()).toMatchObject({ GIT_ASKPASS: askpass, SSH_ASKPASS: askpass });
    expect(personEnv()).not.toHaveProperty("SSH_ASKPASS_REQUIRE");
    expect(personEnv()).not.toHaveProperty("GCM_INTERACTIVE");
    const git = await run("git", ["ls-remote", await askingHost()], personEnv(own()));
    expect(git.window).toBe(true);
  });

  it("names none of an older app's own helper", () => {
    vi.stubEnv("GIT_ASKPASS", "/Applications/Older.app/Contents/Resources/git-askpass");
    expect(personEnv()).not.toHaveProperty("GIT_ASKPASS");
  });
});

// The captain's choice in this change's review: only the app's own signing command may open a
// passphrase window. Windows' own ssh-keygen starts no shell script, so the stand-in runs elsewhere.
describe.skipIf(process.platform === "win32")("a project that signs with a locked SSH key", () => {
  it("asks for the passphrase in the person's window for the app's signing alone", async () => {
    const key = join(work, "signing_key");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "made-up-passphrase", "-f", key]);
    writeFileSync(askpass, `#!/bin/sh\necho "$1" >> '${asked}'\necho made-up-passphrase\n`);
    vi.stubEnv("SSH_ASKPASS_REQUIRE", "force");
    const repo = join(work, "signed");
    const local = (...args: string[]) =>
      execFileSync("git", ["-C", repo, ...args], { env: hostEnv(own()), encoding: "utf8" }).trim();
    execFileSync("git", ["init", "-q", repo], { env: hostEnv(own()) });
    for (const [name, value] of [
      ["user.name", "Someone"],
      ["user.email", "someone@example.com"],
      ["gpg.format", "ssh"],
      ["user.signingKey", `${key}.pub`],
    ] as const)
      local("config", name, value);
    const tree = local("write-tree");

    const crew = await run(
      "git",
      ["-C", repo, "commit-tree", "-S", tree, "-m", "crew"],
      hostEnv(own()),
    );
    expect(crew).toMatchObject({ failed: true, window: false });

    const commit = await new MergeSigner(repo).commitTree(tree, [], "app");
    expect(local("cat-file", "commit", commit)).toContain("-----BEGIN SSH SIGNATURE-----");
    expect(readFileSync(asked, "utf8")).toMatch(/passphrase/i);
  });
});
