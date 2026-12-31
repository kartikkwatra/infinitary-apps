import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ResolveClaudeSettings } from "../../src/core/claude/claudeAccess";
import { HomeHooks } from "../../src/core/hooks/homeHooks";
import type { CrewHooks } from "../../src/core/hooks/hookStep";
import { openInMemoryDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { scratchDir } from "./scratchDirs";

/**
 * One person's hooks on disk, as docs/hooks.md, "Where hooks come from",
 * reads them: a home with its Claude Code user settings, one project with
 * its own, and a crewmate's working copy, over the real saved record.
 */
export function personHooks() {
  const root = scratchDir("inf-person-hooks-");
  const home = join(root, "home");
  const project = { id: "shop", name: "shop", path: join(home, "code", "shop") };
  const work = join(root, "work");
  for (const folder of [join(home, ".claude"), join(project.path, ".claude"), work])
    mkdirSync(folder, { recursive: true });
  const db = openInMemoryDatabase();
  const settings = new SettingsStore(db);
  const userFile = join(home, ".claude", "settings.json");
  const projectFile = join(project.path, ".claude", "settings.json");
  let userHooks: unknown;
  const resolve: ResolveClaudeSettings = async () => ({
    effective: {},
    provenance: {},
    sources: [{ source: "user" as never, settings: { hooks: userHooks } as never, path: userFile }],
  });
  return {
    home,
    project,
    work,
    settings,
    userFile,
    /** The approvals as they sit in the record, before this build reads them. */
    savedApprovals(): unknown[] {
      const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("crew-hooks");
      return JSON.parse((row as { value: string }).value).approved;
    },
    /** Writes a file and its folder, and answers its path. */
    file(path: string, text: string, mode = 0o644): string {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text, { mode });
      return path;
    },
    writeUser(hooks: unknown): void {
      userHooks = hooks;
      writeFileSync(userFile, JSON.stringify({ hooks }));
    },
    writeProject(hooks: unknown): void {
      writeFileSync(projectFile, JSON.stringify({ hooks }));
    },
    /** The home's hooks as a start of the app opens them, over what is saved. */
    open(): HomeHooks {
      return new HomeHooks({
        saved: { get: () => settings.getHooks(), set: (next) => settings.setHooks(next) },
        copies: join(root, "userData", "hooks", "files"),
        home,
        projects: () => [project],
        now: () => 1_000,
        resolve,
      });
    },
  };
}

/** What a crewmate on this project runs at each call, on the home itself. */
export function crewOf(hooks: HomeHooks, projectId: string | null = null): CrewHooks {
  return {
    runs: () => hooks.runsFor(projectId),
    context: { copies: hooks.copies(), owner: "task-1" },
    sessionId: () => "session-1",
  };
}

/** Turns on every listed hook that can run, as the person's clicks do. */
export async function turnOnAll(hooks: HomeHooks): Promise<void> {
  await hooks.change({ kind: "enabled", enabled: true });
  for (const { hook } of (await hooks.view()).rows)
    if (!hook.notRun)
      await hooks.change({ kind: "on", id: hook.id, fingerprint: hook.fingerprint });
}
