import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { expect, it, vi } from "vitest";
import { copyWhole, holdCopy } from "../../../tests/helpers/copyInUse";
import {
  adoptHere,
  commit,
  feed,
  gitProject,
  model,
  placedWorldHooks,
  world,
} from "../../../tests/helpers/placedWorld";
import { CONTRACT_CHANGES } from "../connection/contractChanges";
import { git } from "../workspace/git";
import { keptRefFor } from "../workspace/workspaceRefs";

/**
 * Intent (#3565, "App change"): when the link to a computer that runs work
 * comes back, a working copy a program there is using stays whole, the feed
 * says it is in use and will be tried again, and a later return of the link
 * removes it. Real git on both sides; on Windows a real program works in it.
 */

// Integration budget (docs/test-cohorts/copy-in-use.md): real git on both sides, and on Windows a program's start.
vi.setConfig({ testTimeout: 120_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: () => Date.now(), reset: () => {} });

const POLL = { timeout: 30_000 };

/** A copy there with unmerged work and an ignored file, for a task that then ends as `ends` says while the link is down. */
async function heldThere(ends: "purged" | "closed", changes?: readonly string[]) {
  const project = await gitProject();
  const at = await world(() => project.forge(Buffer.alloc(0)), changes ? { changes } : {});
  const home = at.home();
  const { repo } = await adoptHere(home.repos, project.home);
  model([{ text: "Started on the footer." }]);
  await at.start("t-used", "Make the footer blue.", repo.id);
  await expect.poll(() => home.tasks.get("t-used")?.activity, POLL).toBe("idle");
  const work = at.folders("t-used").work;
  const branch = home.tasks.get("t-used")?.branch;
  writeFileSync(join(work, ".gitignore"), ".env\n");
  await commit(work, "feat: a blue footer");
  writeFileSync(join(work, ".env"), "PORT=4000\n");
  const drop = async () => {
    await home.drop();
    await expect.poll(() => home.devices.inReach(at.deviceId), POLL).toBe(false);
  };
  await drop();
  if (ends === "purged") await home.supervisor.purgeAllTasks();
  else await home.supervisor.settling.settle.settleTask("t-used", "discard", undefined, "captain");
  const free = await holdCopy(work);
  const said = () => feed(home).filter((line) => line.includes("in use"));
  return { at, home, project, work, branch, drop, free, said };
}

it("leaves a copy no task here explains whole while a program there is in it, says so once, and removes it at a later return with what was written meanwhile", async () => {
  const { at, home, project, work, branch, drop, free, said } = await heldThere("purged");
  const before = await copyWhole(work);
  const line = `Mac mini keeps 1 working copy that is in use, so nothing in it was deleted: ${branch}. The app tries again the next time Mac mini reconnects.`;

  await home.listen();
  await expect.poll(said, POLL).toEqual([line]);
  expect(await copyWhole(work)).toEqual(before);

  // The program goes on writing, so the work saved here first is not all of it.
  writeFileSync(join(work, "notes.txt"), "still thinking\n");
  await drop();
  await free();
  await home.listen();
  await expect.poll(() => at.holds(), POLL).toEqual({ tasks: [], workingCopies: [] });
  expect(await git(project.home, ["show", `${keptRefFor("t-used")}:notes.txt`])).toBe(
    "still thinking",
  );
  expect(said()).toEqual([line]);
});

it("keeps a closed task's copy whole while a program there is in it, tells it, and removes it at a later return", async () => {
  const { at, home, work, drop, free, said } = await heldThere("closed");
  const before = await copyWhole(work);
  const kept = () => home.tasks.timeline("t-used").filter((event) => event.data?.kept === true);

  await home.listen();
  await expect.poll(kept, POLL).toMatchObject([
    {
      feed: true,
      text: "working copy kept - a program is using it, so nothing in it was deleted; the app tries again each time it opens",
    },
  ]);
  expect(await copyWhole(work)).toEqual(before);
  expect(home.tasks.get("t-used")?.workspaceState).toBe("present");

  // Its conversation there has closed by now, so this return lists the copy by its task.
  await drop();
  await home.listen();
  await expect
    .poll(said, POLL)
    .toContain(
      'Mac mini keeps 1 working copy that is in use, so nothing in it was deleted: "website". The app tries again the next time Mac mini reconnects.',
    );
  expect(await copyWhole(work)).toEqual(before);
  expect(kept()).toHaveLength(1);

  await drop();
  await free();
  await home.listen();
  await expect.poll(() => home.tasks.get("t-used")?.workspaceState, POLL).toBe("removed");
  expect(at.holds().workingCopies).toEqual([]);
});

it("keeps the copy whole for a home that does not ask why it stays", async () => {
  // A computer whose hello does not list the change is never sent `tellInUse`, so it refuses in words.
  const { home, work, free, drop, at } = await heldThere(
    "closed",
    CONTRACT_CHANGES.names.filter((name) => name !== "working-copy-in-use"),
  );
  const before = await copyWhole(work);
  await home.listen();
  await expect
    .poll(() => home.tasks.timeline("t-used").filter((event) => event.data?.kept === true), POLL)
    .toHaveLength(1);
  expect(await copyWhole(work)).toEqual(before);
  await drop();
  await free();
  await home.listen();
  await expect.poll(() => at.holds().workingCopies, POLL).toEqual([]);
});

it("removes the copy a moved task left there at a later return, with what a program wrote in it meanwhile", async () => {
  const project = await gitProject();
  const at = await world(() => project.forge(Buffer.alloc(0)), { runsHere: true });
  const home = at.home();
  const { repo } = await adoptHere(home.repos, project.home);
  model([{ text: "Started on the footer." }]);
  await at.start("t-used", "Make the footer blue.", repo.id);
  await expect.poll(() => home.tasks.get("t-used")?.activity, POLL).toBe("idle");
  const work = at.folders("t-used").work;
  await expect
    .poll(() => home.tasks.get("t-used")?.shape?.home_copy?.sha, POLL)
    .toBe(await git(work, ["rev-parse", "HEAD"]));
  writeFileSync(join(work, "notes.txt"), "still thinking\n");
  const drop = async () => {
    await home.drop();
    await expect.poll(() => home.devices.inReach(at.deviceId), POLL).toBe(false);
  };
  await drop();
  expect(
    await home.supervisor.moves.requestComputerMove(
      "t-used",
      RUNS_ON_THIS_MAC,
      "captain",
      [],
      true,
    ),
  ).toMatchObject({ ok: true });
  await expect.poll(() => home.tasks.get("t-used")?.shape?.computer_move, POLL).toBeUndefined();
  await home.supervisor.sessions.interruptCrewmate("t-used", "cancel");
  const free = await holdCopy(work);
  const before = await copyWhole(work);
  const left = () => home.tasks.get("t-used")?.shape?.away_copies?.[0]?.kept;

  await home.listen();
  await expect
    .poll(() => feed(home).filter((line) => line.includes("in use")), POLL)
    .toHaveLength(1);
  expect(await copyWhole(work)).toEqual(before);
  const first = left()?.sha;
  expect(left()?.removed).toBeUndefined();

  writeFileSync(join(work, "notes.txt"), "thought it through\n");
  await drop();
  await free();
  await home.listen();
  await expect.poll(() => left()?.removed, POLL).toBeDefined();
  expect(existsSync(work)).toBe(false);
  expect(left()?.sha).not.toBe(first);
  expect(await git(project.home, ["rev-parse", left()?.ref ?? ""])).toBe(left()?.sha);
  expect(await git(project.home, ["show", `${left()?.ref}:notes.txt`])).toBe("thought it through");
});

it("keeps the copy an ordinary move left there while a program is in it, and saves here what was written meanwhile before a later try removes it", async () => {
  const project = await gitProject();
  const at = await world(() => project.forge(Buffer.alloc(0)));
  const home = at.home();
  const { repo } = await adoptHere(home.repos, project.home);
  model([{ text: "Started on the footer." }]);
  await at.start("t-used", "Make the footer blue.", repo.id);
  await expect.poll(() => home.tasks.get("t-used")?.activity, POLL).toBe("idle");
  const work = at.folders("t-used").work;
  const free = await holdCopy(work);
  const before = await copyWhole(work);
  // The move's own time, the same on each try of it.
  const movedAt = 1_797_600_000_000;
  const retire = () => home.placed.retireMoved(at.deviceId, "t-used", movedAt);

  await expect(retire()).rejects.toThrow();
  expect(await copyWhole(work)).toEqual(before);
  // Nothing in it was unmerged yet, and still a home that restarts now must find that it stayed.
  const ref = `refs/infinitary/away-copy/t-used/${movedAt}`;
  expect(await git(project.home, ["for-each-ref", "--format=%(refname)", ref])).toBe(ref);

  writeFileSync(join(work, "notes.txt"), "thought it through\n");
  await free();
  expect(await retire()).toBe(ref);
  expect(existsSync(work)).toBe(false);
  expect(await git(project.home, ["show", `${ref}:notes.txt`])).toBe("thought it through");
});
