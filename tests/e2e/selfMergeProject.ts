/**
 * A hosted project that merges on its own, as the project registry saves one.
 * @journey-area src/core/workspace/
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../../src/core/storage/db";
import { RepoRegistry } from "../../src/core/workspace/repoRegistry";
import { seedProject } from "./projectSeed";

export const git = (...args: string[]) =>
  execFileSync("git", args, { stdio: "pipe" }).toString().trim();

/** A project whose origin is on GitHub while every push lands on a bare repository here. */
export function seedMeterlab(userDataDir: string, mergeNotes = true): string {
  const bare = join(userDataDir, "github-meterlab.git");
  git("init", "--bare", "--initial-branch=main", bare);
  const dir = join(userDataDir, "meterlab");
  const origin = "https://github.com/octo/meterlab.git";
  git("init", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  // e2e-fixture: input -- Author the real project files this journey commits, preserves or merges.
  writeFileSync(
    join(dir, ".github/workflows/verify.yml"),
    "name: verify\non:\n  workflow_dispatch:\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo verified\n",
  );
  git("-C", dir, "add", ".github/workflows/verify.yml");
  git("-C", dir, "commit", "-m", "chore: seed verification");
  git("-C", dir, "remote", "add", "origin", origin);
  git("-C", dir, "config", `url.${bare}.insteadOf`, origin);
  git("-C", dir, "push", "origin", "HEAD:refs/heads/main");
  // Direct-pr, autonomy ON (1): the project's own setting merges on its own.
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: dir,
    name: "meterlab",
    setupKind: "clone",
    origin: origin,
    runsOn: null,
    delivery: "direct-pr",
    autonomy: true,
    rigor: "quick",
    addedAt: 1,
  });
  if (!mergeNotes) new RepoRegistry(db, userDataDir).configure("repo-meterlab", { mergeNotes });
  db.close();
  return bare;
}
