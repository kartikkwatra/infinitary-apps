import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer as createHttps } from "node:https";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { join } from "node:path";
import { plainProblem } from "@shared/plainProblem";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { type GitRouteHandle, openGitRoute } from "./forge/gitEndpoint/openGitRoute";
import { GIT_KEY_ENV, hostEnv, withTaskGitKey, withTaskShell } from "./hostEnv";
import { startFailureReason } from "./orchestrator/startSettle";
import { fetchFailure } from "./workspace/fetchFailure";
import { git as appGit, gitFailure } from "./workspace/git";

/**
 * Outside issue #3221: git a crewmate started opened the desktop's password
 * window. The rule (docs/forge.md, "Crew git through the app"): git the app
 * starts never runs a desktop password helper, however the desktop or the
 * person's settings name one; an address of a signed-in host reaches it with
 * the app's sign-in alone, or is refused with the address that passes.
 *
 * Real git, for every spelling of github.com below and every set of places a
 * helper can be named. No network: a proxy on loopback, as a person's git
 * settings can name one, takes each connection to a stand-in GitHub.
 */

const HELPER = join(__dirname, "../../resources/git-credential-infinitary");
const APP_SIGN_IN = "gho_made_up_app_sign_in";
const LOGIN = "octo";

const HELPER_PLACES = ["GIT_ASKPASS", "SSH_ASKPASS", "core.askPass"] as const;
/** Every set of those places, the empty one included. */
const PLACES = Array.from({ length: 2 ** HELPER_PLACES.length }, (_, bits) =>
  HELPER_PLACES.filter((_place, at) => bits & (1 << at)),
);

/** Whether the app signs in at each spelling; every other one is refused in words. */
const SPELLINGS: Record<string, boolean> = {
  "https://github.com/": true,
  "http://github.com/": true,
  "https://www.github.com/": true,
  "http://www.github.com/": true,
  "https://GitHub.com/": false,
  "http://GitHub.com/": false,
  "https://octo@github.com/": true,
  "http://octo@github.com/": false,
  "https://octo@www.github.com/": false,
  "http://octo@www.github.com/": false,
  "https://octo@GitHub.com/": false,
  "http://octo@GitHub.com/": false,
  "https://someone@github.com/": false,
  "http://someone@github.com/": false,
  "https://someone@www.github.com/": false,
  "http://someone@www.github.com/": false,
  "https://someone@GitHub.com/": false,
  "http://someone@GitHub.com/": false,
};

let work: string;
let askpass: string;
let proxy: string;
let route: GitRouteHandle | undefined;
let stop = () => {};
/** The passwords the stand-in GitHub was sent, by the repository asked for. */
const sent = new Map<string, string[]>();

beforeAll(async () => {
  work = scratchDir("infinitary-password-window-");
  askpass = join(work, "askpass").replaceAll("\\", "/");
  writeFileSync(askpass, '#!/bin/sh\necho "$1" >> "$ASKED"\necho typed-by-a-person\n', {
    mode: 0o755,
  });
  const [key, cert] = [join(work, "key.pem"), join(work, "cert.pem")];
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert]
      .concat(["-days", "1", "-subj", "/CN=github.com"])
      .concat(["-addext", "subjectAltName=DNS:github.com,DNS:www.github.com,IP:127.0.0.1"]),
    { stdio: "ignore" },
  );
  const tls = { key: readFileSync(key), cert: readFileSync(cert, "utf8") };
  const listen = (server: ReturnType<typeof createHttp>) =>
    new Promise<number>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
    );
  // GitHub as an address reaches it: www moves to github.com, and a private
  // repository asks for a sign-in. It takes none, so git stops at its answer.
  const github = createHttps(tls, (request, response) => {
    if (request.headers.host?.toLowerCase().startsWith("www.")) {
      response.writeHead(301, { location: `https://github.com${request.url}` }).end();
      return;
    }
    const authorization = request.headers.authorization;
    const repository = request.url?.split("/")[2]?.replace(/\.git$/, "") ?? "";
    const said = Buffer.from((authorization ?? "").replace(/^Basic /, ""), "base64").toString();
    // Git first sends a user name in the address by itself, with an empty password.
    const password = said.slice(said.indexOf(":") + 1);
    if (password) sent.set(repository, [...(sent.get(repository) ?? []), password]);
    response.writeHead(401, { "WWW-Authenticate": 'Basic realm="GitHub"' }).end();
  });
  const githubPort = await listen(github as unknown as ReturnType<typeof createHttp>);
  const through = createHttp((request, response) => {
    response.writeHead(301, { location: String(request.url).replace(/^http:/, "https:") }).end();
  });
  through.on("connect", (_request, socket, head) => {
    const onward = connect(githubPort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 OK\r\n\r\n");
      onward.write(head);
      onward.pipe(socket).pipe(onward);
    });
    onward.on("error", () => socket.destroy());
    socket.on("error", () => onward.destroy());
  });
  proxy = `http://127.0.0.1:${await listen(through)}`;
  stop = () => {
    for (const server of [github, through]) {
      server.close();
      server.closeAllConnections();
    }
  };
  upstream = { origin: `https://127.0.0.1:${githubPort}`, ca: tls.cert };
});
let upstream: { origin: string; ca: string };

afterAll(() => stop());
afterEach(() => {
  route?.close();
  route = undefined;
  sent.clear();
  vi.unstubAllEnvs();
});

function openRoute(signedIn: boolean) {
  return openGitRoute({
    dir: scratchDir("infinitary-password-window-route-"),
    helper: HELPER,
    packaged: true,
    signIns: {
      gitSignIn: async () => ({ user: "x-access-token", token: APP_SIGN_IN }),
      routedGitHosts: (hosts = []) => (signedIn ? [...hosts] : []),
      loginsOn: () => (signedIn ? [LOGIN] : []),
      noteGit: () => {},
      rejected: () => {},
      keyServing: ({ host }) => host,
      keyOn: (host) => host,
    },
    resetHosts: () => ["github.com"],
    upstream: () => upstream,
  });
}

let runs = 0;
/**
 * One `git ls-remote` on a desktop that names its helper in `places`: from a
 * crewmate's shell, from one whose key file is gone, or the app's own.
 */
function lsRemote(
  spelling: string,
  places: readonly string[],
  settings = "",
  from: "shell" | "shell without its key" | "app" = "shell",
) {
  const repository = `r${++runs}`;
  const asked = join(work, `${repository}.asked`);
  const config = join(work, `${repository}.gitconfig`);
  writeFileSync(
    config,
    `[http]\n\tproxy = ${proxy}\n\tsslVerify = false\n${settings}${
      places.includes("core.askPass") ? `[core]\n\taskPass = ${askpass}\n` : ""
    }`,
  );
  for (const name of ["GIT_ASKPASS", "SSH_ASKPASS"])
    vi.stubEnv(name, places.includes(name) ? askpass : undefined);
  const own = { HOME: work, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", ASKED: asked };
  const env = withTaskShell(hostEnv(own), withTaskGitKey(undefined, "task-1"));
  if (from === "shell without its key") env[GIT_KEY_ENV] = join(work, "no-such.key");
  const args = ["ls-remote", `${spelling}acme/${repository}.git`];
  const read = (error: unknown, stderr: string) => ({
    failed: error !== null,
    stderr,
    asked: existsSync(asked) ? readFileSync(asked, "utf8") : "",
    sent: sent.get(repository) ?? [],
  });
  if (from === "app")
    return appGit(work, args, { env: own }).then(
      () => read(null, ""),
      (caught) => read(caught, String((caught as { stderr?: unknown }).stderr)),
    );
  return new Promise<ReturnType<typeof read>>((resolve) => {
    const child = execFile(
      "git",
      args,
      { cwd: work, env, timeout: 30_000 },
      (error, _out, stderr) => resolve(read(error, stderr)),
    );
    child.stdin?.end();
  });
}

const CASES = Object.entries(SPELLINGS).flatMap(([spelling, routed]) =>
  PLACES.map((places) => ({ spelling, routed, places })),
);

/** Runs every case, eight at a time, and names each one with its reading. */
async function readings<T>(read: (at: (typeof CASES)[number]) => Promise<T>) {
  const found: Record<string, T> = {};
  const left = [...CASES];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let at = left.shift(); at; at = left.shift())
        found[`${at.spelling} with ${at.places.join(" and ") || "no helper"}`] = await read(at);
    }),
  );
  return found;
}

const expected = <T>(value: (at: (typeof CASES)[number]) => T) =>
  Object.fromEntries(
    CASES.map((at) => [`${at.spelling} with ${at.places.join(" and ") || "no helper"}`, value(at)]),
  );

describe("git started by the app opens no password window", () => {
  // Integration budget (docs/test-cohorts.md): 144 gits, eight at a time.
  const TIMEOUT_MS = 60_000;

  it(
    "signs in through the app or names the address that passes, for every spelling of a signed-in host",
    async () => {
      expect(CASES).toHaveLength(144);
      route = await openRoute(true);
      const found = await readings(async ({ spelling, places }) => {
        const { failed, stderr, asked, sent } = await lsRemote(spelling, places);
        return {
          failed,
          asked,
          sent: [...new Set(sent)],
          toldWhere: stderr.includes("Use https://github.com/OWNER/REPO"),
        };
      });
      expect(found).toEqual(
        expected(({ routed }) => ({
          failed: true,
          asked: "",
          sent: routed ? [APP_SIGN_IN] : [],
          toldWhere: !routed,
        })),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "names the app's own sign-in, for every spelling of a host with none",
    async () => {
      route = await openRoute(false);
      const found = await readings(async ({ spelling, places }) => {
        const { failed, stderr, asked, sent } = await lsRemote(spelling, places);
        return {
          failed,
          asked,
          sent,
          toldWhere: stderr.includes(
            "Infinitary has no sign-in for github.com on this computer. Sign in to it in Infinitary, under Settings, Integrations.",
          ),
        };
      });
      expect(found).toEqual(
        expected(() => ({ failed: true, asked: "", sent: [], toldWhere: true })),
      );
    },
    TIMEOUT_MS,
  );

  it("says what to change when the person's git settings add a user name to a plain address", async () => {
    route = await openRoute(true);
    const { stderr, asked, sent } = await lsRemote(
      "https://github.com/",
      ["SSH_ASKPASS"],
      '[url "https://octo@github.com/"]\n\tinsteadOf = https://github.com/\n',
    );
    expect({ asked, sent }).toEqual({ asked: "", sent: [] });
    expect(stderr).toContain("remove any insteadOf rule in the git settings that changes it");
  });

  it("asks nobody for a shell whose key is gone, or for a host the app does not sign in to", async () => {
    route = await openRoute(true);
    const lost = await lsRemote("https://github.com/", HELPER_PLACES, "", "shell without its key");
    expect(lost).toMatchObject({ failed: true, asked: "", sent: [] });
    expect(lost.stderr).toContain("could not read Username for 'http://127.0.0.1:");
    const other = await lsRemote("https://octo@gist.github.com/", HELPER_PLACES);
    expect(other).toMatchObject({ failed: true, asked: "", sent: [] });
    expect(other.stderr).toContain("could not read Password for 'https://octo@gist.github.com'");
  });

  it("asks nobody for the app's own git, which is told the address that passes", async () => {
    route = await openRoute(true);
    const own = await lsRemote("https://someone@github.com/", HELPER_PLACES, "", "app");
    expect(own).toMatchObject({ failed: true, asked: "", sent: [] });
    // What the app keeps of that failure, for Activity, a folder's notice and a start that failed.
    const caught = Object.assign(new Error(`Command failed: git fetch origin\n${own.stderr}`), {
      code: 128,
      stderr: own.stderr,
    });
    const said =
      /^Infinitary does not sign in at this address\. Use https:\/\/github\.com\/OWNER\/REPO, .+ changes it\.$/;
    expect(gitFailure(caught)).toMatch(said);
    expect(fetchFailure(caught).said).toMatch(said);
    expect(startFailureReason(caught)).toMatch(said);
    expect(plainProblem(gitFailure(caught))).toContain("use https://github.com/OWNER/REPO");
  });

  // Git for Windows' shell can drop a variable that is set to nothing.
  it("runs no helper where the shell drops the empty variables", async () => {
    route = await openRoute(false);
    const asked = join(work, "dropped.asked");
    const config = join(work, "dropped.gitconfig");
    writeFileSync(
      config,
      `[http]\n\tproxy = ${proxy}\n\tsslVerify = false\n[core]\n\taskPass = ${askpass}\n`,
    );
    const env = hostEnv({ GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", ASKED: asked });
    for (const [name, value] of Object.entries(env)) if (value === "") delete env[name];
    const stderr = await new Promise<string>((resolve) => {
      execFile(
        "git",
        ["ls-remote", "https://someone@github.com/acme/r.git"],
        { cwd: work, env: { ...env, SSH_ASKPASS: askpass }, timeout: 30_000 },
        (_error, _stdout, said) => resolve(said),
      );
    });
    expect(stderr).toContain("could not read Password for 'https://someone@github.com'");
    expect(existsSync(asked)).toBe(false);
  });
});
