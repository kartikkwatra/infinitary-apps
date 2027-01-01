import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { claimedPort } from "./helpers/claimedPort";
import { loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * Release run 43797927228 lost seven of its eight Linux package checks at
 * actions/checkout: GitHub answered "Repository not found." to every job's
 * token for about three minutes, past the action's own three tries in about
 * 40 seconds. Run 52223405021 lost its docs site check to a fetch that hung
 * until the job's time limit. Every checkout ends at a time limit of its own
 * and is followed by a wait for GitHub to take the token, then the same
 * checkout once more (docs/testing.md, "A checkout GitHub refuses or leaves
 * hanging"; tests/workflow-hygiene.test.ts holds every checkout to it). These
 * run that wait as a runner does, against a stand-in for GitHub's git address.
 */

type Step = { name?: string; env?: Record<string, string>; run?: string };
const main = loadYamlFile(".github/workflows/main.yml") as {
  jobs: { sort: { steps: Step[] } };
};
const docsSite = loadYamlFile(".github/workflows/docs-site.yml") as {
  jobs: { "build-and-check": { steps: Step[] } };
};
const wait = main.jobs.sort.steps.find(
  (step) => step.name === "Wait until GitHub takes the job's token",
);
const TOKEN = "ghs_standInJobToken0123456789";
const REPOSITORY = "owner/project";

/**
 * GitHub's git address as checkout's first fetch reads it: each answer of
 * `refusals` in turn, "Repository not found." for a 404 as GitHub words it,
 * then the refs.
 */
async function standIn(refusals: number[]) {
  const asked: { url: string; authorization: string | undefined }[] = [];
  const server: Server = createServer((request, response) => {
    asked.push({ url: request.url ?? "", authorization: request.headers.authorization });
    const refused = refusals[asked.length - 1];
    if (refused !== undefined) {
      response.writeHead(refused).end(refused === 404 ? "Repository not found." : "");
      return;
    }
    response
      .writeHead(200, { "content-type": "application/x-git-upload-pack-advertisement" })
      .end("001e# service=git-upload-pack\n0000");
  });
  const port = await claimedPort();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${port}`,
    asked,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("the wait after a refused checkout", () => {
  let folder: string;
  let server: Awaited<ReturnType<typeof standIn>> | undefined;
  let curlArgs: string;
  let bin: string;

  beforeEach(() => {
    folder = scratchDir("infinitary-checkout-patience-");
    // curl as the step finds it on the PATH, recording the command line it
    // was given before it runs the real one.
    const real = spawnSync("bash", ["-c", "command -v curl"], {
      env: hostEnv(),
      encoding: "utf8",
    }).stdout.trim();
    expect(real).not.toBe("");
    bin = join(folder, "bin");
    curlArgs = join(folder, "curl-args");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "curl"),
      `#!/bin/sh\nprintf '%s\\n' "$@" >> '${curlArgs}'\nexec '${real}' "$@"\n`,
    );
    chmodSync(join(bin, "curl"), 0o755);
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    rmSync(folder, { recursive: true, force: true });
  });

  /**
   * The step as a runner runs it, beside the test, since the stand-in
   * answering it listens in this process: `bash -e` with no shell named, or
   * `bash -eo pipefail` with `shell: bash`.
   */
  function runWait(serverUrl: string, env: Record<string, string>, pipefail = false) {
    const args = [
      "--noprofile",
      "--norc",
      pipefail ? "-eo" : "-e",
      ...(pipefail ? ["pipefail"] : []),
    ];
    const child = spawn("bash", [...args, "-c", wait?.run ?? ""], {
      cwd: folder,
      env: {
        ...hostEnv(),
        PATH: `${bin}${delimiter}${hostEnv().PATH ?? ""}`,
        GITHUB_SERVER_URL: serverUrl,
        GITHUB_REPOSITORY: REPOSITORY,
        // On a runner the wait ends this folder's git, so never the run's own.
        GITHUB_WORKSPACE: folder,
        TOKEN,
        // It asks every 15 seconds on a runner.
        CHECKOUT_PAUSE_SECONDS: "0",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    return new Promise<{ status: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        child.once("error", reject);
        child.once("close", (status) => resolve({ status, stdout, stderr }));
      },
    );
  }

  function expectAskedAsCheckout(asked: { url: string; authorization: string | undefined }[]) {
    const basic = `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;
    for (const request of asked)
      expect(request).toEqual({
        url: `/${REPOSITORY}/info/refs?service=git-upload-pack`,
        authorization: basic,
      });
    // The token reached curl on its input, never on its command line.
    expect(readFileSync(curlArgs, "utf8")).not.toContain(TOKEN);
  }

  it("is the step every checkout waits with", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, matched literally.
    expect(wait?.env).toEqual({ TOKEN: "${{ github.token }}" });
  });

  for (const pipefail of [false, true])
    it(`waits while GitHub refuses the job's token, then lets the checkout try again (${pipefail ? "bash -eo pipefail" : "bash -e"})`, async () => {
      server = await standIn([404, 503, 401]);
      const result = await runWait(server.url, {}, pipefail);
      expect(result.status, result.stderr).toBe(0);
      expect(server.asked).toHaveLength(4);
      expectAskedAsCheckout(server.asked);
      const lines = result.stdout.trim().split("\n");
      expect(lines.map((line) => line.replace(/after \d+s/, "after Ns"))).toEqual([
        "GitHub answered 404 to the job's token after Ns; asking again in 0s",
        "GitHub answered 503 to the job's token after Ns; asking again in 0s",
        "GitHub answered 401 to the job's token after Ns; asking again in 0s",
      ]);
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    });

  it("lets the checkout try again at once when GitHub takes the token, as after a missing commit", async () => {
    server = await standIn([]);
    const result = await runWait(server.url, {});
    expect([result.status, result.stdout, result.stderr]).toEqual([0, "", ""]);
    expect(server.asked).toHaveLength(1);
    expectAskedAsCheckout(server.asked);
  });

  it("leaves the last word to the checkout once its patience is spent", async () => {
    server = await standIn(Array.from({ length: 100 }, () => 404));
    const result = await runWait(server.url, { CHECKOUT_PATIENCE_SECONDS: "0" });
    expect(result.status, result.stderr).toBe(0);
    expect(server.asked).toHaveLength(1);
    expect(result.stdout.trim()).toMatch(
      /^::warning title=GitHub still refuses the job's token::It answered 404 after \d+s; the checkout tries once more\.$/,
    );
  });

  it("waits for a host that does not answer as for a refusal", async () => {
    // A loopback port nothing listens on: every connection is refused.
    const nothing = `http://127.0.0.1:${await claimedPort()}`;
    const result = await runWait(nothing, { CHECKOUT_PATIENCE_SECONDS: "0" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toMatch(
      /^::warning title=GitHub still refuses the job's token::It answered 000 after \d+s; the checkout tries once more\.$/,
    );
    expect(existsSync(curlArgs)).toBe(true);
  });

  /**
   * GitHub's git address taking each request and never answering, so a fetch
   * hangs until something ends it. `asked(n)` settles at the nth request.
   */
  async function silentGitHub() {
    let count = 0;
    const hung = createServer(() => {
      count += 1;
      hung.emit("asked");
    });
    const port = await claimedPort();
    await new Promise<void>((resolve) => hung.listen(port, "127.0.0.1", resolve));
    return {
      url: `http://127.0.0.1:${port}`,
      async asked(n: number) {
        while (count < n) await once(hung, "asked");
      },
      async close() {
        hung.closeAllConnections();
        await new Promise<void>((resolve) => hung.close(() => resolve()));
      },
    };
  }

  const gitEnv = () => ({
    ...hostEnv(),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Repository CI",
    GIT_AUTHOR_EMAIL: "ci@example.com",
    GIT_COMMITTER_NAME: "Repository CI",
    GIT_COMMITTER_EMAIL: "ci@example.com",
  });
  const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

  // The runner ends a step at its time limit by ending the step's own program:
  // run 52406961668 closed with "Terminate orphan process" for its git.
  it("fails over to the next checkout when a fetch hangs and outlives its step", async () => {
    const github = join(folder, "github");
    const project = join(github, REPOSITORY);
    const workspace = join(folder, "work");
    mkdirSync(project, { recursive: true });
    mkdirSync(workspace);
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, env: gitEnv(), encoding: "utf8" }).trim();
    git(project, "init", "--quiet", "-b", "main");
    git(project, "commit", "--quiet", "--allow-empty", "-m", "Version to check");
    const commit = git(project, "rev-parse", "HEAD");
    const steps = docsSite.jobs["build-and-check"].steps;
    const at = steps.findIndex((step) => /\bgit init -q \./.test(step.run ?? ""));
    const checkout = (step: Step | undefined, serverUrl: string) =>
      spawn("bash", ["--noprofile", "--norc", "-e", "-c", step?.run ?? "exit 9"], {
        cwd: workspace,
        env: {
          ...gitEnv(),
          GITHUB_SERVER_URL: serverUrl,
          GITHUB_REPOSITORY: REPOSITORY,
          COMMIT: commit,
          TOKEN,
        },
        stdio: "ignore",
      });
    /** The git processes at work in the job's folder. */
    const left = () =>
      spawnSync("bash", [
        "-c",
        `for pid in $(pgrep '^git' || true); do
          folder="$(readlink "/proc/$pid/cwd" 2> /dev/null || lsof -a -p "$pid" -d cwd -Fn 2> /dev/null | sed -n 's/^n//p')"
          if [ "$folder" = "$1" ]; then echo "$pid"; fi
        done`,
        "left",
        realpathSync(workspace),
      ])
        .stdout.toString()
        .trim();

    const silent = await silentGitHub();
    try {
      const hung = checkout(steps[at], silent.url);
      const stopped = once(hung, "close");
      await silent.asked(1);
      hung.kill("SIGKILL");
      await stopped;
      expect(left()).not.toBe("");

      server = await standIn([]);
      const waited = await runWait(server.url, { GITHUB_WORKSPACE: workspace });
      expect(waited.status, waited.stderr).toBe(0);
      expect(waited.stdout).toMatch(/^Ending git process \d+, which the stopped checkout left/);
      await expect.poll(left, { timeout: 10_000 }).toBe("");

      const again = checkout(steps[at + 2], `file://${github}`);
      const [status] = await once(again, "close");
      expect(status).toBe(0);
      expect(git(workspace, "rev-parse", "HEAD")).toBe(commit);
    } finally {
      await silent.close();
    }
  });

  it("leaves the git of another folder running", async () => {
    const workspace = join(folder, "work");
    // A neighbor whose path starts with the job's own.
    const beside = join(folder, "work-beside");
    const silent = await silentGitHub();
    const fetches = [workspace, beside].map((cwd) => {
      mkdirSync(cwd);
      execFileSync("git", ["init", "--quiet"], { cwd, env: gitEnv() });
      return spawn("git", ["fetch", `${silent.url}/${REPOSITORY}`], {
        cwd,
        env: gitEnv(),
        stdio: "ignore",
      });
    });
    const [own, other] = fetches as [ChildProcess, ChildProcess];
    const ended = once(own, "exit");
    try {
      await silent.asked(2);
      server = await standIn([]);
      const waited = await runWait(server.url, { GITHUB_WORKSPACE: workspace });
      expect(waited.status, waited.stderr).toBe(0);
      await ended;
      expect(running(other)).toBe(true);
    } finally {
      const closed = running(other) ? once(other, "exit") : undefined;
      other.kill();
      await silent.close();
      await closed;
    }
  });
});
