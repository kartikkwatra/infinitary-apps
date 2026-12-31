import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { cleanGitEnv, type GitHttpHost, startGitHttpHost } from "../helpers/gitHttpHost";
import { scratchDir } from "../helpers/scratchDirs";
import { GITHUB_STUB_KEY, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { reportLine, taskKey } from "./rails";
import {
  CREW_GIT_ROUTE_MARKER,
  CREW_GIT_ROUTE_REPORT,
  crewGitRoute,
} from "./scenarios/crewGitRoute";

/**
 * A crewmate's git reaches github.com only through the app's git endpoint
 * (`docs/forge.md`, "Crew git through the app"; the approved plan's part 1,
 * items 1 and 6): in the running app, a crewmate's shell holds no sign-in,
 * no route to one and no askpass helper, git's credential fill gives it only
 * its own key, and its git still fetches and pushes a branch of its own to
 * the host, which receives the app's sign-in. A push to `main` is refused
 * before the host. A local `git http-backend` stands in for github.com
 * (`INFINITARY_GIT_UPSTREAM_URL`) and the sign-in is made up.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: cleanGitEnv() }).trim();

/** The text between one `== name` heading of the readings and the next. */
function section(readings: string, name: string): string {
  const start = readings.indexOf(`== ${name}\n`);
  expect(start, `the readings have a ${name} section`).toBeGreaterThanOrEqual(0);
  const body = readings.slice(start + `== ${name}\n`.length);
  return body.slice(0, body.indexOf("\n== "));
}

let host: GitHttpHost | undefined;

test.afterEach(async () => {
  await host?.close();
  host = undefined;
});

test("a crewmate's git reaches GitHub through the app, holding only its own key", async () => {
  test.setTimeout(120_000);
  const root = scratchDir("infinitary-crew-git-host-");
  const bare = join(root, "octo", "journey.git");
  const seed = join(root, "seed");
  execFileSync("git", ["init", "-q", "--initial-branch=main", seed], { env: cleanGitEnv() });
  git(
    seed,
    "-c",
    "user.name=Seed",
    "-c",
    "user.email=seed@localhost",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "seed",
  );
  execFileSync("git", ["clone", "-q", "--bare", seed, bare], { env: cleanGitEnv() });
  const mainBefore = git(bare, "rev-parse", "main");

  host = await startGitHttpHost((authorization) => {
    const decoded = Buffer.from((authorization ?? "").replace(/^Basic /, ""), "base64").toString();
    return decoded.endsWith(`:${GITHUB_STUB_KEY}`);
  });
  host.setRoot(root);
  const github = await startGitHubStub();
  const userDataDir = scratchDir("infinitary-crew-git-");
  seedGitHubSignIn(userDataDir);
  const out = join(scratchDir("infinitary-crew-git-out-"), "readings.txt");

  const app = await launchApp({
    withMockProvider: true,
    scenarios: [crewGitRoute(out)],
    userDataDir,
    env: { ...github.env, INFINITARY_GIT_UPSTREAM_URL: host.origin },
  });
  try {
    const input = promptInput(app.page);
    await expect(input).toBeEnabled({ timeout: 30_000 });
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CREW_GIT_ROUTE_MARKER}`);
    await input.press("Enter");
    const key = await taskKey(app.page, CREW_GIT_ROUTE_MARKER);
    await expect(reportLine(app.page, key).filter({ hasText: CREW_GIT_ROUTE_REPORT })).toBeVisible({
      timeout: 60_000,
    });
  } finally {
    await app.close();
    await github.close();
  }

  const readings = readFileSync(out, "utf8");
  // No sign-in, and no route to one, anywhere the shell can read.
  expect(readings).not.toContain(GITHUB_STUB_KEY);
  const env = section(readings, "env");
  expect(env).toMatch(/^GIT_ASKPASS=$/m);
  expect(env).not.toMatch(/^INFINITARY_GIT_SIGNIN_DIR=/m);
  expect(env).toMatch(/^INFINITARY_GIT_KEY=/m);
  const taskKeyText = section(readings, "key").trim();
  expect(taskKeyText).toMatch(/^[0-9a-f]{64}$/);
  // Git sends github.com to the endpoint, and fills only the task's key there.
  expect(section(readings, "routed").trim()).toMatch(
    /^http:\/\/127\.0\.0\.1:\d+\/forge\/github\.com\/octo\/journey\.git$/,
  );
  expect(section(readings, "fill")).toContain(`password=${taskKeyText}`);
  expect(section(readings, "host fill")).not.toContain("password=");
  // The task's git still fetches and pushes its own branch; main is refused.
  expect(section(readings, "ls-remote")).toContain(`${mainBefore}\trefs/heads/main`);
  expect(section(readings, "push own")).toContain("* [new branch]      HEAD -> inf/journey-push");
  expect(section(readings, "push main")).toMatch(
    /\[remote rejected\] [0-9a-f]{40} -> main \(refused: main is the default branch; changes reach it through the merge card\)/,
  );
  expect(git(bare, "rev-parse", "main")).toBe(mainBefore);
  expect(git(bare, "rev-parse", "--verify", "refs/heads/inf/journey-push")).toMatch(
    /^[0-9a-f]{40}$/,
  );
  // The host received the app's sign-in on every request it answered.
  const answered = host.seen.filter((exchange) => exchange.status !== 401);
  expect(answered.length).toBeGreaterThan(0);
  expect(answered.every((exchange) => exchange.url.startsWith("/octo/journey.git/"))).toBe(true);
});
