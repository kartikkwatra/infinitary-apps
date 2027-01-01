import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir, socketScratchDir } from "../../../tests/helpers/scratchDirs";
import { PRIVATE_TEMP_DIR } from "./ownerOnly";
import { RETIRED_PROFILE_MARKER } from "./retiredProfile";
import { keepTemporaryFolderUsable, pathFaultRefusal, temporarySettings } from "./temporaryFolder";

/** INF-19546 points 3 to 5, for outside issue #2897: a start whose temporary folder does not work. */

/** Folders that do not work, made as a computer leaves them; the full one is a journey's, since it needs a volume. */
function broken(kind: "missing" | "unwritable" | "a file"): string {
  const parent = scratchDir("fm-temp-broken-");
  const folder = join(parent, "temp");
  if (kind === "unwritable") mkdirSync(folder, { mode: 0o555 });
  if (kind === "a file") writeFileSync(folder, "");
  return folder;
}

describe("the temporary folder a start uses", () => {
  it("keeps one that works, leaving nothing in it and the settings as they were", async () => {
    const temp = scratchDir("fm-temp-good-");
    const env: NodeJS.ProcessEnv = { TMPDIR: temp };
    const dataDir = join(scratchDir("fm-temp-data-"), "infinitary");
    expect(
      await keepTemporaryFolderUsable({ platform: "darwin", dataDir, env, tempDir: temp }),
    ).toEqual({
      own: null,
      failure: null,
    });
    expect(env).toEqual({ TMPDIR: temp, MAC_CHROMIUM_TMPDIR: temp });
    expect(readdirSync(temp)).toEqual([]);
    expect(existsSync(dataDir)).toBe(false);
  });

  // INF-19546 point 4: the work opens. A scanner on Windows gives these while it holds a new file.
  it.each(["EBUSY", "EPERM", "ENOTEMPTY"])(
    "keeps one that works when its own try cannot be removed (%s)",
    async (code) => {
      const temp = scratchDir("fm-temp-good-");
      const env: NodeJS.ProcessEnv = { TEMP: temp, TMP: temp };
      const dataDir = join(scratchDir("fm-temp-data-"), "infinitary");
      const remove = vi
        .spyOn(fsPromises, "rm")
        .mockRejectedValue(Object.assign(new Error("busy"), { code }));
      syncBuiltinESMExports();
      try {
        expect(
          await keepTemporaryFolderUsable({ platform: "win32", dataDir, env, tempDir: temp }),
        ).toEqual({ own: null, failure: null });
        expect(remove).toHaveBeenCalledOnce();
      } finally {
        remove.mockRestore();
        syncBuiltinESMExports();
      }
      expect(env).toEqual({ TEMP: temp, TMP: temp });
    },
  );

  // INF-19546 point 5. Measured on the shipped Electron on a Mac: the lock's socket follows
  // MAC_CHROMIUM_TMPDIR and never TMPDIR, in folders of up to 90 bytes.
  it("points Chromium on a Mac at the folder it moves to", async () => {
    const dataDir = join(scratchDir("fm-temp-data-"), "infinitary");
    const env: NodeJS.ProcessEnv = {};
    const own = join(dataDir, PRIVATE_TEMP_DIR);
    expect(
      await keepTemporaryFolderUsable({
        ...{ platform: "darwin", dataDir, env },
        tempDir: broken("missing"),
      }),
    ).toEqual({ own, failure: null });
    expect(env).toEqual({ TMPDIR: own, MAC_CHROMIUM_TMPDIR: own });
  });

  it.runIf(process.getuid?.() !== 0).each(["missing", "unwritable", "a file"] as const)(
    "moves into the data folder when it is %s",
    async (kind) => {
      const temp = broken(kind);
      const dataDir = join(socketScratchDir("fm-t-"), "infinitary");
      const env: NodeJS.ProcessEnv = { TMPDIR: temp };
      const own = join(dataDir, PRIVATE_TEMP_DIR);
      expect(
        await keepTemporaryFolderUsable({ platform: "linux", dataDir, env, tempDir: temp }),
      ).toEqual({ own, failure: null });
      expect(env.TMPDIR).toBe(own);
      expect(readdirSync(own)).toEqual([]);
    },
  );

  // Measured on Electron 43 for Linux: a folder of 74 bytes holds the lock's socket, one of 75 aborts the app.
  it("never names a folder Chromium's socket does not fit under on Linux", async () => {
    const parent = socketScratchDir("fm-t-");
    const long = (bytes: number) => join(parent, "x".repeat(bytes - parent.length - 1));
    for (const [bytes, fits] of [
      [74, true],
      [75, false],
    ] as const) {
      mkdirSync(long(bytes));
      const env: NodeJS.ProcessEnv = { TMPDIR: long(bytes) };
      const dataDir = join(parent, "d".repeat(90));
      const kept = await keepTemporaryFolderUsable({
        ...{ platform: "linux", dataDir, env },
        tempDir: long(bytes),
      });
      expect(kept).toEqual({ own: null, failure: null });
      expect(env.TMPDIR).toBe(fits ? long(bytes) : "/tmp");
    }
  });

  it("gives Chromium the folder Node reads from TMP, which it does not", async () => {
    const temp = socketScratchDir("fm-t-");
    const env: NodeJS.ProcessEnv = { TMP: temp };
    await keepTemporaryFolderUsable({
      platform: "linux",
      dataDir: join(temp, "d"),
      env,
      tempDir: temp,
    });
    expect(env.TMPDIR).toBe(temp);
  });

  // INF-19546 point 4: the work opens after the one-time move too, whose throwaway profile, and a
  // folder made in it, the next start deletes.
  it.each(["darwin", "linux", "win32"] as const)(
    "gives the start after a move the settings it began with (%s)",
    async (platform) => {
      const dataDir = join(socketScratchDir("fm-t-"), "hand-over");
      const temp = broken("missing");
      const asked =
        platform === "win32" ? { TEMP: temp, TMP: temp, PATH: "/bin" } : { TMPDIR: temp };
      const env: NodeJS.ProcessEnv = { ...asked };
      const restore = temporarySettings(env);
      await keepTemporaryFolderUsable({ platform, dataDir, env, tempDir: temp });
      expect(Object.values(env)).toContain(join(dataDir, PRIVATE_TEMP_DIR));
      restore();
      expect(env).toEqual(asked);
    },
  );

  // The codes a full volume gave the copy and SQLite's shared memory beside it, in a Linux container.
  it("says a full folder has no free space, whichever call met it", () => {
    for (const code of ["ENOSPC", "SQLITE_IOERR_SHMSIZE"]) {
      const fault = { kind: "folder", path: "/srv/tmp", code, detail: "disk I/O error" } as const;
      expect(pathFaultRefusal(fault).message).toContain("/srv/tmp");
      expect(pathFaultRefusal(fault).message).toContain("it has no free space");
    }
  });

  it("never writes a data folder that moved away", async () => {
    const dataDir = socketScratchDir("fm-t-");
    writeFileSync(join(dataDir, RETIRED_PROFILE_MARKER), "{}");
    const before = readdirSync(dataDir);
    const env: NodeJS.ProcessEnv = {};
    await keepTemporaryFolderUsable({
      platform: "linux",
      dataDir,
      env,
      tempDir: broken("missing"),
    });
    expect(readdirSync(dataDir)).toEqual(before);
    expect(env.TMPDIR).toBe("/tmp");
  });

  it.runIf(process.getuid?.() !== 0)(
    "says why where no folder works, and offers no reset",
    async () => {
      const dataDir = scratchDir("fm-temp-data-");
      chmodSync(dataDir, 0o555);
      const temp = broken("missing");
      // Windows has no second folder to fall back to, so this reaches the end on any computer.
      const { failure } = await keepTemporaryFolderUsable({
        ...{ platform: "win32", dataDir, env: {} },
        tempDir: temp,
      });
      chmodSync(dataDir, 0o755);
      if (!failure) throw new Error("expected a failure");
      const refusal = pathFaultRefusal(failure);
      expect(refusal.message).toContain(temp);
      expect(refusal.message).toContain("it is missing");
      expect(refusal).not.toHaveProperty("offersReset");
      expect(refusal).not.toHaveProperty("forGood");
    },
  );
});
