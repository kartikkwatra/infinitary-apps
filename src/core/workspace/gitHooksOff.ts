import { runGitProcess } from "./gitProcess";
import { gitStarts } from "./gitStarts";

/**
 * How the app's own git steps skip the hooks a person has: a commit, a push
 * or a new working copy of the app's must not stall or fail on them, while a
 * crewmate's git obeys them (docs/forge.md, "Hooks").
 *
 * `core.hooksPath` turns off hook files on every git, and nothing else. Git
 * 2.54 brought in hooks set in the configuration, `hook.<name>.event`, which
 * it does not reach. From 2.55 `hook.<event>.enabled=false` turns off every
 * hook of an event, unless the configuration has a `command` or `parallel`
 * under that event's name: a known exception, since naming each hook there
 * would start a second git for every command. Git 2.54 itself reads that key
 * as a hook called `<event>`, so there each configured hook is turned off by
 * its own name. An older git ignores both.
 */

/**
 * Every event git runs hooks for, as githooks(5) lists them: the same in
 * 2.54.0, 2.55.0 and 2.56.1. An event a later git adds belongs here.
 */
const GIT_HOOK_EVENTS = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "fsmonitor-watchman",
  "p4-changelist",
  "p4-prepare-changelist",
  "p4-post-changelist",
  "p4-pre-submit",
  "post-index-change",
] as const;

/** The `GIT_CONFIG_PARAMETERS` entries that turn hooks off without reading what is configured. */
export const HOOKS_OFF: readonly string[] = [
  "'core.hooksPath=/dev/null'",
  ...GIT_HOOK_EVENTS.map((event) => `'hook.${event}.enabled=false'`),
];

/**
 * The entry that turns one configured hook off. The key is quoted apart from
 * its value, since a name may hold an `=`, which would end the key in the
 * one-piece form.
 */
function namedHookOff(name: string): string {
  return `'hook.${name.replace(/'/g, "'\\''")}.enabled'='false'`;
}

/**
 * How long an answer about the search path's git stands: the computer's
 * package manager can put another version there while the app runs.
 */
const VERSION_STANDS_MS = 10 * 60 * 1000;

/** By search path, whether its git needs each hook named; a read that failed is not kept. */
const byName = new Map<string, Promise<boolean>>();

function needsNames(path: string, env: () => NodeJS.ProcessEnv): Promise<boolean> {
  const known = byName.get(path);
  if (known) return known;
  const reading = gitStarts
    .start(() => runGitProcess("git", ["--version"], { env: env(), maxBuffer: 64 * 1024 }))
    .then(
      (said) => {
        setTimeout(() => byName.delete(path), VERSION_STANDS_MS).unref();
        return /^git version 2\.54\b/.test(said);
      },
      () => {
        byName.delete(path);
        // Names are safe for a git of unknown version: a newer one turns the same hooks off
        // twice, and one before 2.31 refuses the form they take, so it runs no hook.
        return true;
      },
    );
  byName.set(path, reading);
  return reading;
}

/**
 * The entries a git from the search path needs beside `HOOKS_OFF`: on 2.54,
 * one for each hook the configuration read from `repoDir` sets. Each read
 * waits its turn among the app's git starts, as the command itself does.
 */
export async function searchPathHooksOff(
  repoDir: string,
  options: { path: string; env: () => NodeJS.ProcessEnv; signal?: AbortSignal },
): Promise<string[]> {
  const { path, env, signal } = options;
  if (!(await needsNames(path, env))) return [];
  const listed = await gitStarts
    .start(() =>
      runGitProcess(
        "git",
        ["-C", repoDir, "config", "--null", "--name-only", "--get-regexp", "^hook\\..*\\.event$"],
        { env: env(), maxBuffer: 1024 * 1024, ...(signal ? { signal } : {}) },
      ),
    )
    .catch((error: Error & { code?: unknown }) => {
      // Git ends 1 when no hook is set. Any other failure fails the command, which would run the hooks.
      if (error.code === 1) return "";
      throw error;
    });
  const names = listed
    .split("\0")
    .filter(Boolean)
    .map((key) => key.slice("hook.".length, -".event".length));
  return [...new Set(names)].map(namedHookOff);
}
