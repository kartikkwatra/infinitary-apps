import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { splitDialAddress } from "@shared/devices";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILDER, helperHomeFixture } from "../../../tests/helpers/helperHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { forwardSocket } from "../../../tests/helpers/socketForward";
import { claimLink } from "../devices/dial";
import { JoinedHome } from "../devices/joinedHome";
import { configureBundledGit } from "../hostEnv";
import { type JobExit, JobManager } from "../jobs/jobManager";
import { keepWorkBelowUi } from "../workPriority";
import { deleteTree } from "../workspace/deleteTree";
import { git, writeGitBlob } from "../workspace/git";
import { HomeRoute } from "./route";
import { startHelper } from "./run";

// What runs below the UI says so in its own environment, and keeps its real clamp.
const CLAMPED_ENV = vi.hoisted(() => "INFINITARY_TEST_CLAMPED");
const clamped = vi.hoisted((): string[] => []);
vi.mock("../utilityQos", async (importOriginal) => {
  const real = await importOriginal<typeof import("../utilityQos")>();
  return {
    ...real,
    atUtilityQos: (file: string, args: readonly string[]) => {
      clamped.push(file);
      const command = real.atUtilityQos(file, args);
      return {
        file: "/usr/bin/env",
        args: [`${CLAMPED_ENV}=below`, command.file, ...command.args],
      };
    },
  };
});

const { home, runs, forwards } = helperHomeFixture();

afterEach(() => {
  configureBundledGit(undefined);
  keepWorkBelowUi(true);
});

/** Where each of the work's programs runs now: below the UI, or at the run's own priority. */
async function priorities() {
  const dir = scratchDir("infinitary-work-priority-");
  const binary = join(dir, "git");
  const says = `echo "\${${CLAMPED_ENV}:-own}"`;
  writeFileSync(binary, `#!/bin/sh\n${says}\n`);
  chmodSync(binary, 0o755);
  configureBundledGit({ dir, binary, env: {}, shimDir: dir });
  const blob = join(dir, "blob");
  await writeGitBlob(dir, "HEAD:notes.md", blob);
  const exit = await new Promise<JobExit>((resolve, reject) => {
    new JobManager({ onExit: resolve })
      .run({ ownerId: "t1", command: says, cwd: dir, background: true })
      .catch(reject);
  });
  return {
    git: await git(dir, ["status"]),
    blob: readFileSync(blob, "utf8").trim(),
    command: exit.tail.trim(),
  };
}

const BELOW = { git: "below", blob: "below", command: "below" };
const OWN = { git: "own", blob: "own", command: "own" };

// #3172: beside other work on a busy separate Mac, each low-priority git waited its turn, and a
// merge card runs hundreds. INF-255, the captain's choice: "Keep low priority for another user on
// your own Mac".
describe("the priority of the work a computer runs for its home", () => {
  it.each([
    { where: "a separate Mac", locality: "elsewhere", from: BELOW, to: OWN },
    { where: "another user on the home's own Mac", locality: "this-mac", from: BELOW, to: BELOW },
  ] as const)(
    "runs the app's git and crewmates' commands alike on $where, as the home's welcome says",
    async ({ locality, from, to }) => {
      const at = await home();
      const forward = await forwardSocket(splitDialAddress(at.at)?.port ?? 0);
      forwards.push(forward);
      const { link } = at.pairing.invite(
        { kind: "work" },
        { remoteLogin: "builder@mini.local", via: "ssh", locality },
      );
      await at.connection().settled();
      const grant = await claimLink(
        link,
        { kind: "work", name: "Mac mini", user: BUILDER },
        { target: { socket: forward.socket } },
      );
      const dataDir = scratchDir("infinitary-helper-");
      new JoinedHome(dataDir).join(grant, Date.now());

      const start = () => {
        const started = startHelper({ dataDir, say: () => {}, retryMs: [20] });
        if (!started.ok) throw new Error(started.reason);
        runs.push(started.run);
        return started.run;
      };
      // Through the home's SSH connection the grant alone reads the home's own Mac.
      keepWorkBelowUi(false);
      const first = start();
      expect(await priorities()).toEqual(from);

      const route = new HomeRoute(dataDir);
      route.publish(route.begin(), {
        socket: forward.socket,
        homeKey: grant.homeKey,
        deviceId: grant.deviceId,
      });
      await expect.poll(() => first.state().contact).toBe("in-reach");
      expect(await priorities()).toEqual(to);
      first.stop();
      await first.ended;

      // The grant keeps the word, so the next run has it before its home answers.
      await at.quit();
      keepWorkBelowUi(to === OWN);
      start();
      expect(await priorities()).toEqual(to);

      // Deleting a folder stays below the UI on both.
      const old = scratchDir("infinitary-work-priority-old-");
      mkdirSync(join(old, "node_modules"));
      clamped.length = 0;
      await deleteTree(old);
      expect(clamped).toEqual(["rm"]);
    },
  );
});
