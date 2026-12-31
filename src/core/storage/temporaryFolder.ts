import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { type DataRefusal, dataFolderRefusal } from "./dataFolderRefusal";
import { type DataFolderPrivacy, PRIVATE_TEMP_DIR } from "./ownerOnly";

/**
 * A folder or file on this computer the app could not use, and the system's own reason. It says
 * nothing about the saved work itself, so no refusal made from it offers a reset
 * (docs/saved-data/temporary-folder.md).
 */
export type PathFault = {
  kind: "folder" | "file";
  path: string;
  /** The system's code, such as `ENOSPC`, where it gave one. */
  code: string | null;
  detail: string;
};

export function pathFault(kind: PathFault["kind"], path: string, error: unknown): PathFault {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return {
    kind,
    path,
    code: typeof code === "string" ? code : null,
    detail: error instanceof Error ? error.message : String(error),
  };
}

/** The check of a database could not run: the private copy it reads could not be made. Never a verdict on the data. */
export class SavedDataCopyError extends Error {
  constructor(
    readonly fault: PathFault,
    options?: ErrorOptions,
  ) {
    // i18n-exempt: a log line; the person reads `pathFaultRefusal`.
    super(`Could not check the saved work: ${fault.path}: ${fault.detail}`, options);
    this.name = "SavedDataCopyError";
  }
}

function causeWords(fault: PathFault): string {
  switch (fault.code) {
    case "ENOENT":
    case "ENOTDIR":
      return m.pathFaultMissing();
    case "EACCES":
    case "EPERM":
      return m.pathFaultDenied();
    case "ENOSPC":
    case "EDQUOT":
    case "SQLITE_FULL":
    // SQLite could not grow its shared memory beside the copy: measured on a volume the copy just fits.
    case "SQLITE_IOERR_SHMSIZE":
      return m.pathFaultFull();
    case "EROFS":
      return m.pathFaultReadOnly();
    default:
      return fault.detail;
  }
}

/** What the person reads: the folder or file, the real cause, and what to set right. No reset, and a later start may pass. */
export function pathFaultRefusal(fault: PathFault): DataRefusal {
  const cause = causeWords(fault);
  return fault.kind === "file"
    ? {
        title: m.pathFaultFileTitle(),
        message: m.pathFaultFileMessage({ file: fault.path, cause }),
        next: m.pathFaultFileNext(),
      }
    : {
        title: m.pathFaultFolderTitle(),
        message: m.pathFaultFolderMessage({ folder: fault.path, cause }),
        next: m.pathFaultFolderNext(),
      };
}

/**
 * The longest temporary folder Chromium's single-instance socket fits under on Linux: 107 bytes less
 * `/scoped_dirXXXXXX/SingletonSocket`. Past it Chromium does not fail the lock, it aborts the app.
 */
export const LINUX_TEMP_MAX_BYTES = 74;

/** Room a start needs at once: SQLite's shared memory beside a copy is 32 KiB. A folder too small for the whole copy is met where the copy is made (`readDatabaseSnapshot`). */
const TRY_BYTES = 64 * 1024;

async function folderFault(folder: string, platform: NodeJS.Platform): Promise<PathFault | null> {
  if (platform === "linux" && Buffer.byteLength(folder) > LINUX_TEMP_MAX_BYTES)
    return {
      kind: "folder",
      path: folder,
      code: "ENAMETOOLONG",
      // i18n-exempt: the system's own words for this code.
      detail: "ENAMETOOLONG: name too long",
    };
  let made: string | undefined;
  try {
    made = await mkdtemp(join(folder, "infinitary-try-"));
    await writeFile(join(made, "try"), Buffer.alloc(TRY_BYTES));
    return null;
  } catch (error) {
    return pathFault("folder", folder, error);
  } finally {
    // A try that cannot be removed, as while a scanner on Windows holds it, still showed that the folder works.
    if (made) await rm(made, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

export type TemporaryFolder = {
  /** The folder inside the data folder temporary files now go to, which the launch holding the data folder clears. */
  own: string | null;
  /** Why the system's temporary folder does not work, where no other folder did either. */
  failure: PathFault | null;
};

/** Every setting `keepTemporaryFolderUsable` may change, read now; the answer puts them back. */
export function temporarySettings(env: NodeJS.ProcessEnv): () => void {
  const before = ["TMPDIR", "MAC_CHROMIUM_TMPDIR", "TEMP", "TMP"].map((name) => [name, env[name]]);
  return () => {
    for (const [name, value] of before as [string, string | undefined][])
      if (value === undefined) delete env[name];
      else env[name] = value;
  };
}

/**
 * Before the single-instance lock, whose socket Chromium keeps in the temporary folder: tries that
 * folder, and where it does not work points this app and every program it starts at one that does -
 * inside the data folder first, since only this account reads it, then `/tmp`.
 * A data folder that is not opened (`dataFolderRefusal`) is never written.
 */
export async function keepTemporaryFolderUsable(options: {
  platform: NodeJS.Platform;
  dataDir: string;
  env: NodeJS.ProcessEnv;
  tempDir: string;
  privacy?: DataFolderPrivacy | null;
}): Promise<TemporaryFolder> {
  const { platform, dataDir, env, tempDir, privacy } = options;
  const failure = await folderFault(tempDir, platform);
  if (!failure) {
    // Chromium must use the folder tried. On Linux it reads only TMPDIR, and Node TMP and TEMP too.
    if (platform === "linux" && !env.TMPDIR && tempDir !== "/tmp") env.TMPDIR = tempDir;
    if (platform === "darwin") env.MAC_CHROMIUM_TMPDIR = tempDir;
    return { own: null, failure: null };
  }
  const use = (folder: string) => {
    if (platform === "win32") {
      env.TEMP = folder;
      env.TMP = folder;
    } else {
      env.TMPDIR = folder;
      // Chromium on a Mac ignores TMPDIR and asks the system, except where this names a folder.
      if (platform === "darwin") env.MAC_CHROMIUM_TMPDIR = folder;
    }
  };
  const own = join(dataDir, PRIVATE_TEMP_DIR);
  if (!dataFolderRefusal(dataDir, privacy)) {
    try {
      await mkdir(own, { recursive: true, mode: 0o700 });
    } catch {
      // The try below finds the folder missing.
    }
    if (!(await folderFault(own, platform))) {
      use(own);
      return { own, failure: null };
    }
  }
  if (platform !== "win32" && !(await folderFault("/tmp", platform))) {
    use("/tmp");
    return { own: null, failure: null };
  }
  return { own: null, failure };
}
