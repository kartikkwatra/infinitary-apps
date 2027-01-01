import { realpathSync } from "node:fs";
import { copyFile, readdir, symlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/**
 * A native program of the test's own: a copy of this Node at `program`. A Node
 * built against a shared libnode, as Homebrew's is, looks for it beside
 * itself, so it is linked there; without it the loader aborts the copy.
 */
export async function copyNode(program: string): Promise<void> {
  await copyFile(process.execPath, program);
  const libraries = resolve(realpathSync(process.execPath), "../../lib");
  for (const name of await readdir(libraries).catch(() => []))
    if (name.startsWith("libnode.")) {
      await symlink(join(libraries, name), join(dirname(program), name));
    }
}
