import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_ARRIVE_ORDER, HOME_MOVE_MANIFEST_LINES } from "@shared/homeMove";
import { saidLine } from "@shared/i18n/said";
import { describe, expect, it, vi } from "vitest";
import { destination, finished, move, oldHome } from "../../../tests/helpers/homeMoveHarness";
import { type RunAgentContext, runAgentAtLogin, setRunAgentAtLogin } from "../helper/runAgent";
import { HOME_ARRIVING_DIR, type HomeAtLogin } from "./arriving";
import { movedToTell } from "./movedToTell";

/**
 * Start at login on the computer a first mate moves to, the captain's answer
 * to INF-13729's finding 2: the Ready list "adds one choice", on by default,
 * "the arrival turns Start at login on there", and "the arrival line in
 * Activity says whether the first mate starts at login on its new computer".
 * The switch there is a Mac's own files, set and read by the command's code.
 */

// The move's git runs at the test run's own priority (docs/test-cohorts.md, "Budgets").
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Real git, SQLite backups and files crossing between two folders, as homeMove.test.ts.
vi.setConfig({ testTimeout: 10_000 });

/** A Mac's Start at login for a first mate on `homeData`: the agent file's own place. */
function macLogin(homeData: string, homeDir: string): HomeAtLogin {
  const context: RunAgentContext = {
    label: "com.example.infinitary.run",
    dataDir: homeData,
    homeDir,
    uid: 501,
    unitsDir: join(homeDir, "units"),
    launcher: { executable: "/Applications/Infinitary.app/Contents/MacOS/Infinitary", args: [] },
    env: {},
    proxy: {},
    launchctl: async () => ({ ok: true, output: "" }),
  };
  return {
    get: () => runAgentAtLogin(context),
    set: (on) => setRunAgentAtLogin(context, on),
  };
}

const ON = "Your first mate moved from MacBook Pro to Mac mini, and starts when Mac mini signs in";
const OFF =
  "Your first mate moved from MacBook Pro to Mac mini, and does not start when Mac mini signs in. To change that, turn on Start at login in Settings → General on Mac mini";

/** What Activity says of the move there, or null with nothing to say. */
function line(homeData: string): string | null {
  const said = movedToTell(homeData)?.("Mac mini");
  return said ? saidLine(said).text : null;
}

describe("Start at login on the first mate's new computer", () => {
  it.each([
    { choice: true, says: ON },
    { choice: false, says: OFF },
  ])(
    "offers the choice, carries $choice to the new computer and leaves Activity its line",
    async ({ choice, says }) => {
      const to = destination(undefined, undefined, undefined, undefined, macLogin);
      const { outgoing, progress } = move(oldHome(), to);
      expect((await outgoing.ready("mini")).canStartAtLogin).toBe(true);
      await outgoing.start("mini", undefined, undefined, choice);
      expect(await finished(progress)).toMatchObject({ stage: "moved" });
      expect(macLogin(to.homeData, to.homeDir).get()).toBe(choice);
      expect(line(to.homeData)).toBe(says);
    },
  );

  it("offers no choice for a computer that cannot set Start at login", async () => {
    const { outgoing } = move(oldHome(), destination());
    expect((await outgoing.ready("mini")).canStartAtLogin).toBeUndefined();
  });

  it("arrives where the computer refuses the setting, and Activity says what it really is", async () => {
    const to = destination(undefined, undefined, undefined, undefined, () => ({
      get: () => false,
      set: async () => {
        throw new Error("EACCES: permission denied, open '~/Library/LaunchAgents'");
      },
    }));
    const { outgoing, progress } = move(oldHome(), to);
    await outgoing.start("mini", undefined, undefined, true);
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
    expect(line(to.homeData)).toBe(OFF);
  });

  /**
   * The rule, in every case: after a move arrives, the first mate starts at
   * login on its new computer exactly as the captain chose, or as it was
   * there when the move carried no choice, and Activity says which; a move
   * undone leaves Start at login as it was and Activity nothing to say.
   * Every choice, every state before and every way the arrive can end: 42 cases.
   */
  const CHOICES = [true, false, undefined];
  const BEFORE = [true, false];
  const ENDS = [
    { end: "starts", arrives: true },
    { end: "answers it did not start", arrives: false },
    { end: "throws as it starts", arrives: false },
    { end: "stops while setting, then starts", arrives: true, cut: "setting" },
    { end: "stops while setting, then does not start", arrives: false, cut: "setting" },
    { end: "stops while starting, then starts", arrives: true, cut: "starting" },
    { end: "stops while starting, then does not start", arrives: false, cut: "starting" },
  ] as const;
  it.each(
    CHOICES.flatMap((choice) =>
      BEFORE.flatMap((was) => ENDS.map((end) => ({ choice, was, ...end }))),
    ),
  )("choice $choice, before $was, $end", async (at) => {
    const cut = "cut" in at ? at.cut : undefined;
    let stopped = () => {};
    const stop = new Promise<void>((resolve) => {
      stopped = resolve;
    });
    /** The app ending there: what was asked never answers. */
    const ends = () => {
      stopped();
      return new Promise<never>(() => {});
    };
    const to = destination(
      async () => {
        if (cut) return ends();
        if (at.end === "throws as it starts") throw new Error("launchd refused");
        return at.arrives;
      },
      undefined,
      undefined,
      undefined,
      (homeData, homeDir) => {
        const login = macLogin(homeData, homeDir);
        return { get: login.get, set: (on) => (cut === "setting" ? ends() : login.set(on)) };
      },
    );
    const login = macLogin(to.homeData, to.homeDir);
    await login.set(at.was);

    const id = randomUUID();
    const files = join(to.homeData, "work", HOME_ARRIVING_DIR, id, "files");
    mkdirSync(files, { recursive: true });
    const manifest = `${JSON.stringify({
      version: 1,
      projects: [],
      from: { userData: "/old", homeDir: "/home" },
      name: "MacBook Pro",
      ...(at.choice === undefined ? {} : { startAtLogin: at.choice }),
    })}\n`;
    writeFileSync(join(files, HOME_MOVE_MANIFEST_LINES), manifest);
    const order = [
      {
        move: id,
        homeNumber: 2,
        manifestSha256: createHash("sha256").update(manifest).digest("hex"),
      },
    ];
    let arriving = to.incoming.answer(HOME_ARRIVE_ORDER, order);
    if (cut) {
      await stop;
      arriving = to.incomingAt(async () => at.arrives, macLogin).answer(HOME_ARRIVE_ORDER, order);
    }
    const arrived = await arriving.then(
      () => true,
      () => false,
    );

    expect(arrived).toBe(at.arrives);
    const expected = arrived && at.choice !== undefined ? at.choice : at.was;
    expect(login.get()).toBe(expected);
    expect(line(to.homeData)).toBe(arrived ? (expected ? ON : OFF) : null);
  });
});
