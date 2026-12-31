import koffi, { type KoffiFunc } from "koffi";

/**
 * The Mac's own file calls Node has none for, all from its system library.
 * Each that names a path never follows a link at its end. Those the app makes
 * for many files in a row run on koffi's worker thread (`onWorker`): a disk
 * busy reading back pages a short-memory Mac dropped holds one such call for
 * over 100 ms, and on the main thread that is a freeze.
 */

type Call = KoffiFunc<(...args: unknown[]) => number>;

let system: ReturnType<typeof koffi.load> | undefined;
const bound = new Map<string, Call>();

function call(declaration: string): Call {
  let known = bound.get(declaration);
  if (!known) {
    system ??= koffi.load("/usr/lib/libSystem.B.dylib");
    known = system.func(declaration) as Call;
    bound.set(declaration, known);
  }
  return known;
}

/** Runs `fn` on koffi's worker thread with these arguments, which must stay alive until it answers: the caller holds them. */
const onWorker = (fn: Call, ...args: unknown[]): Promise<number> =>
  new Promise<number>((resolve, reject) =>
    fn.async(...args, (error: Error | null, answer: number) =>
      error ? reject(error) : resolve(answer),
    ),
  );

/** clonefile(2)'s flag: a symbolic link is cloned as the link, never followed. */
const CLONE_NOFOLLOW = 0x0001;

/**
 * clonefile(2) of a file or of a whole folder to `to`, which must not exist:
 * the two share their blocks until either changes. It runs on koffi's worker
 * thread, since a large folder takes about half a second.
 */
export async function cloneEntry(from: string, to: string): Promise<void> {
  const clonefile = call(
    // i18n-exempt: a C declaration koffi binds, never shown to a person
    "int clonefile(const char *src, const char *dst, uint32_t flags)",
  );
  const result = await onWorker(clonefile, from, to, CLONE_NOFOLLOW);
  if (result !== 0) throw new Error(`clonefile to ${to} failed`);
}

/** renamex_np(2)'s flag: the two paths trade places in one step. */
const RENAME_SWAP = 0x0002;

/** Trades two entries of one volume in one step: neither path is ever missing. */
export async function swapEntries(one: string, other: string): Promise<void> {
  const renamex = call(
    // i18n-exempt: a C declaration koffi binds, never shown to a person
    "int renamex_np(const char *from, const char *to, uint32_t flags)",
  );
  if ((await onWorker(renamex, one, other, RENAME_SWAP)) !== 0)
    throw new Error(`renamex_np of ${other} failed`);
}

/** copyfile(3)'s flags: ACL, permissions with times, extended attributes; no link followed at either end. */
const COPYFILE_METADATA = 0x1 | 0x2 | 0x4;
const COPYFILE_NOFOLLOW = (1 << 18) | (1 << 19);

/** Gives `to` the permissions, times and attributes of `from`, and none of its bytes. */
export async function copyMetadata(from: string, to: string): Promise<void> {
  const copyfile = call(
    // i18n-exempt: a C declaration koffi binds, never shown to a person
    "int copyfile(const char *from, const char *to, void *state, uint32_t flags)",
  );
  if ((await onWorker(copyfile, from, to, null, COPYFILE_METADATA | COPYFILE_NOFOLLOW)) !== 0)
    throw new Error(`copyfile to ${to} failed`);
}

/** The bytes of `file` no clone shares (APFS's ATTR_CMNEXT_PRIVATESIZE); throws where the disk does not say. */
export async function unsharedBytes(file: string): Promise<number> {
  const getattrlist = call(
    // i18n-exempt: a C declaration koffi binds, never shown to a person
    "int getattrlist(const char *path, void *attrList, void *attrBuf, size_t attrBufSize, uint32_t options)",
  );
  // struct attrlist: bitmapcount, reserved, then the common, volume, directory, file and fork groups.
  const request = Buffer.alloc(24);
  request.writeUInt16LE(5, 0);
  request.writeUInt32LE(0x8000_0000, 4); // ATTR_CMN_RETURNED_ATTRS
  request.writeUInt32LE(0x8, 20); // ATTR_CMNEXT_PRIVATESIZE, under FSOPT_ATTR_CMN_EXTENDED
  const reply = Buffer.alloc(64);
  // FSOPT_ATTR_CMN_EXTENDED | FSOPT_PACK_INVAL_ATTRS | FSOPT_NOFOLLOW
  if ((await onWorker(getattrlist, file, request, reply, reply.length, 0x20 | 0x8 | 0x1)) !== 0)
    throw new Error(`getattrlist of ${file} failed`);
  // The length (4), the returned attribute set (20), then the size.
  return Number(reply.readBigUInt64LE(24));
}

/** One entry of a folder, and for a file how many names it has and what the disk holds for it. */
export type FolderEntry = {
  name: string;
  kind: "file" | "folder" | "other";
  inode: bigint;
  links: number;
  bytes: number;
  /** Whether `bytes` leaves out the blocks a clone shares; a disk without clones does not say. */
  unshared: boolean;
};

const ENTRIES_BUFFER_BYTES = 256 * 1024;

/**
 * Every entry of the open folder `fd`, read in bulk (getattrlistbulk(2)): one call answers
 * hundreds of files, where a call for each takes minutes on a large working copy.
 */
export async function folderEntries(fd: number): Promise<FolderEntry[]> {
  const getattrlistbulk = call(
    // i18n-exempt: a C declaration koffi binds, never shown to a person
    "int getattrlistbulk(int dirfd, void *attrList, void *attrBuf, size_t attrBufSize, uint64_t options)",
  );
  const request = Buffer.alloc(24);
  request.writeUInt16LE(5, 0);
  request.writeUInt32LE(0x8200_0009, 4); // ATTR_CMN_RETURNED_ATTRS | FILEID | OBJTYPE | NAME
  request.writeUInt32LE(0x5, 16); // ATTR_FILE_LINKCOUNT | ATTR_FILE_ALLOCSIZE
  request.writeUInt32LE(0x8, 20); // ATTR_CMNEXT_PRIVATESIZE, under FSOPT_ATTR_CMN_EXTENDED
  const reply = Buffer.alloc(ENTRIES_BUFFER_BYTES);
  const entries: FolderEntry[] = [];
  for (;;) {
    // FSOPT_ATTR_CMN_EXTENDED | FSOPT_PACK_INVAL_ATTRS: every record holds every field, in one layout.
    const count = await onWorker(getattrlistbulk, fd, request, reply, reply.length, 0x20 | 0x8);
    if (count < 0) throw new Error("getattrlistbulk failed");
    if (count === 0) return entries;
    let at = 0;
    for (let index = 0; index < count; index++) {
      // The length (4), the returned set's five groups (20), then the fields asked for, packed.
      const forkReturned = reply.readUInt32LE(at + 20);
      const name = at + 24 + reply.readInt32LE(at + 24);
      const nameLength = reply.readUInt32LE(at + 28);
      const type = reply.readUInt32LE(at + 32);
      const unshared = (forkReturned & 0x8) !== 0;
      entries.push({
        // The length counts the name's closing NUL.
        name: reply.toString("utf8", name, name + nameLength - 1),
        kind: type === 1 ? "file" : type === 2 ? "folder" : "other",
        inode: reply.readBigUInt64LE(at + 36),
        links: reply.readUInt32LE(at + 44),
        bytes: Number(reply.readBigInt64LE(at + (unshared ? 56 : 48))),
        unshared,
      });
      at += reply.readUInt32LE(at);
    }
  }
}

const XATTR_NOFOLLOW = 0x0001;

/** Whether `path` carries the extended attribute `name`. */
export function hasAttribute(path: string, name: string): boolean {
  const getxattr = call(
    // i18n-exempt: a C declaration koffi binds, never shown to a person
    "int64_t getxattr(const char *path, const char *name, void *value, size_t size, uint32_t position, int options)",
  );
  return getxattr(path, name, null, 0, 0, XATTR_NOFOLLOW) >= 0;
}
