import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * The browser door's packed copy of the window's own files
 * (docs/browser-door.md, "The files a browser keeps"): what the build writes
 * (`scripts/browser-copy.ts`) and the door answers with.
 *
 * Every file is served under a folder named by the whole copy's contents, so
 * a browser may keep one for good: files import each other by relative
 * names, and a name of its own for each would mean rewriting them all.
 *
 * This module imports nothing by an alias, since the build's own
 * configuration loads it before aliases exist.
 */

/** Where the door serves the copy: `/app/<id>/<path>`. */
export const BROWSER_COPY_PATH = "/app/";

/** The copy's list of its files, beside them. */
export const BROWSER_COPY_LIST = "files.json";

/** The page's entry within the copy. */
export const BROWSER_COPY_BRIDGE = "web/bridge.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);

export const browserCopySchema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  /**
   * Each file by its path under the folder. A packed one is Brotli in the
   * copy, at that path and `.br`; any other is the window's own file as built.
   */
  files: z.record(
    z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_./-]*$/),
    z.strictObject({
      packed: z.boolean(),
      /** Of the bytes on disk, which the door checks before it lets a browser keep them. */
      sha256: digest,
    }),
  ),
});
export type BrowserCopy = z.infer<typeof browserCopySchema>;

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The folder's name: another one whenever a file's name or bytes change. */
export function browserCopyId(files: BrowserCopy["files"]): string {
  const lines = Object.entries(files)
    .map(([path, file]) => `${path} ${file.sha256}\n`)
    .sort();
  return sha256(Buffer.from(lines.join(""))).slice(0, 32);
}

/**
 * Whether an Accept-Encoding header takes Brotli. Only a browser that names
 * it does: over plain http Safari leaves it out.
 */
export function takesBrotli(header: string | undefined): boolean {
  for (const part of (header ?? "").split(",")) {
    const [coding, ...parameters] = part.split(";").map((each) => each.trim().toLowerCase());
    if (coding !== "br") continue;
    const weight = parameters.find((each) => each.startsWith("q="));
    return weight === undefined || Number(weight.slice(2)) > 0;
  }
  return false;
}
