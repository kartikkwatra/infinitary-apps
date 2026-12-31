import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { claimStagingFolder, STAGED_FOLDER, type StagingFolder } from "./stagingFolders";

/**
 * The rules (INF-2054, and outside issue #3133): two open sessions never share
 * a staging folder, and a conversation that opens while no open session holds
 * its folder gets the same path each time, empty.
 *
 * A bounded check: every order of up to five steps, each opening one of two
 * conversations of one task or closing one of its open sessions, where a
 * close may be told twice.
 */
type Step = { open: string } | { close: number };

const CONVERSATIONS = ["0197a3c2-first", "0197a3c2-second"];

function* orders(longest: number, open: number[] = [], opened = 0): Generator<Step[]> {
  yield [];
  if (longest === 0) return;
  for (const conversation of CONVERSATIONS)
    for (const rest of orders(longest - 1, [...open, opened], opened + 1))
      yield [{ open: conversation }, ...rest];
  for (const close of open)
    for (const rest of orders(
      longest - 1,
      open.filter((one) => one !== close),
      opened,
    ))
      yield [{ close }, ...rest];
}

it("gives a reopened conversation its own path again and no two open sessions one folder", async () => {
  const base = scratchDir("infinitary-staging-orders-");
  let n = 0;
  let checked = 0;
  for (const steps of orders(5)) {
    const recordDir = join(base, String(n++));
    const claims: { conversation: string; folder: StagingFolder }[] = [];
    const open = new Set<number>();
    const label = JSON.stringify(steps);
    for (const step of steps) {
      if ("close" in step) {
        claims[step.close]?.folder.release();
        open.delete(step.close);
        continue;
      }
      // An earlier session's owner may say it ended once more, late.
      for (const [at, claim] of claims.entries()) if (!open.has(at)) claim.folder.release();
      const folder = await claimStagingFolder(recordDir, step.open);
      const named = join(recordDir, STAGED_FOLDER, step.open);
      const held = [...open].some((at) => claims[at]?.folder.dir === named);
      if (!held) expect(folder.dir, label).toBe(named);
      expect(existsSync(folder.dir), label).toBe(false);
      mkdirSync(folder.dir, { recursive: true });
      writeFileSync(join(folder.dir, "SKILL.md"), String(claims.length));
      open.add(claims.length);
      claims.push({ conversation: step.open, folder });
      const dirs = [...open].map((at) => claims[at]?.folder.dir);
      expect(new Set(dirs).size, label).toBe(dirs.length);
      for (const dir of dirs) expect(existsSync(join(dir ?? "", "SKILL.md")), label).toBe(true);
      expect(readdirSync(join(recordDir, STAGED_FOLDER)).length, label).toBe(dirs.length);
      checked++;
    }
    for (const claim of claims) claim.folder.release();
  }
  expect(checked).toBeGreaterThan(0);
});

it("never takes a folder outside the record from an id its file holds", async () => {
  const recordDir = scratchDir("infinitary-staging-id-");
  for (const id of ["../../elsewhere", "..", "a/b", "a\\b", ""]) {
    const { dir, release } = await claimStagingFolder(recordDir, id);
    expect(join(dir, "..")).toBe(join(recordDir, STAGED_FOLDER));
    expect(dir).not.toContain("..");
    release();
  }
});
