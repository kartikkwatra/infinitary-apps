import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { commandOf } from "./runRecords";

/**
 * INA-42: "earlier runs of the same command" are other tasks' runs too, each in
 * a git worktree of its own. Real waiting programs, read from /proc as the
 * line reads a wrapper; only Linux gives a program's arguments that way.
 */
const waiting: { kill: () => void }[] = [];
afterEach(() => {
  for (const child of waiting.splice(0)) child.kill();
});

const wrapper = async (cwd: string, ...command: string[]) => {
  const args = ["-e", "process.stdout.write('up');setInterval(()=>{},1000)", "--", ...command];
  const child = spawn(process.execPath, args, { cwd, stdio: ["ignore", "pipe", "ignore"] });
  waiting.push(child);
  await new Promise((resolve) => child.stdout.once("data", resolve));
  return commandOf(child.pid ?? 0);
};

describe.runIf(process.platform === "linux")("the command a waiting run is recorded by", () => {
  it("is the same in every worktree of a project, and no other command's, folder's or project's", async () => {
    const root = scratchDir("load-command-");
    const project = (name: string) => {
      const dir = join(root, name);
      const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args]);
      mkdirSync(join(dir, "app"), { recursive: true });
      git("init", "-q");
      git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
      return { dir, git };
    };
    const one = project("one");
    const two = project("two");
    const [a, b] = [join(root, "task-a"), join(root, "task-b")];
    for (const dir of [a, b]) {
      one.git("worktree", "add", "-q", "--detach", dir);
      mkdirSync(join(dir, "app"));
    }
    const first = await wrapper(a, "node", join(a, "run.js"), "--all");
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await wrapper(b, "node", join(b, "run.js"), "--all")).toBe(first);
    const others = [
      await wrapper(b, "node", join(b, "run.js"), "--one"),
      await wrapper(join(b, "app"), "node", join(b, "run.js"), "--all"),
      await wrapper(two.dir, "node", join(two.dir, "run.js"), "--all"),
    ];
    expect(new Set([first, ...others]).size).toBe(4);
  });
});
