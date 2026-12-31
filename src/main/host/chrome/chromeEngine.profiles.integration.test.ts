import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, connect as netConnect } from "node:net";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { chromiumTempEnv } from "../../../../tests/helpers/browserChromiumTemp";
import {
  chrome,
  engine,
  engines,
  guarded,
  local,
  NO_CLIPBOARD,
  opening,
  PUBLIC_NAME,
  press,
  serveChromeEngineSite,
  textOf,
  until,
} from "../../../../tests/helpers/chromeEngineSite";
import { writeNodeStandIn } from "../../../../tests/helpers/nodeStandIn";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { type ChromeEngine, ChromeUnavailable, createChromeEngine } from "./chromeEngine";
import type { InstalledBrowserPolicy } from "./chromePolicy";

/**
 * How the task browser's Chrome starts, why one is declined, and what its
 * profiles leave on disk, driven for real as chromeEngine.integration.test.ts
 * drives the engine, and a probe as it is.
 */

// Each case starts its own Chrome (docs/test-cohorts.md budget).
vi.setConfig({ testTimeout: 15_000 });

serveChromeEngineSite();

describe("a computer whose Chrome cannot open the browser", () => {
  it("says Chrome is not installed when the computer has none", async () => {
    const { open } = await opening();
    const dir = scratchDir("chrome-none-");
    const none = createChromeEngine({
      executable: () => undefined,
      platform: process.platform,
      profileDir: join(dir, "profile"),
      downloadsDir: join(dir, "downloads"),
      env: () => process.env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    await expect(none.open(open)).rejects.toMatchObject({ reason: "not-installed" });
  });

  /** A stand-in Chrome that answers its pipe as a Chrome of `product` would, or ends at once. */
  function standIn(dir: string, product: string | undefined): string {
    const path = join(dir, "chrome");
    const answer = product
      ? `const out = require("node:fs").createWriteStream(null, { fd: 4 });
require("node:fs").createReadStream(null, { fd: 3 }).on("data", (chunk) => {
  for (const text of chunk.toString().split("\\0").filter(Boolean)) {
    const { id } = JSON.parse(text);
    out.write(JSON.stringify({ id, result: { product: ${JSON.stringify(product)} } }) + "\\0");
  }
});`
      : "process.exit(3);";
    writeNodeStandIn(path, `${answer}\n`);
    return path;
  }

  it.each([
    ["too-old", "Chrome/120.0.6099.71"],
    ["would-not-start", undefined],
  ] as const)("says %s for a Chrome that answers as %s", async (reason, product) => {
    const { open } = await opening();
    const dir = scratchDir("chrome-stand-in-");
    const executable = standIn(dir, product);
    expect(existsSync(executable)).toBe(true);
    const declined = createChromeEngine({
      executable: () => executable,
      platform: process.platform,
      profileDir: join(dir, "profile"),
      downloadsDir: join(dir, "downloads"),
      env: () => process.env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    const error = await declined.open(open).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(ChromeUnavailable);
    expect(error).toMatchObject({ reason });
  });

  it("stops a Chrome that a failed open was the only use of", async () => {
    const { open } = await opening();
    const dir = scratchDir("chrome-refuses-");
    const executable = join(dir, "chrome");
    const closed = join(dir, "closed");
    // Answers as a current Chrome, refuses to make a browser, and marks Browser.close.
    writeNodeStandIn(
      executable,
      `const fs = require("node:fs");
const out = fs.createWriteStream(null, { fd: 4 });
fs.createReadStream(null, { fd: 3 }).on("data", (chunk) => {
  for (const text of chunk.toString().split("\\0").filter(Boolean)) {
    const { id, method } = JSON.parse(text);
    if (method === "Browser.close") {
      fs.writeFileSync(${JSON.stringify(closed)}, "");
      process.exit(0);
    }
    const answer = method === "Target.createBrowserContext"
      ? { id, error: { code: -32000, message: "no browser here" } }
      : { id, result: method === "Browser.getVersion" ? { product: "Chrome/157.0.0.0" } : {} };
    out.write(JSON.stringify(answer) + "\\0");
  }
});
`,
    );
    const refusing = createChromeEngine({
      executable: () => executable,
      platform: process.platform,
      profileDir: join(dir, "profile"),
      downloadsDir: join(dir, "downloads"),
      env: () => process.env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    await expect(refusing.open(open)).rejects.toMatchObject({ reason: "would-not-start" });
    await until(() => existsSync(closed));
  });
});

/**
 * Under the managed key disableBuiltInBrowserEngine each browser is its own
 * Chrome in a fresh profile on disk, removed when it closes, and the
 * browser's own managed policy decides whether it may open at all
 * (docs/task-browser.md, "Installed browser engines"; INF-10824's goal and
 * the captain's profile-per-browser answer).
 */
describe.skipIf(!chrome)("one browser's own Chrome under the managed key", () => {
  /** A fresh-profile engine as the host makes one, with a stand-in for the browser's own policy. */
  function freshEngine(
    policy: InstalledBrowserPolicy = { debugging: true, extensions: [] },
    extensionsMs?: number,
    executable: string | undefined = chrome,
  ): { made: ChromeEngine; profileDir: string; downloadsDir: string; stopped: Promise<void> } {
    const dir = scratchDir("chrome-fresh-");
    const profileDir = join(dir, "profile");
    let stop: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
    });
    const made = createChromeEngine({
      kept: true,
      fresh: { stopped: () => stop() },
      policy: async () => policy,
      ...(extensionsMs === undefined ? {} : { extensionsMs }),
      executable: () => executable,
      platform: process.platform,
      profileDir,
      downloadsDir: join(dir, "downloads"),
      env: () => process.env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    engines.push(made);
    return { made, profileDir, downloadsDir: join(dir, "downloads"), stopped };
  }

  it("opens in a fresh profile of its own and removes it once the browser closes", async () => {
    const { open } = await opening();
    const { made, profileDir, stopped } = freshEngine();
    const page = await made.open({ ...open, installedOnly: true });
    expect(page.engine?.kind).toBe("chrome");
    await page.load(local("/"));
    expect(await textOf(page, "Sign up")).toBeDefined();
    expect(existsSync(join(profileDir, "Default"))).toBe(true);
    page.close();
    await stopped;
    expect(existsSync(profileDir)).toBe(false);
  });

  // It shows the file arrives under the key, never which of Chrome's download
  // paths carried it: the hosted DownloadRestrictions case proves that.
  it("saves a download where the core says under the managed key", async () => {
    const downloads = scratchDir("chrome-downloads-");
    const { open, recorded } = await opening({ downloads });
    const { made } = freshEngine();
    const page = await made.open({ ...open, installedOnly: true });
    await page.load(local("/download"));
    await press(page, "Get", "link");
    const outcome = await until(() => recorded.downloads[0]);
    expect(outcome.state).toBe("completed");
    expect(readFileSync(join(downloads, "receipt.txt"), "utf8")).toBe("a receipt");
    page.close();
  });

  it("refuses before Chrome starts when the browser's own policy turns remote debugging off", async () => {
    const { open } = await opening();
    const { made, profileDir } = freshEngine({ debugging: false, extensions: [] });
    await expect(made.open({ ...open, installedOnly: true })).rejects.toMatchObject({
      reason: "debugging-off",
    });
    expect(existsSync(profileDir)).toBe(false);
  });

  it("refuses naming a force-installed extension that never starts, and removes the profile", async () => {
    const missing = "abcdefghijklmnopabcdefghijklmnop";
    const { open } = await opening();
    const { made, profileDir, stopped } = freshEngine(
      { debugging: true, extensions: [missing] },
      1_000,
    );
    await expect(made.open({ ...open, installedOnly: true })).rejects.toMatchObject({
      reason: "extension-missing",
      extension: missing,
    });
    await stopped;
    expect(existsSync(profileDir)).toBe(false);
  });

  // INF-10824's review, F4: a Chrome that fails at its start never reaches
  // its stop, yet docs/task-browser.md says its folder goes once it exits.
  it("removes the profile and tells its owner when Chrome ends at its start", async () => {
    const dir = scratchDir("chrome-ends-at-start-");
    const ends = join(dir, "ends-at-start");
    writeFileSync(ends, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    const { open } = await opening();
    const { made, profileDir, downloadsDir, stopped } = freshEngine(undefined, undefined, ends);
    await expect(made.open({ ...open, installedOnly: true })).rejects.toMatchObject({
      reason: "would-not-start",
    });
    await stopped;
    expect(existsSync(profileDir)).toBe(false);
    expect(existsSync(downloadsDir)).toBe(false);
  });

  // INF-10824's review, F3: the kept profile's Chrome outlives a missed
  // extension wait, so the next open waits again instead of refusing at once.
  it("waits again in the kept profile once an extension that missed its wait installs", async () => {
    const missing = "abcdefghijklmnopabcdefghijklmnop";
    const dir = scratchDir("chrome-kept-wait-");
    const profileDir = join(dir, "profile");
    const made = createChromeEngine({
      kept: true,
      policy: async () => ({ debugging: true, extensions: [missing] }),
      extensionsMs: 1_000,
      executable: () => chrome,
      platform: process.platform,
      profileDir,
      downloadsDir: join(dir, "downloads"),
      env: () => process.env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    engines.push(made);
    const { open } = await opening();
    await expect(made.open({ ...open, kept: true, installedOnly: true })).rejects.toMatchObject({
      reason: "extension-missing",
    });
    // Where an installed extension with no target of its own is found.
    mkdirSync(join(profileDir, "Default", "Extensions", missing), { recursive: true });
    const page = await made.open({ ...open, kept: true, installedOnly: true });
    expect(page.engine?.kind).toBe("chrome");
    page.close();
  });
});

/**
 * How Chrome signs in to its connection guard as it opens (outside issue
 * #2235; docs/task-browser.md, "Installed browser engines"). Chrome's own
 * sign-in preferences, written in a scratch profile, stand in for an
 * organization's policy, which would change the computer for every Chrome on
 * it: installedBrowserPolicy.integration.test.ts writes a real one on a
 * throwaway machine.
 */
describe.skipIf(!chrome)("Chrome's sign-in to its connection guard", () => {
  const PROFILES = [
    ["an empty context", undefined],
    ["the kept profile", { kept: true }],
  ] as const;

  function engineAllowing(auth: Record<string, unknown>, kept?: { kept: true }): ChromeEngine {
    const dir = scratchDir("chrome-sign-in-");
    mkdirSync(join(dir, "profile"));
    writeFileSync(join(dir, "profile", "Local State"), JSON.stringify({ auth }));
    return engine(dir, kept);
  }

  it.each(PROFILES)("opens pages with Basic over plain http off, in %s", async (_name, kept) => {
    const { open } = await opening();
    const page = await engineAllowing({ basic_over_http_enabled: false }, kept).open({
      ...open,
      ...kept,
    });
    // A backslash is one Chrome escapes in its answer's address.
    expect(await page.load(local("/facts?q=a\\b"))).toMatchObject({ ok: true });
    guarded.length = 0;
    // The stand-in site speaks no TLS, so only the guard's own tunnel can be seen.
    await page.load(`https://${PUBLIC_NAME}/`);
    expect(guarded.length).toBeGreaterThan(0);
    page.close();
  });

  it.each(PROFILES)(
    "declines a Chrome that answers no sign-in the guard offers, in %s",
    async (_name, kept) => {
      const { open } = await opening();
      await expect(
        engineAllowing({ schemes: "ntlm,negotiate" }, kept).open({ ...open, ...kept }),
      ).rejects.toMatchObject({ reason: "sign-in-off" });
    },
  );

  // Careful review of #2235's fix: the kept profile's Chrome runs until the
  // app quits only once a browser opened in it.
  it("stops a kept profile's Chrome that it declined", async () => {
    const dir = scratchDir("chrome-declined-");
    mkdirSync(join(dir, "profile"));
    writeFileSync(
      join(dir, "profile", "Local State"),
      JSON.stringify({ auth: { schemes: "ntlm,negotiate" } }),
    );
    const { open } = await opening();
    await expect(engine(dir, { kept: true }).open({ ...open, kept: true })).rejects.toMatchObject({
      reason: "sign-in-off",
    });
    // The lock a running Chrome holds on its profile, a dangling link outside Windows.
    const lock = process.platform === "win32" ? "lockfile" : "SingletonLock";
    await until(() => !readdirSync(join(dir, "profile")).includes(lock));
  });

  // Careful review of #2235's fix: a policy that sets Chrome's proxy wins over
  // the guard it is started with. A later --proxy-server stands in for the
  // policy, which installedBrowserPolicy.integration.test.ts writes for real.
  it.skipIf(process.platform === "win32")(
    "declines a Chrome that another proxy serves, and never gives that proxy the guard's sign-in",
    async () => {
      const asked: (string | undefined)[] = [];
      const lost: string[] = [];
      const company = createServer().on("connect", (request, socket) => {
        // Node leaves a CONNECT's socket with no error listener, and an error
        // nothing hears fails the whole run after every case passed.
        socket.on("error", (error: NodeJS.ErrnoException) =>
          lost.push(`${request.url} ${error.code}`),
        );
        asked.push(request.headers["proxy-authorization"]);
        socket.end(
          'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="company"\r\nContent-Length: 0\r\n\r\n',
        );
      });
      await new Promise<void>((resolve) => company.listen(0, "127.0.0.1", resolve));
      try {
        const { port } = company.address() as AddressInfo;
        const dir = scratchDir("chrome-company-proxy-");
        const proxied = join(dir, "chrome");
        writeFileSync(
          proxied,
          `#!/bin/sh\nexec "${chrome}" "$@" --proxy-server=127.0.0.1:${port}\n`,
          { mode: 0o755 },
        );
        const made = createChromeEngine({
          kept: true,
          executable: () => proxied,
          platform: process.platform,
          profileDir: join(dir, "profile"),
          downloadsDir: join(dir, "downloads"),
          env: chromiumTempEnv,
          clipboard: NO_CLIPBOARD,
          log: () => undefined,
        });
        engines.push(made);
        const { open } = await opening();
        await expect(made.open({ ...open, kept: true })).rejects.toMatchObject({
          reason: "guard-bypassed",
        });
        expect(asked.length).toBeGreaterThan(0);
        expect(asked.filter((signIn) => signIn !== undefined)).toEqual([]);
        // INF-23306: Chrome now and then resets a connection it makes for
        // itself as it starts, which failed a run of the checks. Only some
        // starts do, so one is reset here, answered first so that Node has let
        // go of it. The wait names an address Chrome never asks for: one of
        // Chrome's own resets would end it, and close the proxy, too soon.
        const address = `${PUBLIC_NAME}:443`;
        const reset = netConnect(port, "127.0.0.1");
        reset.once("data", () => reset.resetAndDestroy());
        reset.write(`CONNECT ${address} HTTP/1.1\r\nHost: ${address}\r\n\r\n`);
        await vi.waitFor(() => expect(lost).toContain(`${address} ECONNRESET`), { timeout: 5_000 });
      } finally {
        company.close();
      }
    },
  );

  // Outside issue #2334: a kept site's service worker answered the browser's
  // first page, and a worker's request answers no sign-in challenge.
  it("loads a first page a kept site's service worker answers", async () => {
    const dir = scratchDir("chrome-worker-");
    const before = engine(dir, { kept: true });
    const first = await opening();
    const page = await before.open({ ...first.open, kept: true });
    await page.load(local("/worker-answers"));
    await until(() => textOf(page, "the worker answers"));
    await before.stop();
    const { open } = await opening();
    const again = await engine(dir, { kept: true }).open({ ...open, kept: true });
    expect(await again.load(local("/worker-answers"))).toMatchObject({ ok: true });
  });
});

/**
 * Where Chrome keeps a profile's disk cache (docs/task-browser.md, "Installed
 * browser engines"; INF-16035): inside the profile folder. For a profile under
 * the app data folder, as the app's are on a Mac and on Linux, Chrome would
 * otherwise keep it in the cache folder, which the files command does not
 * refuse and a fresh profile's stop left behind. Each profile sits under a
 * scratch home's app data folder: Chrome takes its home from
 * CFFIXED_USER_HOME on a Mac and its folders from XDG_CONFIG_HOME and
 * XDG_CACHE_HOME on Linux.
 */
describe.skipIf(!chrome)("the disk cache of a profile under the app data folder", () => {
  /** How long the clean-ups have to end: each takes under a second where a processor is free. */
  const CLEANUPS_END_MS = 15_000;
  const homes: string[] = [];

  /** The clean-ups that Chromes given one of the homes started and that still run, by number. */
  function cleanupsInHomes(): number[] {
    const { status, stdout } = spawnSync("/bin/ps", ["-axwwE", "-o", "pid=,command="], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    // The listing holds every program's environment, so no message carries any of it.
    if (status !== 0) throw new Error("ps could not list the programs running");
    return stdout
      .split("\n")
      .filter(
        (line) =>
          line.includes(" --type=code-sign-clone-cleanup ") &&
          homes.some((home) => line.includes(`CFFIXED_USER_HOME=${home}`)),
      )
      .map((line) => Number.parseInt(line, 10));
  }

  // INF-18895: a Mac's Chrome starts a clean-up as it exits, to delete the copy
  // of its app it ran beside. It outlives Chrome and is told no profile folder,
  // so it makes Chrome's default one in its home, which brought back a scratch
  // home already removed. Chrome starts it before its own exit, so it is listed
  // by the time every engine stopped. Nothing else of Chrome's is waited for:
  // what a killed Chrome leaves on a busy Mac can run for minutes, and makes
  // nothing in the home.
  afterAll(async () => {
    if (process.platform !== "darwin") return;
    await vi.waitFor(() => expect(cleanupsInHomes()).toEqual([]), {
      timeout: CLEANUPS_END_MS - 1_000,
      interval: 100,
    });
  }, CLEANUPS_END_MS);

  function underAppData(): { env: () => NodeJS.ProcessEnv; data: string; caches: string } {
    const mac = process.platform === "darwin";
    // Chrome reads a Mac profile by its real path, `/private/var/...` under the
    // temporary folder, and CoreFoundation's home as `/var/...`, so there the
    // two never match and Chrome keeps the cache inside the profile unasked.
    // The data volume's own path for the same folder reads the same to both.
    const home = mac
      ? join("/System/Volumes/Data", realpathSync(scratchDir("chrome-home-")))
      : scratchDir("chrome-home-");
    homes.push(home);
    return {
      env: () => ({
        ...chromiumTempEnv(),
        CFFIXED_USER_HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        XDG_CACHE_HOME: join(home, ".cache"),
      }),
      data: join(home, ...(mac ? ["Library", "Application Support"] : [".config"]), "infinitary"),
      caches: join(home, ...(mac ? ["Library", "Caches"] : [".cache"]), "infinitary"),
    };
  }

  /** Every file under a folder, none when it is not there: Chrome leaves empty folders behind. */
  function filesUnder(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
  }

  it("keeps the kept profile's cache inside its folder", async () => {
    const { env, data, caches } = underAppData();
    const profileDir = join(data, "task-browser-chrome-kept");
    const kept = createChromeEngine({
      kept: true,
      executable: () => chrome,
      platform: process.platform,
      profileDir,
      downloadsDir: join(data, "downloads"),
      env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    engines.push(kept);
    const { open } = await opening();
    const page = await kept.open(open);
    await page.load(local("/kept-an-hour"));
    expect(await until(() => textOf(page, "your account"))).toBe("your account");
    page.close();
    // Chrome writes what is left of its cache as it exits.
    await kept.stop();
    expect(filesUnder(join(profileDir, "Default", "Cache", "Cache_Data"))).not.toEqual([]);
    expect(filesUnder(caches)).toEqual([]);
  });

  it("leaves nothing of a fresh profile's cache once its browser closes", async () => {
    const { env, data, caches } = underAppData();
    const profileDir = join(data, "task-browser-profiles", "chrome-1");
    let stop: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
    });
    const fresh = createChromeEngine({
      kept: true,
      fresh: { stopped: () => stop() },
      policy: async () => ({ debugging: true, extensions: [] }),
      executable: () => chrome,
      platform: process.platform,
      profileDir,
      downloadsDir: join(data, "downloads"),
      env,
      clipboard: NO_CLIPBOARD,
      log: () => undefined,
    });
    engines.push(fresh);
    const { open } = await opening();
    const page = await fresh.open({ ...open, installedOnly: true });
    await page.load(local("/kept-an-hour"));
    expect(await until(() => textOf(page, "your account"))).toBe("your account");
    page.close();
    await stopped;
    expect(existsSync(profileDir)).toBe(false);
    expect(existsSync(join(caches, "task-browser-profiles", "chrome-1"))).toBe(false);
    expect(filesUnder(caches)).toEqual([]);
  });
});
