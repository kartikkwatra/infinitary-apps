import type { BatchChange } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { failed, passed, REPO, running, setup } from "../../../tests/helpers/batchesHarness";
import { ForgeError } from "../forge";
import { FIX_WAIT_READ_MS, failureReason } from "./fixWait";

// Intent: the approved plan for a batch that waited hours in silence after its fix was approved:
// "when safe and truly idle, request one ordinary pass through the existing owner; reconcile the
// remote head and any uncertain effect first; never launch a competing pass, replace an early run";
// and "distinguish pending, running, phase progress, error and uncertain remote effects". Who
// hears it, and how often, is `ownBatches.fixWait.test.ts`.

const MINUTE = 60_000;
const PARSER: BatchChange = {
  taskId: "t-parser",
  branch: "fm/task-parser",
  head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  title: "fix(parser): read dates with a time zone",
  body: "- Dates with a time zone are read as written.",
  at: 1_000,
};
const EXPORT: BatchChange = {
  taskId: "t-export",
  branch: "fm/task-export",
  head: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  title: "feat(export): add a CSV export",
  body: "- A report exports as CSV.",
  at: 2_000,
};
const FIX: BatchChange = {
  taskId: "t-fix",
  branch: "fm/task-fix",
  head: "3c2b1a0918f7e6d5c4b3a2918070f6e5d4c3b2a1",
  title: "fix(export): read dates through the parser's new form",
  body: "- The export reads dates as the parser now writes them.",
  at: 7_000,
};

type Home = ReturnType<typeof setup>;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

async function heldForFix(options: Parameters<typeof setup>[1] = {}) {
  const home = setup(undefined, options);
  home.approve(PARSER);
  home.approve(EXPORT);
  await home.pass();
  home.host.report([passed("build"), failed("unit-tests")]);
  await home.pass();
  expect(await home.batches.declareFix(REPO, FIX.taskId, FIX.head)).toBeUndefined();
  await home.pass();
  return home;
}

/** The fix goes in line, and the pass that approval asks for is lost. */
async function approveUnheard(home: Home, fix = FIX) {
  const lost = vi.spyOn(home.batches, "pass").mockResolvedValue(undefined);
  await home.approve(fix);
  await settle();
  lost.mockRestore();
}

async function lookAfter(home: Home, ms: number) {
  await settle();
  home.advance(ms);
  home.batches.lookAtFixes();
  await settle();
  await settle();
}

describe("an approved fix that stops moving", () => {
  it("gets one ordinary pass once nothing runs and the branch holds the held version", async () => {
    const home = await heldForFix();
    await approveUnheard(home);
    const pushes = home.heard.pushes.length;
    await lookAfter(home, 4 * MINUTE);
    expect(home.heard.fixStopped).toEqual([]);
    expect(home.members()).toEqual(["t-parser", "t-export"]);

    // No pass but the one the look asks for.
    await lookAfter(home, 2 * MINUTE);
    await vi.waitFor(() => expect(home.members()).toContain("t-fix"));
    expect(home.heard.fixStopped).toMatchObject([
      { cause: "quiet", state: "idle", stage: "waiting", asked: true, passes: 0 },
    ]);
    expect(home.members()).toEqual(["t-parser", "t-export", "t-fix"]);
    expect(home.heard.pushes).toHaveLength(pushes + 1);
    await lookAfter(home, 10 * MINUTE);
    expect(home.heard.fixStopped).toHaveLength(1);
  });

  it("takes the fix onto the default branch as it moved during the wait, with the pass it asks for", async () => {
    const home = await heldForFix();
    await approveUnheard(home);
    const moved = "2b4d6f8a0c1e3a5c7e9b1d3f5a7c9e1b3d5f7a9c";
    expect(home.open().base).not.toBe(moved);
    home.host.branches.set("main", moved);
    await lookAfter(home, 6 * MINUTE);
    await vi.waitFor(() => expect(home.members()).toEqual(["t-parser", "t-export", "t-fix"]));
    expect(home.open().base).toBe(moved);
    expect(home.heard.fixStopped).toMatchObject([{ state: "idle", asked: true }]);
  });

  it("asks and says nothing for a batch the project's changed address left behind", async () => {
    const home = await heldForFix();
    const get = home.repos.get.bind(home.repos);
    vi.spyOn(home.repos, "get").mockImplementation((id) => {
      const repo = get(id);
      return repo && { ...repo, origin: "https://github.com/acme/new-meter.git" };
    });
    // The fix is approved at the new address, so only the batch's own address stops the pass.
    await approveUnheard(home);
    const pushes = home.heard.pushTries.length;
    const asked = vi.spyOn(home.batches, "pass");
    const read = vi.spyOn(home.forge, "branchHead");
    await lookAfter(home, 6 * MINUTE);
    expect(read).toHaveBeenCalled();
    expect(asked).not.toHaveBeenCalled();
    expect(home.heard.fixStopped).toEqual([]);
    expect(home.heard.pushTries).toHaveLength(pushes);
  });

  it("asks for that pass once, however long the fix goes on waiting", async () => {
    const home = await heldForFix();
    await approveUnheard(home);
    const asked = vi.spyOn(home.batches, "pass").mockResolvedValue(undefined);
    for (let minute = 0; minute < 12; minute++) await lookAfter(home, MINUTE);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing while the branch holds a version the record does not name", async () => {
    const home = await heldForFix();
    await approveUnheard(home);
    home.host.branches.set(home.open().branch, "b8e1f04a7c2d9e5b3f6a0c8d1e4b7a2f5c9d0e3b");
    const pushes = home.heard.pushTries.length;
    await lookAfter(home, 6 * MINUTE);
    const [stopped] = home.heard.fixStopped;
    expect(stopped).toMatchObject({ cause: "quiet", state: "elsewhere" });
    expect(stopped).not.toHaveProperty("asked");
    expect(home.heard.pushTries).toHaveLength(pushes);
  });

  it("takes a branch read that never answers as unknown, and asks for nothing", async () => {
    const timers: { ms: number; run: () => void }[] = [];
    const home = await heldForFix({
      schedule: (ms, run) => {
        timers.push({ ms, run });
        return () => {};
      },
    });
    await approveUnheard(home);
    const asked = vi.spyOn(home.batches, "pass");
    const read = vi.spyOn(home.forge, "branchHead").mockReturnValue(new Promise(() => {}));
    await lookAfter(home, 6 * MINUTE);
    expect(read).toHaveBeenCalledTimes(1);
    expect(home.heard.fixStopped).toEqual([]);
    timers.find(({ ms }) => ms === FIX_WAIT_READ_MS)?.run();
    await settle();
    expect(home.heard.fixStopped).toMatchObject([{ cause: "quiet", state: "unknown" }]);
    expect(asked).not.toHaveBeenCalled();
  });

  it.each([
    [
      "replaced by a newer version's",
      (home: Home) =>
        approveUnheard(home, {
          ...FIX,
          head: "b8e1f04a7c2d9e5b3f6a0c8d1e4b7a2f5c9d0e3b",
          at: 9_000,
        }),
    ],
    [
      "ended before the line heard it",
      async (home: Home) => void home.approvals.delete(FIX.taskId),
    ],
  ])(
    "says and asks nothing about a wait whose approval was %s during the branch read",
    async (_, end) => {
      const home = await heldForFix();
      await approveUnheard(home);
      let answer = (_head: string) => {};
      vi.spyOn(home.forge, "branchHead").mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      await lookAfter(home, 6 * MINUTE);
      const held = home.open().head;
      await end(home);
      const asked = vi.spyOn(home.batches, "pass");
      answer(held);
      await settle();
      expect(asked).not.toHaveBeenCalled();
      expect(home.heard.fixStopped).toEqual([]);
    },
  );

  it("calls a cut push unknown, and the ordinary pass that finds it landed pushes nothing again", async () => {
    const home = await heldForFix();
    const sent = home.heard.pushTries.length;
    const read = home.forge.branchHead?.bind(home.forge);
    // The host answers no branch read from the cut push on.
    const unread = vi.spyOn(home.forge, "branchHead").mockImplementation(async (branch) => {
      if (home.heard.pushTries.length > sent)
        throw new ForgeError("transient", "GitHub answered 502.");
      return (await read?.(branch)) as string;
    });
    home.cutPushes("landed");
    await home.approve(FIX);
    await home.pass();
    expect(home.record().pushing).toBeDefined();
    const pushes = home.heard.pushTries.length;
    // The branch reads again, but until a pass records the push's answer it stays unknown.
    unread.mockRestore();
    await lookAfter(home, 6 * MINUTE);
    expect(home.heard.fixStopped).toMatchObject([
      { cause: "quiet", state: "unknown", stage: "pushing" },
    ]);
    await home.pass();
    expect(home.members()).toEqual(["t-parser", "t-export", "t-fix"]);
    expect(home.heard.pushTries).toHaveLength(pushes);
  });

  it("leaves a live early run of the fix alone while passes read it, and tells once they stop", async () => {
    const home = await heldForFix();
    home.builtOn.set(FIX.head, home.open().head);
    await home.confirm(FIX);
    await home.pass();
    const trial = home.record().repairSet?.fixes[0]?.trial?.head;
    expect(trial).toBeDefined();
    home.host.report([passed("build"), running("unit-tests")]);
    await home.approve(FIX);
    const pushes = home.heard.pushTries.length;
    for (let minute = 0; minute < 12; minute++) {
      await home.pass();
      await lookAfter(home, MINUTE);
    }
    expect(home.heard.fixStopped).toEqual([]);
    // The passes stop answering while the run goes on.
    home.slowRead("checks");
    void home.pass();
    await settle();
    await lookAfter(home, 6 * MINUTE);
    expect(home.heard.fixStopped).toMatchObject([
      { cause: "quiet", state: "running", doing: { kind: "pass", reads: "host" } },
    ]);
    expect(home.record().repairSet?.fixes[0]?.trial?.head).toBe(trial);
    expect(home.heard.pushTries).toHaveLength(pushes);
  });

  it("waits the five minutes for a host that is busy, then names its words and asks for nothing", async () => {
    const home = await heldForFix();
    home.host.pullUnreadable = true;
    await home.approve(FIX);
    for (let minute = 0; minute < 4; minute++) {
      await home.pass();
      await lookAfter(home, MINUTE);
    }
    expect(home.heard.fixStopped).toEqual([]);
    // Passes that come and go at the same step do not put the notice off.
    await home.pass();
    await lookAfter(home, MINUTE);
    expect(home.heard.fixStopped).toHaveLength(1);
    const [stopped] = home.heard.fixStopped;
    expect(stopped).toMatchObject({
      cause: "quiet",
      state: "idle",
      stage: "reading",
      reason: "GitHub answered 502.",
    });
    expect(stopped).not.toHaveProperty("asked");
  });
});

describe("the words of a failed pass", () => {
  const repo = { path: "/Users/mae/Application Support/code/meter" };
  // Each stderr is git's own, at the paths and sign-ins a person's setup can hold.
  it.each([
    [
      "fatal: '/Users/mae/Application Support/code/meter/.git/worktrees/a' is locked",
      "fatal: 'the project's folder/.git/worktrees/a' is locked",
    ],
    [
      "fatal: unable to access 'https://mae:ghp_secret@github.com/acme/meter.git/': Could not resolve host: github.com",
      "fatal: unable to access 'https://github.com/acme/meter.git/': Could not resolve host: github.com",
    ],
    [
      "error: unable to write file /private/var/folders/x1/objects/ab/cd: No space left on device",
      "error: unable to write file a local path: No space left on device",
    ],
    [
      "fatal: cannot open 'C:\\Users\\mae\\code\\meter\\.git\\index.lock': Permission denied",
      "fatal: cannot open a local path: Permission denied",
    ],
  ])("leaves out what names this computer or a sign-in: %s", (stderr, words) => {
    const caught = Object.assign(new Error("Command failed: git fetch"), { code: 128, stderr });
    expect(failureReason(caught, repo)).toBe(words);
  });

  it("says a time limit in its own words when git wrote nothing", () => {
    const caught = Object.assign(new Error("Command failed: git fetch"), { killed: true });
    expect(failureReason(caught, repo)).toBe("git ran past its time limit");
    expect(failureReason(new ForgeError("refused", "GitHub refused it."), repo)).toBe(
      "GitHub refused it.",
    );
  });
});
