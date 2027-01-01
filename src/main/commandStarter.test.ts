import { readdirSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { takeUpCarriedProxy } from "../core/helper/carriedProxy";
import { type CommandStarter, commandStarter, moveLoginToCommand } from "./commandStarter";
import type { WorkContext } from "./workContext";

// Node throws from userInfo() for an account with no user record; `noRecord` stands that account in.
// `home` stands in the account's own home, so a start writes nothing in this one's.
const account = vi.hoisted(() => ({ noRecord: false, home: null as string | null }));
vi.mock("node:os", async (actual) => {
  const os = await actual<typeof import("node:os")>();
  const userInfo = ((...args: Parameters<typeof os.userInfo>) => {
    if (account.noRecord) throw new Error("ENOENT: no such file or directory, uv_os_get_passwd");
    const record = os.userInfo(...args);
    return account.home ? { ...record, homedir: account.home } : record;
  }) as typeof os.userInfo;
  return { ...os, default: { ...os, userInfo }, userInfo };
});

/**
 * Which windows start the command (docs/run.md, "The window starts it"). The
 * captain's answer on the review of INF-1352's piece 7: a development run
 * starts the program only with INFINITARY_WINDOW_STARTS_RUN=1, as isolated
 * runs already do, so `pnpm dev` never loads a real agent that later windows
 * from any working copy would join. launchctl is a stand-in.
 */

function starterFor({
  dataDir = scratchDir("infinitary-command-starter-"),
  asked = [],
  ...how
}: {
  packaged: boolean;
  isolated: boolean;
  dataDir?: string;
  asked?: string[];
}) {
  const work = {
    personLauncher: {
      executable: "/Applications/Infinitary.app/Contents/MacOS/Infinitary",
      args: [],
    },
    serviceManager: {
      launchctl: async (args: readonly string[]) => {
        asked.push(args.join(" "));
        return { ok: true, output: "" };
      },
    },
    backgroundEnv: {},
  } as unknown as WorkContext;
  return commandStarter({
    work,
    flavor: "dev",
    dataDir,
    switched: false,
    ...how,
  });
}

describe("which window starts the command", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    account.noRecord = false;
  });

  it("starts none from a development run unless it asks to, isolated or not", () => {
    vi.stubEnv("INFINITARY_WINDOW_STARTS_RUN", "");
    expect(starterFor({ packaged: false, isolated: false })).toBeNull();
    expect(starterFor({ packaged: false, isolated: true })).toBeNull();
    vi.stubEnv("INFINITARY_WINDOW_STARTS_RUN", "1");
    expect(starterFor({ packaged: false, isolated: false })).not.toBeNull();
    expect(starterFor({ packaged: false, isolated: true })).not.toBeNull();
  });

  it("starts one from an installed app, never for isolated data, whatever the setting", () => {
    vi.stubEnv("INFINITARY_WINDOW_STARTS_RUN", "1");
    expect(starterFor({ packaged: true, isolated: true })).toBeNull();
    vi.stubEnv("INFINITARY_WINDOW_STARTS_RUN", "");
    expect(starterFor({ packaged: true, isolated: false })).not.toBeNull();
  });

  // The merge queue's Mac startup check (scripts/check-user-data-dir.sh) found it: an installed app
  // whose home is pinned to another folder started a run with the account's own home, which opened
  // another data folder, and the window waited on it forever.
  it("starts none from an installed app whose home is not the account's own", () => {
    vi.stubEnv("INFINITARY_WINDOW_STARTS_RUN", "");
    vi.stubEnv("CFFIXED_USER_HOME", scratchDir("infinitary-command-starter-home-"));
    expect(starterFor({ packaged: true, isolated: false })).toBeNull();
    vi.stubEnv("CFFIXED_USER_HOME", "");
    vi.stubEnv("HOME", scratchDir("infinitary-command-starter-home-"));
    expect(starterFor({ packaged: true, isolated: false })).toBeNull();
  });

  // The review of the queue repair: a container started with an arbitrary user id has no user
  // record, and the window must still open, running its own first mate.
  it("starts none from an installed app whose account has no user record", () => {
    vi.stubEnv("INFINITARY_WINDOW_STARTS_RUN", "");
    vi.stubEnv("CFFIXED_USER_HOME", "");
    // The account's own home, so only the failed lookup can make the window keep its first mate.
    vi.stubEnv("HOME", userInfo().homedir);
    account.noRecord = true;
    expect(starterFor({ packaged: true, isolated: false })).toBeNull();
  });
});

// infinitary-labs/infinitary-apps#2149: an installed app opened with a proxy in its environment started a
// program that had none, so nothing the first mate or a crewmate ran could reach the network.
describe("the proxy an installed app was opened with", () => {
  const ADDRESS = "http://dev:s3cret@proxy.example.com:8080";
  const PROXY_NAMES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY"];

  /** Opens an installed app with `proxy` in its environment, and starts the command on `dataDir`. */
  async function opened(dataDir: string, proxy: Record<string, string>) {
    for (const name of PROXY_NAMES.flatMap((name) => [name, name.toLowerCase()]))
      vi.stubEnv(name, proxy[name]);
    account.home = scratchDir("infinitary-command-starter-home-");
    vi.stubEnv("CFFIXED_USER_HOME", "");
    vi.stubEnv("HOME", account.home);
    const asked: string[] = [];
    const starter = starterFor({ packaged: true, isolated: false, dataDir, asked });
    await starter?.start();
    return { starter, asked };
  }

  const program = async (dataDir: string) => {
    const env = { PATH: "/usr/bin" };
    await takeUpCarriedProxy(dataDir, env, "linux");
    return env;
  };

  afterEach(() => {
    vi.unstubAllEnvs();
    account.home = null;
  });

  it("reaches the program its service manager starts, and only the owner's own file holds it", async () => {
    const dataDir = scratchDir("infinitary-command-starter-");
    const { asked } = await opened(dataDir, { HTTPS_PROXY: ADDRESS, NO_PROXY: "git.example.com" });
    expect(await program(dataDir)).toEqual({
      PATH: "/usr/bin",
      HTTPS_PROXY: ADDRESS,
      NO_PROXY: "git.example.com,127.0.0.1,localhost,::1",
    });
    // What the service manager was asked and given, which other programs can read back from it.
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.join("\n")).not.toContain("s3cret");
    const holding = readdirSync(dataDir, { recursive: true, encoding: "utf8" })
      .map((name) => join(dataDir, name))
      .filter((file) => statSync(file).isFile() && readFileSync(file, "latin1").includes("s3cret"));
    expect(holding).toHaveLength(1);
  });

  it("is let go by the next start without one, but kept by the first start after an update", async () => {
    const dataDir = scratchDir("infinitary-command-starter-");
    const { starter } = await opened(dataDir, { HTTPS_PROXY: ADDRESS });
    await starter?.stop({ forget: false, replacing: true });
    await opened(dataDir, {});
    expect(await program(dataDir)).toMatchObject({ HTTPS_PROXY: ADDRESS });
    await opened(dataDir, {});
    expect(await program(dataDir)).toEqual({ PATH: "/usr/bin" });
  });
});

// docs/run.md, "The window starts it": a login item the window had moves to the command the first
// time the window starts beside it; a window whose start failed runs its own first mate and keeps it.
describe("Start at login when the window starts the command", () => {
  const at = () => {
    const state = { window: true, command: false };
    const starter = {
      atLogin: {
        get: () => state.command,
        set: (on: boolean) => {
          state.command = on;
        },
      },
    } as unknown as CommandStarter;
    const presence = {
      getStartAtLogin: () => state.window,
      setStartAtLogin: (on: boolean) => {
        state.window = on;
      },
    };
    return { state, starter, presence };
  };

  it("moves the window's login item to the command once the command started", async () => {
    const { state, starter, presence } = at();
    await moveLoginToCommand(starter, presence, Promise.resolve(true));
    expect(state).toEqual({ window: false, command: true });
  });

  it("leaves the window's login item where the command could not start", async () => {
    const { state, starter, presence } = at();
    await moveLoginToCommand(starter, presence, Promise.resolve(false));
    expect(state).toEqual({ window: true, command: false });
  });
});
