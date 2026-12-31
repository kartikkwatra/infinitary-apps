import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { processAlive } from "../src/core/helper/lock";
import {
  afterStandIn,
  RESTART_MS,
  type ServiceManagerStandIn,
  serviceManagerStandIn,
} from "./e2e/serviceManagerStandIn";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * The journeys' stand-in for this account's service manager
 * (tests/e2e/serviceManagerStandIn.ts; the review of INF-5409): a stop says a
 * job is unloaded only once its supervisor exited having seen its run exit.
 * A supervisor that dies before its run exits, as one that crashed, leaves
 * the job as it was: its stop fails, the job still shows as loaded or active,
 * and the journeys' cleanup says the run may still be there, all without
 * signalling any saved process number. A stop taken while a failed job waits
 * to start again starts no other run, however late its supervisor takes it
 * (the first look of follow-along-owner in the 0.8.24-alpha.296 cut).
 */

vi.setConfig({ testTimeout: 15_000 });

const LINUX = process.platform === "linux";
const LABEL = "app.infinitary.stand-in-check";

/** A job of these words, as the platform's manager reads it: a systemd unit or a launchd agent. */
function jobRunning(standIn: ServiceManagerStandIn, home: string, program: string[]) {
  const manager = Object.values(standIn.env)[0] ?? "";
  const ask = (...words: string[]) => spawnSync(manager, words, { encoding: "utf8" });
  const plist = join(home, `${LABEL}.plist`);
  if (LINUX) {
    const units = join(home, ".config", "systemd", "user");
    mkdirSync(units, { recursive: true });
    writeFileSync(
      join(units, `${LABEL}.service`),
      `[Service]\nExecStart=${program.map((word) => JSON.stringify(word)).join(" ")}\n`,
    );
  } else {
    writeFileSync(
      plist,
      `<plist><dict><key>Label</key><string>${LABEL}</string><key>ProgramArguments</key><array>${program
        .map((word) => `<string>${word.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>`)
        .join("")}</array></dict></plist>`,
    );
  }
  const start = () => (LINUX ? ask("--user", "start", LABEL) : ask("bootstrap", "gui/501", plist));
  return { ask, start };
}

describe.skipIf(process.platform === "win32")("the stand-in service manager", () => {
  it("accepts a removed supervisor PID record but surfaces other PID read failures", () => {
    const standIn = serviceManagerStandIn(scratchDir("stand-in-home-"));
    const state = join(standIn.dir, "state");
    // Teardown reads the PID after the supervisor removes it and records the run's exit.
    writeFileSync(join(state, `${LABEL}.runs`), "123\n");
    writeFileSync(join(state, `${LABEL}.exits`), "0\n");
    expect(() => standIn.stopAll()).not.toThrow();

    const pid = join(state, `${LABEL}.pid`);
    symlinkSync(pid, pid);
    expect(() => standIn.stopAll()).toThrow(expect.objectContaining({ code: "ELOOP" }));
  });

  it("keeps a job whose supervisor died before its run exited, and says its cleanup failed", async () => {
    const home = scratchDir("stand-in-home-");
    const standIn = serviceManagerStandIn(home);
    // The job's run ends on its own once this test lets it go, by a file it waits for, and within a
    // minute whatever happens, so nothing here signals it.
    const release = join(home, "release");
    const program = [
      process.execPath,
      "-e",
      "const f = process.argv[1]; setInterval(() => require(`node:fs`).existsSync(f) && process.exit(0), 50); setTimeout(() => process.exit(0), 60000);",
      release,
    ];
    const { ask, start } = jobRunning(standIn, home, program);
    expect(start().status).toBe(0);
    await expect.poll(() => standIn.runs(LABEL).length).toBe(1);
    const run = standIn.runs(LABEL)[0] ?? 0;
    try {
      expect(processAlive(run)).toBe(true);
      standIn.crashOnStop(LABEL);
      const stop = () =>
        LINUX ? ask("--user", "stop", LABEL) : ask("bootout", `gui/501/${LABEL}`);
      const loaded = () =>
        LINUX
          ? ask("--user", "show", "--property=ActiveState", "--value", LABEL).stdout.trim()
          : ask("print", `gui/501/${LABEL}`).status;
      // Its supervisor dies during the stop, before its run exits.
      expect(stop().status).toBe(1);
      expect(standIn.running(LABEL)).toBe(false);
      expect(processAlive(run)).toBe(true);
      expect(loaded()).toBe(LINUX ? "active" : 0);
      // Its supervisor already gone at a stop asked again.
      expect(stop().status).toBe(1);
      expect(loaded()).toBe(LINUX ? "active" : 0);
      // A start asked of the job that shows as loaded or active is refused, and starts no second run.
      expect(start().status).not.toBe(0);
      expect(standIn.runs(LABEL)).toEqual([run]);
      expect(processAlive(run)).toBe(true);
      expect(() => standIn.stopAll()).toThrow(/its supervisor gone before it exited/);
    } finally {
      // Let go only now, every reading done: the run ends on its own, and nothing here signalled it.
      writeFileSync(release, "");
      await expect.poll(() => processAlive(run), { timeout: 10_000 }).toBe(false);
    }
  });

  it("starts no other run once a stop is taken, as its failed job is due to start again", async () => {
    const home = scratchDir("stand-in-home-");
    const standIn = serviceManagerStandIn(home);
    // The work service of a computer that has not joined, as that journey's last step leaves it.
    const { start } = jobRunning(standIn, home, [
      process.execPath,
      "-e",
      "console.error(`This user has not joined Infinitary yet.`); process.exit(1);",
    ]);
    expect(start().status).toBe(0);
    const supervisor = Number(readFileSync(join(standIn.dir, "state", `${LABEL}.pid`), "utf8"));
    const suspended = () =>
      spawnSync("ps", ["-o", "stat=", "-p", String(supervisor)], { encoding: "utf8" })
        .stdout.trim()
        .startsWith("T");
    try {
      // Suspended between two runs, as a busy computer leaves it waiting: every run it started ended.
      await expect
        .poll(
          async () => {
            process.kill(supervisor, "SIGSTOP");
            await expect.poll(suspended, { timeout: 10_000 }).toBe(true);
            const started = standIn.runs(LABEL).length;
            if (started > 0 && standIn.exits(LABEL).length === started) return true;
            process.kill(supervisor, "SIGCONT");
            return false;
          },
          { timeout: 10_000 },
        )
        .toBe(true);
      const ended = standIn.runs(LABEL);
      const stopped = standIn.stop(LABEL, ended.at(-1) ?? 0);
      // The next start is timed inside the suspended supervisor, where nothing shows it is due; once
      // it is, the supervisor meets the stop and that start in the same turn.
      await new Promise((resolve) => setTimeout(resolve, RESTART_MS));
      process.kill(supervisor, "SIGCONT");
      expect(await stopped).toBe("sent");
      await expect.poll(() => standIn.running(LABEL), { timeout: 10_000 }).toBe(false);
      expect(() => standIn.stopAll()).not.toThrow();
      expect(standIn.runs(LABEL)).toEqual(ended);
    } finally {
      if (standIn.running(LABEL)) process.kill(supervisor, "SIGCONT");
    }
  });

  // A journey's cleanup reports the first teardown failure first, a failure to keep the records
  // after it, and fails on that alone too.
  it("reports a teardown failure before a failure to keep the records, and either alone", () => {
    const missing = join(scratchDir("stand-in-records-"), "never-made");
    const standIn = (stops: () => void) =>
      ({ dir: missing, stopAll: stops }) as unknown as ServiceManagerStandIn;
    const keepTo = () => join(scratchDir("stand-in-kept-"), "service-manager");
    const ran: string[] = [];
    const thrown = (run: () => void): unknown => {
      try {
        run();
      } catch (error) {
        return error;
      }
      return null;
    };
    const both = thrown(() =>
      afterStandIn(
        standIn(() => {
          throw new Error("the stand-in did not stop");
        }),
        false,
        keepTo,
        [() => ran.push("commands ended")],
      ),
    );
    expect(ran).toEqual(["commands ended"]);
    expect(both).toBeInstanceOf(AggregateError);
    expect((both as AggregateError).message).toMatch(/^the stand-in did not stop \(and then: /);
    expect((both as AggregateError).errors[0]).toMatchObject({
      message: "the stand-in did not stop",
    });
    const copyOnly = thrown(() =>
      afterStandIn(
        standIn(() => {}),
        true,
        keepTo,
      ),
    );
    expect(copyOnly).toMatchObject({ code: "ENOENT" });
    expect(
      thrown(() =>
        afterStandIn(
          standIn(() => {}),
          false,
          keepTo,
        ),
      ),
    ).toBeNull();
  });
});
