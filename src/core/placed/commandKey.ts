import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { git } from "../workspace/git";

/** The command of one folder of one repository, whichever of its working copies runs it. */
export async function commandOf(cwd: string, digest: string) {
  const [top, common] = (
    await git(cwd, ["rev-parse", "--show-toplevel", "--git-common-dir"])
  ).split("\n") as [string, string];
  const folder = relative(await realpath(top), await realpath(cwd));
  const key = createHash("sha256")
    .update([await realpath(resolve(cwd, common)), folder, digest].join("\0"))
    .digest("hex");
  return { top: resolve(top), key };
}
