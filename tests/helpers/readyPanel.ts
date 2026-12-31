import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PREVIEWS } from "../../scripts/registry/inside.mjs";
import { pngOf } from "./pngs";
import { AUTHOR } from "./shareGitHub";

const CLOCK = join(process.cwd(), "tests/fixtures/personal-skills/tokyo-clock");

/**
 * The clock panel's folder as its share task leaves the copy: a version, the author's login, a license
 * and both pictures. `files` go in beside or in place of those.
 */
export function readyPanel(
  /** Holds the folder, which takes the panel's own name. */
  parent: string,
  {
    version = "1.0.0",
    files = {},
  }: { version?: string; files?: Record<string, string | Buffer> } = {},
): string {
  const dir = join(parent, "tokyo-clock");
  cpSync(CLOCK, dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const ready: Record<string, string | Buffer> = {
    "manifest.json": `${JSON.stringify({ ...manifest, name: AUTHOR.login, version }, null, 2)}\n`,
    LICENSE: "MIT License\n\nCopyright octocat\n",
    ...Object.fromEntries(PREVIEWS.map((name, shade) => [name, pngOf(640, 460, { shade })])),
    ...files,
  };
  for (const [path, bytes] of Object.entries(ready)) writeFileSync(join(dir, path), bytes);
  return dir;
}
