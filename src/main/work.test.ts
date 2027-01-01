import { readFileSync } from "node:fs";
import { join } from "node:path";
import { keepCarriedProxy } from "@core/helper/carriedProxy";
import { runCli } from "@core/helper/cli";
import { packagedPatchedBuild } from "./userDataDir";
import { APP_FRAME_SCHEME } from "@shared/csp";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";

const registered = vi.hoisted(() => vi.fn());

/** Electron's app as the work mode uses it, with its listeners kept to emit. */
const electronApp = vi.hoisted(() => {
  const listeners = new Map<string, (() => void)[]>();
  return {
    listeners,
    isPackaged: true,
    on: vi.fn((event: string, listener: () => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    }),
    setActivationPolicy: vi.fn(),
    disableHardwareAcceleration: vi.fn(),
    commandLine: {
      appendSwitch: vi.fn(),
      getSwitchValue: vi.fn(() => "x11"),
      hasSwitch: vi.fn(() => false),
    },
    setPath: vi.fn(),
    getAppPath: vi.fn(() => "/Applications/Infinitary.app/Contents/Resources/app.asar"),
    getVersion: vi.fn(() => "0.0.0"),
    // Never ready, so the stay-awake hold the work mode builds reads no power
    // and holds nothing in these tests.
    whenReady: vi.fn(() => new Promise<void>(() => {})),
    exit: vi.fn(),
  };
});
const platform = vi.hoisted(() => ({ current: process.platform as NodeJS.Platform }));
const execFile = vi.hoisted(() => vi.fn());
const readKeyring = vi.hoisted(() => vi.fn());

vi.mock("electron", () => ({
  app: electronApp,
  protocol: { registerSchemesAsPrivileged: registered },
  powerSaveBlocker: { start: vi.fn(), stop: vi.fn(), isStarted: vi.fn() },
  powerMonitor: { on: vi.fn(), isOnBatteryPower: vi.fn() },
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile,
}));
vi.mock("../core/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../core/platform")>()),
  hostPlatform: () => platform.current,
}));
// The command itself never ends here, so the work mode never exits the test.
vi.mock("@core/helper/cli", () => ({ runCli: vi.fn(() => new Promise(() => {})) }));
vi.mock("./workContext", () => ({
  workContext: vi.fn(() => ({
    place: { dataDir: "/nowhere/work" },
    launcher: {},
    serviceManager: {},
    backgroundEnv: {},
  })),
}));
vi.mock("./mediaProbe", () => ({ createMediaProbe: vi.fn(), createTypefaceProbe: vi.fn() }));
// Only the read of this computer's own keyring is stood in; what is chosen from it is the app's.
vi.mock("./host/linuxPasswordStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./host/linuxPasswordStore")>()),
  readDefaultKeyring: readKeyring,
}));
vi.mock("./host/taskBrowser", () => ({ createTaskBrowserHost: vi.fn() }));
vi.mock("./host/axiProcess", () => ({ createAxiProcessSpawner: vi.fn() }));
vi.mock("./host/localDialProcess", () => ({ createLocalDialProcessSpawner: vi.fn() }));
vi.mock("./host/setAsideProcess", () => ({ createSetAsideProcessSpawner: vi.fn() }));
vi.mock("./host/silenceGuardProcess", () => ({ createSilenceGuardSpawner: vi.fn() }));
vi.mock("./host/resourceMemory", () => ({ readResourceMemory: vi.fn() }));
// This user's own systemd answers no display; the reading of the start's environment is the app's.
vi.mock("./host/sessionScreen", async (importOriginal) => {
  const { sessionScreen } = await importOriginal<typeof import("./host/sessionScreen")>();
  return { sessionScreen: (env: NodeJS.ProcessEnv) => sessionScreen(env, () => null) };
});
vi.mock("./host/nativeSecrets", () => ({ nativeStandbyLock: vi.fn() }));
vi.mock("./userDataDir", () => ({
  packagedFlavor: vi.fn(),
  packagedPatchedBuild: vi.fn(),
  readPackageJsonAt: vi.fn(),
}));
vi.mock("./ownDisplay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ownDisplay")>()),
  startOwnDisplay: vi.fn(),
}));

import { frameScheme } from "./frames/frameScheme";
import { nativeStandbyLock } from "./host/nativeSecrets";
import { startOwnDisplay } from "./ownDisplay";
import { installMainProcessErrorHandlers } from "./processErrors";
import { STOP_SIGNALS } from "./stopSignals";
import { prepareWorkMode, runWorkMode, takeUpWorkProxy } from "./work";
import { workContext } from "./workContext";

/**
 * A crewmate on another computer attaches a valid H.264 demo (INF-124).
 * The work mode must register the frame scheme when its module loads, before
 * the app is ready, or the media probe reports that this player cannot play
 * the recording's format.
 */
it("registers the frame scheme's stream privileges when the work mode loads", () => {
  expect(registered).toHaveBeenCalledOnce();
  expect(registered).toHaveBeenCalledWith([frameScheme]);
  expect(frameScheme.scheme).toBe(APP_FRAME_SCHEME);
  expect(frameScheme.privileges).toMatchObject({
    standard: true,
    secure: true,
    stream: true,
  });
});

const process_ = process as NodeJS.Process & { resourcesPath?: string };
const before = {
  execPath: process.execPath,
  resourcesPath: process_.resourcesPath,
  console: {
    log: console.log,
    info: console.info,
    debug: console.debug,
    warn: console.warn,
    error: console.error,
  },
  signals: Object.fromEntries(STOP_SIGNALS.map((signal) => [signal, process.listeners(signal)])),
};

afterEach(() => {
  process.execPath = before.execPath;
  Object.defineProperty(process, "resourcesPath", {
    value: before.resourcesPath,
    configurable: true,
    writable: true,
  });
  Object.assign(console, before.console);
  for (const signal of STOP_SIGNALS)
    for (const listener of process.listeners(signal))
      if (!before.signals[signal]?.includes(listener)) process.off(signal, listener);
  platform.current = process.platform;
  electronApp.listeners.clear();
  vi.clearAllMocks();
});

/**
 * A reporter's MacBook does crew work for their other Mac: it joined that home
 * at its window's first launch, so its work runs the app they click, and macOS
 * hands their click in the Dock or Finder to that work, which opened nothing
 * (INF-4776). The work now opens the app's window beside itself, as the
 * home's own background command does (INF-4118).
 * Data: the installed app's executable, which a Mac joined at its first launch
 * runs, and the copy a home's first update keeps in the work folder's `app/`.
 */
it.each([
  {
    runs: "the installed app",
    execPath: "/Applications/Infinitary.app/Contents/MacOS/Infinitary",
    bundle: "/Applications/Infinitary.app",
  },
  {
    runs: "the copy its home keeps in the work folder",
    execPath:
      "/Users/person/Library/Application Support/infinitary/work/app/Infinitary.app/Contents/MacOS/Infinitary",
    bundle: "/Users/person/Library/Application Support/infinitary/work/app/Infinitary.app",
  },
])(
  "a click that reaches the work on a Mac, running $runs, opens the app's window beside it",
  ({ execPath, bundle }) => {
    platform.current = "darwin";
    process.execPath = execPath;
    Object.defineProperty(process, "resourcesPath", {
      value: `${bundle}/Contents/Resources`,
      configurable: true,
      writable: true,
    });
    runWorkMode(["run"], "/main");
    // Its own start opens nothing: it is background-only.
    expect(electronApp.setActivationPolicy.mock.calls).toEqual([["prohibited"]]);
    expect(execFile).not.toHaveBeenCalled();

    // macOS hands it the click as a reopen, which Electron calls `activate`.
    for (const listener of electronApp.listeners.get("activate") ?? []) listener();
    expect(execFile).toHaveBeenCalledOnce();
    expect(execFile.mock.calls[0]?.slice(0, 2)).toEqual(["/usr/bin/open", ["-n", bundle]]);
    // Back in the background, with no Dock icon or menu bar of its own.
    expect(electronApp.setActivationPolicy.mock.calls).toEqual([["prohibited"], ["prohibited"]]);
  },
);

/**
 * The intent of installing our own Mac builds (docs/our-copy.md): the home's
 * update must not put the makers' release in our copy's place.
 * Data: the build number our build stamps, and a release, which has none.
 */
it.each([
  { copy: "our build of a release", build: 4, says: { patchedCopy: true } },
  { copy: "the release itself", build: undefined, says: { patchedCopy: undefined } },
])("a Mac's work running $copy says whether its home may update it", ({ build, says }) => {
  platform.current = "darwin";
  vi.mocked(packagedPatchedBuild).mockReturnValue(build);
  Object.defineProperty(process, "resourcesPath", {
    value: "/Applications/Infinitary.app/Contents/Resources",
    configurable: true,
    writable: true,
  });
  runWorkMode(["run"], "/main");
  expect({ patchedCopy: vi.mocked(runCli).mock.calls[0]?.[1].patchedCopy }).toEqual(says);
});

/**
 * A Ubuntu computer's work service stopped at each start saying "Infinitary
 * needs Xvfb", though its package had installed Xvfb, which would not start
 * there (INF-8200, from INF-8182's WSLg computer). Where Xvfb would not
 * start, the words now say so and give Xvfb's own reason; where there is no
 * Xvfb, they still say to install it.
 * Data: the fatal error Ubuntu 24.04's Xvfb wrote with no xkbcomp to compile
 * its keymap, in INF-8501's journal.
 */
it.each([
  {
    start: {
      kind: "xvfb-failed",
      ended: true,
      said: "Failed to activate virtual core keyboard: 2",
    } as const,
    says: [
      "Xvfb is installed on this computer, but it would not start, and Infinitary needs it to run with no screen.",
      "Xvfb said: Failed to activate virtual core keyboard: 2",
      "Fix what keeps Xvfb from starting, then run this again.",
    ],
  },
  {
    start: { kind: "no-xvfb" } as const,
    says: [
      "Infinitary needs Xvfb to run work on a computer with no screen.",
      "Install Xvfb with your system's software, then run this again.",
    ],
  },
])(
  "the work mode on Linux with no screen and $start.kind says why it cannot draw",
  async ({ start, says }) => {
    platform.current = "linux";
    vi.stubEnv("DISPLAY", "");
    vi.stubEnv("WAYLAND_DISPLAY", "");
    vi.mocked(startOwnDisplay).mockResolvedValue(start);
    const written = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((_words: unknown, done?: unknown) => {
        if (typeof done === "function") done();
        return true;
      });
    try {
      expect(await prepareWorkMode(["run"])).toBe(false);
      expect(written.mock.calls.map(([words]) => words)).toEqual([`${says.join("\n")}\n`]);
      expect(electronApp.exit).toHaveBeenCalledWith(1);
    } finally {
      written.mockRestore();
      vi.unstubAllEnvs();
    }
  },
);

/**
 * On a Linux computer that runs work and has no display, `work allow` and
 * `work end` over SSH ended every time with "Missing X server or $DISPLAY"
 * (INF-20219, found reproducing outside issue #1276): they wait for the
 * running work's door, and Chromium's start ended them first. They now start
 * the work mode's own display as `run` does; `status` still ends before
 * Chromium starts, and Windows prepares its work folder for neither.
 */
it.each(["allow", "end"])(
  "`work %s` on Linux with no screen starts the work mode's own display",
  async (command) => {
    platform.current = "linux";
    vi.stubEnv("DISPLAY", "");
    vi.stubEnv("WAYLAND_DISPLAY", "");
    vi.mocked(startOwnDisplay).mockResolvedValue({
      kind: "started",
      display: ":7",
      stop: () => {},
    });
    try {
      expect(await prepareWorkMode([command])).toBe(true);
      expect(startOwnDisplay).toHaveBeenCalledOnce();
      expect(vi.mocked(startOwnDisplay).mock.calls[0]?.[0]).toMatchObject({
        platform: "linux",
        dataDir: "/nowhere/work",
      });
      expect(electronApp.exit).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it.each([
  { command: "status", on: "linux" as const },
  { command: "allow", on: "win32" as const },
  { command: "end", on: "win32" as const },
])("`work $command` on $on starts with nothing prepared", async ({ command, on }) => {
  platform.current = on;
  expect(await prepareWorkMode([command])).toBe(true);
  expect(startOwnDisplay).not.toHaveBeenCalled();
  expect(workContext).not.toHaveBeenCalled();
});

/**
 * infinitary-labs/infinitary-apps#2149: a joined computer's service starts its work
 * with none of the environment the join had, so the work takes up the proxy
 * kept in the work folder. A run a person starts keeps its own terminal's.
 */
it.each([
  { args: ["run", "--background"], uses: "http://proxy.example.com:8080" },
  { args: ["run"], uses: "http://terminal.example.com:3128" },
])("the work mode started as $args uses the proxy $uses", async ({ args, uses }) => {
  platform.current = "linux";
  const dataDir = scratchDir("infinitary-work-proxy-");
  await keepCarriedProxy(dataDir, { HTTPS_PROXY: "http://proxy.example.com:8080" });
  const context = vi.mocked(workContext)();
  vi.mocked(workContext).mockReturnValueOnce({ ...context, place: { ...context.place, dataDir } });
  for (const name of ["NO_PROXY", "no_proxy"]) vi.stubEnv(name, "");
  vi.stubEnv("HTTPS_PROXY", "http://terminal.example.com:3128");
  try {
    await takeUpWorkProxy(args);
    expect(process.env.HTTPS_PROXY).toBe(uses);
  } finally {
    vi.mocked(workContext).mockReset().mockReturnValue(context);
    vi.unstubAllEnvs();
  }
});

/**
 * Task Scheduler keeps nothing a run writes, so a work run on a Windows PC
 * left no reason behind when an error ended it, or when one nothing caught
 * left it going without its home.
 */
function runOn(
  dataDir: string,
  args: string[],
  on: NodeJS.Platform = "darwin",
  run: typeof runWorkMode = runWorkMode,
) {
  // One start on every host: Linux's own reads a keyring, which only its own test checks.
  platform.current = on;
  vi.mocked(workContext).mockReturnValueOnce({
    place: { dataDir },
    launcher: {},
    serviceManager: {},
    backgroundEnv: {},
  } as unknown as ReturnType<typeof workContext>);
  Object.defineProperty(process, "resourcesPath", {
    value: dataDir,
    configurable: true,
    writable: true,
  });
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  run(args, "/main");
  return { stderr, log: () => readFileSync(join(dataDir, "work.log"), "utf8") };
}

it("a run that ends with an error leaves it in the work log and on stderr, and exits with code 1", async () => {
  vi.mocked(runCli).mockRejectedValueOnce(new Error("the crew job did not open"));
  const { stderr, log } = runOn(scratchDir("infinitary-work-log-"), ["status"]);
  await expect.poll(() => electronApp.exit.mock.calls).toEqual([[1]]);
  expect(log()).toContain("the crew job did not open");
  expect(stderr.mock.calls).toEqual([[expect.stringContaining("the crew job did not open")]]);
});

it.each(["uncaughtException", "unhandledRejection"])(
  "an error nothing catches (%s) is in the work log and on stderr, and the run goes on",
  (event) => {
    const uncaught = new Map<string, (...args: unknown[]) => void>();
    installMainProcessErrorHandlers({ on: (name, listener) => uncaught.set(name, listener) });
    const { stderr, log } = runOn(scratchDir("infinitary-work-log-"), ["run"]);
    const error = new Error("the home was never dialed");
    uncaught.get(event)?.(error);
    expect(log()).toContain("the home was never dialed");
    expect(stderr.mock.calls).toEqual([[expect.any(String), error]]);
    expect(electronApp.exit).not.toHaveBeenCalled();
  },
);

/**
 * #2413: on a Linux server whose keyring is locked, `work version` printed a
 * note about it on stdout before the version, and the command that adds that
 * computer took the note for the version. The note belongs in the work log,
 * with every other note (`noteToLog`, ./work.ts).
 */
it("a note about a locked keyring goes to the work log, never to the terminal", () => {
  vi.stubEnv("XDG_CURRENT_DESKTOP", "");
  readKeyring.mockReturnValue("locked");
  const terminal = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    const { log } = runOn(scratchDir("infinitary-work-log-"), ["version"], "linux");
    expect(terminal).not.toHaveBeenCalled();
    expect(log()).toContain("default keyring locked");
    // Chromium still starts on its basic store.
    expect(electronApp.commandLine.appendSwitch).toHaveBeenCalledWith("password-store", "basic");
  } finally {
    terminal.mockRestore();
    vi.unstubAllEnvs();
  }
});

/**
 * Outside issue 2922: the secret store of a Linux computer that runs work is
 * chosen by whether a person's screen is there (docs/secrets.md, "Linux TPM
 * custody"), and the display the work mode opens for itself is not one.
 */
it.each([
  { display: "", screen: false },
  { display: ":0", screen: true },
])(
  "work started with DISPLAY '$display' tells the secret store a person's screen is there: $screen",
  async ({ display, screen }) => {
    platform.current = "linux";
    vi.stubEnv("DISPLAY", display);
    vi.stubEnv("WAYLAND_DISPLAY", "");
    vi.mocked(startOwnDisplay).mockImplementation(async ({ env }) => {
      env.DISPLAY = ":7";
      return { kind: "started", display: ":7", stop: () => {} };
    });
    try {
      vi.resetModules();
      const started = await import("./work");
      expect(await started.prepareWorkMode(["run"])).toBe(true);
      runOn(scratchDir("infinitary-work-screen-"), ["run"], "linux", started.runWorkMode);
      const read = vi.mocked(nativeStandbyLock).mock.calls[0]?.[0].screen;
      expect(await read?.()).toBe(screen);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
