import { existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deviceGrantSchema } from "@shared/devices";
import { describe, expect, it } from "vitest";
import { seedKeptFiles } from "../../../tests/e2e/keptFilesFixtures";
import { leftComputer, MOVE, writeJson } from "../../../tests/helpers/leftComputer";
import { createKeyIdentity } from "../devices/identity";
import { JoinedHome } from "../devices/joinedHome";
import { readKeptIndex } from "../tasks/keptFilesFolder";
import { KeptFilesStore } from "../tasks/keptFilesStore";
import { ARRIVING_FILE, HOME_ARRIVING_DIR } from "./arriving";
import { JOINING_FILE } from "./joinHere";
import { KEPT_FILES_LEFT_FILE, keptFilesNeed, takeKeptFilesLeftHere } from "./leavingKeptFiles";
import { HOME_MOVING, MOVED_AWAY_DIR } from "./record";

/**
 * INF-19303: a computer the first mate leaves keeps the working files the
 * person chose to keep there, and those an earlier version's hand-over set
 * aside, listed by its work's own Kept working files folder, so the home's
 * Settings row counts them and its chosen time and Remove reach them.
 */

const EARLIER = "move-0";

/** `KeptFilesStore` over the work folder, as the work run opens it: what Settings lists from this computer. */
function listedByWork(workDir: string): string[] {
  return new KeptFilesStore(join(workDir, "kept-files"), "", async () => [])
    .list()
    .map(({ key }) => key)
    .sort();
}

/** A hand-over by an earlier version, which set the work aside under `move` with its own `home.json`. */
function setAsideWork(homeData: string, move: string, homeKey: string, keys: readonly string[]) {
  const work = join(homeData, MOVED_AWAY_DIR, move, "work");
  mkdirSync(work, { recursive: true });
  const device = createKeyIdentity("Work");
  new JoinedHome(work, () => {}).join(
    deviceGrantSchema.parse({
      at: "127.0.0.1:4242",
      homeKey,
      deviceId: "work-device",
      kind: "work",
      key: device.key,
      cert: device.cert,
    }),
    1_000,
  );
  seedKeptFiles(
    work,
    keys.map((key) => ({ key, closedAt: 2_000, evidenceBytes: 4 })),
  );
  return work;
}

function leftWithKeptFiles() {
  const at = leftComputer();
  seedKeptFiles(at.homeData, [
    { key: "INF-1", closedAt: 1_000, evidenceBytes: 3, keptAt: 1_500 },
    { key: "INF-2", closedAt: 2_000, evidenceBytes: 5 },
  ]);
  return at;
}

describe("the kept files a first mate left", () => {
  it("come into the work's own folder with their entries, beside what the work kept itself", async () => {
    const at = leftWithKeptFiles();
    seedKeptFiles(at.workDir, [{ key: "INF-2", closedAt: 3_000, evidenceBytes: 7 }]);
    setAsideWork(at.homeData, EARLIER, at.homeKey, ["INF-3"]);
    expect(await keptFilesNeed(at.workDir, MOVE, at.homeKey)).toBe(true);
    expect(await keptFilesNeed(at.workDir, EARLIER, at.homeKey)).toBe(true);

    const taken = await takeKeptFilesLeftHere({ ...at, log: () => {} });

    expect(taken).toEqual({ kind: "taken", folders: 3, from: [EARLIER] });
    expect(listedByWork(at.workDir)).toEqual(["INF-1", "INF-2", "INF-2-2", "INF-3"]);
    const store = new KeptFilesStore(join(at.workDir, "kept-files"), "", async () => []);
    const brought = store.list().find(({ key }) => key === "INF-2-2");
    expect(brought).toMatchObject({ closedAt: 2_000 });
    expect(readKeptIndex(join(at.workDir, "kept-files")).get("INF-1")).toMatchObject({
      keptAt: 1_500,
    });
    expect(existsSync(join(at.workDir, "kept-files", "INF-2-2", "evidence", "after.png"))).toBe(
      true,
    );
    // Nothing is left to list twice, and the record that says whose they were may go now.
    expect(existsSync(join(at.homeData, "kept-files"))).toBe(false);
    expect(readdirSync(join(at.homeData, MOVED_AWAY_DIR, EARLIER)).sort()).toEqual(["work"]);
    expect(readdirSync(join(at.homeData, MOVED_AWAY_DIR, EARLIER, "work"))).not.toContain(
      "kept-files",
    );
    expect(existsSync(join(at.workDir, KEPT_FILES_LEFT_FILE))).toBe(false);
    expect(await keptFilesNeed(at.workDir, MOVE, at.homeKey)).toBe(false);
    expect(await takeKeptFilesLeftHere({ ...at, log: () => {} })).toEqual({ kind: "none" });
  });

  it("stay while a first mate lives, arrives or joins here, or its move can still be taken back", async () => {
    const cases: Record<string, (at: ReturnType<typeof leftWithKeptFiles>) => void> = {
      lives: ({ homeData }) => writeFileSync(join(homeData, "firstmate.db"), "SQLite format 3\0"),
      arrives: ({ workDir }) =>
        writeJson(join(workDir, HOME_ARRIVING_DIR, "move-2", ARRIVING_FILE), {}),
      joins: ({ homeData }) => writeJson(join(homeData, JOINING_FILE), { id: "move-2" }),
      moving: ({ homeData }) =>
        writeJson(join(homeData, HOME_MOVING, "pending.json"), {
          version: 1,
          move: MOVE,
          to: "laptop",
          name: "Laptop",
          homeNumber: 2,
          manifestSha256: "0".repeat(64),
        }),
    };
    for (const [name, make] of Object.entries(cases)) {
      const at = leftWithKeptFiles();
      make(at);
      const taken = await takeKeptFilesLeftHere({ ...at, log: () => {} });
      expect({ name, taken }).toEqual({ name, taken: { kind: "none" } });
      expect(listedByWork(at.workDir)).toEqual([]);
      expect(readdirSync(join(at.homeData, "kept-files")).sort()).toEqual([
        "INF-1",
        "INF-2",
        "index.json",
      ]);
    }
  });

  it("stay where the work now runs for another home", async () => {
    const at = leftWithKeptFiles();
    const another = leftComputer().homeKey;
    setAsideWork(at.homeData, EARLIER, another, ["INF-3"]);
    const elsewhere = { ...at, homeKey: leftComputer().homeKey };
    expect(await takeKeptFilesLeftHere({ ...elsewhere, log: () => {} })).toEqual({ kind: "none" });
    expect(await keptFilesNeed(at.workDir, EARLIER, at.homeKey)).toBe(false);
    expect(listedByWork(at.workDir)).toEqual([]);

    // The home whose record was set aside here takes its own, never the other home's.
    await takeKeptFilesLeftHere({ ...at, log: () => {} });
    expect(listedByWork(at.workDir)).toEqual(["INF-1", "INF-2"]);
    expect(
      existsSync(join(at.homeData, MOVED_AWAY_DIR, EARLIER, "work", "kept-files", "INF-3")),
    ).toBe(true);
  });

  it("go back whole when a step fails, and come at the next start", async () => {
    const at = leftWithKeptFiles();
    const lines: string[] = [];
    let steps = 0;
    const taken = await takeKeptFilesLeftHere({
      ...at,
      log: (line) => lines.push(line),
      beforeStep: () => {
        if (++steps === 4) throw new Error("the disk refused");
      },
    });

    expect(taken).toEqual({ kind: "undone", error: "Error: the disk refused" });
    expect(listedByWork(at.workDir)).toEqual([]);
    expect(readdirSync(join(at.homeData, "kept-files")).sort()).toEqual([
      "INF-1",
      "INF-2",
      "index.json",
    ]);
    expect(existsSync(join(at.workDir, KEPT_FILES_LEFT_FILE))).toBe(false);

    expect(await takeKeptFilesLeftHere({ ...at, log: () => {} })).toMatchObject({ kind: "taken" });
    expect(listedByWork(at.workDir)).toEqual(["INF-1", "INF-2"]);
  });

  it("are finished at the next start when a quit cut the bring short", async () => {
    const at = leftWithKeptFiles();
    // As a quit after its second step leaves it: one folder moved, its journal saying so.
    writeJson(join(at.workDir, KEPT_FILES_LEFT_FILE), {
      steps: [
        { kind: "folder", path: join(at.workDir, "kept-files") },
        {
          kind: "rename",
          from: join(at.homeData, "kept-files", "INF-1"),
          to: join(at.workDir, "kept-files", "INF-1"),
        },
      ],
    });
    mkdirSync(join(at.workDir, "kept-files"));
    renameSync(join(at.homeData, "kept-files", "INF-1"), join(at.workDir, "kept-files", "INF-1"));

    expect(await takeKeptFilesLeftHere({ ...at, log: () => {} })).toMatchObject({ kind: "taken" });
    expect(listedByWork(at.workDir)).toEqual(["INF-1", "INF-2"]);
    expect(existsSync(join(at.workDir, KEPT_FILES_LEFT_FILE))).toBe(false);
    expect(existsSync(join(at.homeData, "kept-files"))).toBe(false);
  });
});
