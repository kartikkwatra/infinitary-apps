import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StandbyOrderChannel, StandbyView } from "@shared/standby";
import { expect, it, onTestFinished, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { openDatabase } from "../storage/db";
import { keptJobsAt, readKeptJobs } from "../tasks/keptJobs";
import { STANDBY_COPY, STANDBY_DIR, StandbyKeeper } from "./keeper";
import { StandbyStream } from "./stream";

/**
 * Kept running lists every kept job under the computer it runs on, after a
 * takeover too: a copy carries the record of kept jobs, which the takeover
 * names under the old home's way back (docs/leftover-programs.md, "A
 * takeover").
 */
function homeWithCopy(speaksKeptJobs: () => boolean) {
  const userData = scratchDir("infinitary-kept-copy-home-");
  const workDir = scratchDir("infinitary-kept-copy-there-");
  const db = openDatabase(userData);
  onTestFinished(() => {
    db.close();
  });
  const task = join(userData, "crewmates", "t1");
  mkdirSync(task, { recursive: true });
  writeFileSync(join(task, "transcript.jsonl"), '{"line":1}\n');
  const jobs = keptJobsAt(join(userData, "crewmates"));
  const keep = (id: string, label: string) =>
    jobs.record(
      [
        {
          id: "s1",
          label,
          check: "true",
          remove: "true",
          folder: join(userData, "kept", `${id}-s1`),
          account: "someone",
        },
      ],
      { computer: null, task: id, key: id.toUpperCase() },
    );
  keep("t1", "nightly photo backup");

  const keeper = new StandbyKeeper({ workDir, log: () => {} });
  let views: StandbyView[] = [];
  let inReach = true;
  const reach: ((deviceId: string) => void)[] = [];
  const stream = new StandbyStream({
    userData,
    claudeDir: null,
    stagingDir: join(scratchDir("infinitary-kept-copy-staging-"), "standby-stream"),
    pagesDatabases: () => [{ path: "firstmate.db", connection: () => db }],
    // As over the connection: the order and its answer cross as JSON.
    ask: async (_deviceId, channel, args) =>
      JSON.parse(
        JSON.stringify(
          await keeper.answer(channel as StandbyOrderChannel, JSON.parse(JSON.stringify(args))),
        ),
      ),
    inReach: () => inReach,
    speaksCopy: () => true,
    speaksPacks: () => true,
    speaksKeptJobs: () => speaksKeptJobs(),
    onReach: (listener) => {
      reach.push(listener);
      return () => {};
    },
    emit: (next) => {
      views = next;
    },
    log: () => {},
    watchApart: false,
  });
  onTestFinished(() => stream.dispose());
  const copy = join(workDir, STANDBY_DIR, STANDBY_COPY);
  const holds = (...path: string[]) => existsSync(join(copy, ...path));
  const copiedLabels = () =>
    holds("kept", "jobs.json")
      ? readKeptJobs(join(copy, "kept", "jobs.json")).map((job) => job.label)
      : [];
  const inSync = () =>
    vi.waitFor(() => expect(views[0]?.state).toBe("in-sync"), { timeout: 8_000 });
  /** The computer goes out of reach and comes back, so its copy says hello again. */
  const comesBack = async () => {
    inReach = false;
    for (const listener of reach) listener("mac-mini");
    await vi.waitFor(() => expect(views[0]?.state).not.toBe("in-sync"), { timeout: 8_000 });
    inReach = true;
    for (const listener of reach) listener("mac-mini");
    await inSync();
  };
  return { stream, task, keep, holds, copiedLabels, inSync, comesBack };
}

it("carries the record of kept jobs in a copy, in its full copy and as it changes", async () => {
  const { stream, task, keep, holds, copiedLabels, inSync } = homeWithCopy(() => true);
  stream.start();
  stream.name("mac-mini", true);
  await inSync();
  expect(holds("crewmates", "t1", "transcript.jsonl")).toBe(true);
  expect(copiedLabels()).toEqual(["nightly photo backup"]);

  keep("t2", "weekly sync");
  writeFileSync(join(task, "card.html"), "<p>after the keep</p>");
  await stream.rescan();
  stream.flush();
  await vi.waitFor(() => expect(holds("crewmates", "t1", "card.html")).toBe(true), {
    timeout: 8_000,
  });
  await vi.waitFor(() => expect(copiedLabels()).toEqual(["nightly photo backup", "weekly sync"]), {
    timeout: 8_000,
  });
}, 20_000);

it("keeps the record of kept jobs off a copy on a computer from before, until it lists the change", async () => {
  let speaks = false;
  const { stream, task, keep, holds, inSync, copiedLabels, comesBack } = homeWithCopy(() => speaks);
  stream.start();
  stream.name("mac-mini", true);
  await inSync();
  expect(holds("crewmates", "t1", "transcript.jsonl")).toBe(true);
  expect(holds("kept", "jobs.json")).toBe(false);

  keep("t2", "weekly sync");
  writeFileSync(join(task, "card.html"), "<p>after the keep</p>");
  await stream.rescan();
  stream.flush();
  await vi.waitFor(() => expect(holds("crewmates", "t1", "card.html")).toBe(true), {
    timeout: 8_000,
  });
  expect(holds("kept", "jobs.json")).toBe(false);

  // Updated, it lists the change at its next hello, and its copy takes the record then.
  speaks = true;
  await comesBack();
  await vi.waitFor(() => expect(copiedLabels()).toEqual(["nightly photo backup", "weekly sync"]), {
    timeout: 8_000,
  });
}, 30_000);
