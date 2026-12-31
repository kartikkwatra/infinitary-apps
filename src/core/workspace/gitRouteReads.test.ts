import { afterEach, expect, it, vi } from "vitest";
import { configureBundledGit, configureGitRoute, GIT_KEY_ENV, hostEnv } from "../hostEnv";
import { git } from "./git";
import { HOOKS_OFF } from "./gitHooksOff";

// Integration fence: imports the git runner. Git is stood in for at its
// process boundary, so no child is launched.

const { started } = vi.hoisted(() => ({ started: vi.fn() }));
vi.mock("./gitProcess", () => ({
  runGitProcess: async (_file: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
    started(options.env);
    return "";
  },
}));

const ENDPOINT = "http://127.0.0.1:9";

/**
 * A route whose host lists count their reads: on the Mac each read lists the
 * sign-ins folder, reads the projects table and opens a sign-in file per
 * host, inside every git start on the main thread.
 */
function countedRoute() {
  const reads = { resetHosts: 0, hosts: [] as (readonly string[])[] };
  configureGitRoute({
    endpoint: ENDPOINT,
    helper: "/helper",
    resetHosts: () => {
      reads.resetHosts += 1;
      return ["github.com", "gitlab.com"];
    },
    hosts: (resetHosts) => {
      reads.hosts.push(resetHosts);
      return resetHosts.filter((host) => host === "github.com");
    },
    taskKey: (taskId) => `/keys/${taskId}.key`,
    fetchKey: () => "/keys/fetch.key",
    operationKey: () => ({ file: "/keys/operation.key", done: () => {} }),
  });
  return reads;
}

const ROUTE_SETTINGS = [
  "'core.askPass='",
  "'credential.https://github.com.helper='",
  `'credential.https://github.com.helper=!sh "/helper" refuse '\\''Infinitary does not sign in at this address. Use https://github.com/OWNER/REPO, in lower case and with no user name, and remove any insteadOf rule in the git settings that changes it.'\\'''`,
  "'credential.https://gitlab.com.helper='",
  `'credential.https://gitlab.com.helper=!sh "/helper" refuse '\\''Infinitary has no sign-in for gitlab.com on this computer. Sign in to it in Infinitary, under Settings, Integrations.'\\'''`,
  `'url.${ENDPOINT}/forge/github.com/.insteadOf=https://github.com/'`,
  `'url.${ENDPOINT}/forge/github.com/.insteadOf=http://github.com/'`,
  `'url.${ENDPOINT}/forge/github.com/.insteadOf=https://www.github.com/'`,
  `'url.${ENDPOINT}/forge/github.com/.insteadOf=http://www.github.com/'`,
  `'http.${ENDPOINT}/.proxy='`,
  `'credential.${ENDPOINT}.helper='`,
  `'credential.${ENDPOINT}.helper=!sh "/helper"'`,
];

afterEach(() => {
  configureGitRoute(undefined);
  configureBundledGit(undefined);
  started.mockReset();
  vi.unstubAllGlobals();
});

// #2226: Git LFS on Windows takes /dev/null for a folder in the project and
// writes its hook scripts there. gitLfsHooksOff.integration.test.ts exercises
// real Git LFS; these cases cover all three platform settings on any host.
const HOOKS_PATHS = { win32: "NUL", darwin: "/dev/null", linux: "/dev/null" };

it.each(Object.entries(HOOKS_PATHS))(
  "turns hooks off on %s with that system's own null device",
  async (platform, nowhere) => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
    await git("/repo", ["status"]);
    const [env] = started.mock.calls.at(-1) as [NodeJS.ProcessEnv];
    expect(env.GIT_CONFIG_PARAMETERS).toContain(`'core.hooksPath=${nowhere}'`);
  },
);

it("reads the route's hosts once for each start of the app's own git, which still goes through the route", async () => {
  const reads = countedRoute();
  configureBundledGit({
    dir: "/app/git",
    binary: "/app/git/bin/git",
    env: {},
    shimDir: "/app/bin",
  });
  await git("/repo", ["status"]);
  await git("/repo", ["log", "-1"]);
  expect(reads.resetHosts).toBe(2);
  expect(reads.hosts).toEqual([
    ["github.com", "gitlab.com"],
    ["github.com", "gitlab.com"],
  ]);
  expect(started).toHaveBeenCalledTimes(2);
  const hooksPath = HOOKS_PATHS[process.platform === "win32" ? "win32" : "linux"];
  for (const [env] of started.mock.calls as [NodeJS.ProcessEnv][]) {
    expect(env.GIT_CONFIG_PARAMETERS).toBe(
      [
        "'commit.gpgsign=false'",
        `'core.hooksPath=${hooksPath}'`,
        ...HOOKS_OFF,
        ...ROUTE_SETTINGS,
      ].join(" "),
    );
    expect(env).toMatchObject({
      GIT_TERMINAL_PROMPT: "0",
      CARGO_NET_GIT_FETCH_WITH_CLI: "true",
      GIT_OPTIONAL_LOCKS: "0",
      [GIT_KEY_ENV]: "/keys/fetch.key",
    });
  }
});

it("reads the route at each other child's start, and not at all for a child that names its own git settings", () => {
  const reads = countedRoute();
  expect(hostEnv().GIT_CONFIG_PARAMETERS).toContain(ROUTE_SETTINGS.join(" "));
  expect(hostEnv().GIT_CONFIG_PARAMETERS).toContain(ROUTE_SETTINGS.join(" "));
  expect(reads.resetHosts).toBe(2);

  const own = hostEnv({ GIT_CONFIG_PARAMETERS: "'core.abbrev=12'" });
  expect(own).toMatchObject({
    GIT_CONFIG_PARAMETERS: "'core.abbrev=12'",
    GIT_TERMINAL_PROMPT: "0",
    CARGO_NET_GIT_FETCH_WITH_CLI: "true",
    [GIT_KEY_ENV]: "/keys/fetch.key",
  });
  const none = hostEnv({ GIT_CONFIG_PARAMETERS: undefined });
  expect(none.GIT_CONFIG_PARAMETERS).toBeUndefined();
  expect(none[GIT_KEY_ENV]).toBe("/keys/fetch.key");
  expect(reads.resetHosts).toBe(2);
  expect(reads.hosts).toHaveLength(2);
});
