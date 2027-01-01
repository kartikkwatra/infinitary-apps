import { type BatchChange, mergeWait } from "@shared/batches";
import { afterEach, describe, expect, it, vi } from "vitest";
import { failed, passed, REPO, setup } from "../../../tests/helpers/batchesHarness";

// Intent: INF-20166's ask, "while Try again on a held batch, a send-back, or Try again on a merge
// the host held back combines its batch, a crewmate's batch write (publishing a story, showing a
// merge card, declaring a repair) still goes through in minutes", in the way the crew chose:
// the press checks and saves its answer with what goes up again, then the combine runs as a job
// that offers its turn while it reads, and the press waits for that job. Refusals known at the
// press are answered at once, and a combine the app never finished is carried out by the next
// pass from the saved mark. The project and its host are `batchesHarness.ts`; its combine waits
// until the test lets it go, as git does on a busy computer.

const PARSER: BatchChange = {
  taskId: "t-parser",
  branch: "inf/parser-dates",
  head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  title: "fix(parser): read dates with a time zone",
  body: "- Dates with a time zone are read as written.",
  at: 1_000,
};
const EXPORT: BatchChange = {
  taskId: "t-export",
  branch: "inf/export-csv",
  head: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  title: "feat(export): add a CSV export",
  body: "- A report exports as CSV.",
  at: 2_000,
};
const LEGEND: BatchChange = {
  taskId: "t-legend",
  branch: "inf/chart-legend",
  head: "0f9e8d7c6b5a49382716f5e4d3c2b1a009182736",
  title: "fix(chart): keep the legend inside the chart",
  body: "- The legend no longer overlaps the bars.",
  at: 3_000,
};

/** Lets every turn and read already able to go on reach its next wait. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A promise's outcome as its caller hears it, read without waiting. */
function heard<T>(promise: Promise<T>) {
  const out: { value?: T; error?: string; done: boolean } = { done: false };
  promise.then(
    (value) => Object.assign(out, { value, done: true }),
    (caught: unknown) =>
      Object.assign(out, {
        error: caught instanceof Error ? caught.message : String(caught),
        done: true,
      }),
  );
  return out;
}

/** PARSER and EXPORT in batch #31, held for a failed build. */
async function held() {
  const home = setup();
  void home.approve(PARSER);
  void home.approve(EXPORT);
  await home.pass();
  home.host.report([failed("build")]);
  await home.pass();
  expect(home.open()).toMatchObject({ number: 31, hold: { reason: "checks" } });
  return home;
}

/** PARSER's batch, whose merge the host still reads as running, on a project paused since. */
async function waitedOnPaused() {
  const home = setup();
  home.host.noVersion = true;
  void home.approve(PARSER);
  await home.pass();
  home.host.report([passed("build")]);
  home.host.ready("clean");
  home.host.unconfirmNext = { task: "31/merge-1" };
  await home.pass();
  await home.pass();
  expect(mergeWait(home.open())).toBeDefined();
  await home.approve(LEGEND);
  await home.batches.control(REPO, { control: "pause" });
  return home;
}

/** Crewmates' writes asked while a combine runs: a member's story and another change's approval. */
function writesDuring(home: ReturnType<typeof setup>, member: BatchChange) {
  const { taskId, branch, head, body } = member;
  const title = `${member.title}, reworded`;
  return {
    title,
    written: heard(
      Promise.all([
        home.batches.revise(REPO, { taskId, branch, head, title, body }),
        home.approve(LEGEND),
      ]),
    ),
  };
}

/**
 * Every combine's git work is cut until the returned call mends it, as an app that closed in the
 * middle of each would leave it: a pass the press did not ask for may combine first.
 */
function cutUntilRestart(home: ReturnType<typeof setup>) {
  let cut = true;
  home.whileCombining(() => {
    if (cut) throw new Error("git was cut");
  });
  return () => {
    cut = false;
  };
}

afterEach(() => vi.restoreAllMocks());

describe("a write while an answer to a held batch combines it", () => {
  it("records a crewmate's story and an approval at once while Try again combines, and the press answers once its batch went up", async () => {
    const home = await held();
    const { head } = home.open();
    const combines = home.heard.combinedOn.length;
    const letGo = home.slowRead("combine");
    const tried = heard(home.batches.answer(REPO, { action: "try-again", head }));
    await settle();
    expect(home.heard.combinedOn).toHaveLength(combines + 1);
    expect(home.record().goesUp).toMatchObject({ join: "retry", head });

    const { title, written } = writesDuring(home, PARSER);
    await settle();
    expect(written.done).toBe(true);
    expect(tried.done).toBe(false);
    expect(home.record().line).toMatchObject([{ taskId: LEGEND.taskId }]);

    letGo();
    await settle();
    await home.pass();
    expect(tried).toEqual({ value: undefined, done: true });
    expect(home.heard.pushes.at(-1)).toMatchObject({ branch: home.open().branch });
    expect(home.open().hold).toBeUndefined();
    expect(home.open().members).toMatchObject([{ taskId: PARSER.taskId, title }, EXPORT]);
    expect(home.record().goesUp).toBeUndefined();
  });

  it("records a crewmate's story at once while a send-back combines the rest of the batch, which goes up without the change sent back", async () => {
    const home = await held();
    const { head } = home.open();
    const pushes = home.heard.pushes.length;
    const letGo = home.slowRead("combine");
    const sent = heard(
      home.batches.answer(REPO, {
        action: "send-back",
        head,
        changes: [{ taskId: EXPORT.taskId, reason: "its export test fails" }],
      }),
    );
    await settle();
    expect(home.record().goesUp).toMatchObject({ join: "fixes", head });
    expect(home.batches.sentBack(REPO, EXPORT.taskId)).toHaveLength(1);

    const { title, written } = writesDuring(home, PARSER);
    await settle();
    expect(written.done).toBe(true);
    expect(sent.done).toBe(false);

    letGo();
    await settle();
    await home.pass();
    expect(sent).toEqual({ value: undefined, done: true });
    expect(home.heard.pushes).toHaveLength(pushes + 1);
    expect(home.open().members).toMatchObject([{ taskId: PARSER.taskId, title }]);
    expect(home.record().line).toMatchObject([{ taskId: LEGEND.taskId }]);
    expect(home.record().goesUp).toBeUndefined();
  });

  it("records a crewmate's story at once while Try again on a merge the host waited on combines its changes again, alone while paused", async () => {
    const home = await waitedOnPaused();
    const { head, branch } = home.open();
    const letGo = home.slowRead("combine");
    const tried = heard(home.batches.answer(REPO, { action: "try-again", head }));
    await settle();
    expect(home.host.pulls.get(31)?.state).toBe("closed");
    expect(home.record().goesUp).toMatchObject({ join: "line", branch, members: [PARSER.taskId] });

    const { taskId, branch: own, head: version, body } = PARSER;
    const title = "fix(parser): read every date with a time zone";
    const written = heard(
      home.batches.revise(REPO, { taskId, branch: own, head: version, title, body }),
    );
    await settle();
    expect(written.done).toBe(true);
    expect(tried.done).toBe(false);

    letGo();
    await settle();
    expect(tried).toEqual({ value: undefined, done: true });
    expect(home.open().branch).not.toBe(branch);
    expect(home.open().members).toMatchObject([{ taskId, title }]);
    expect(home.record().line).toMatchObject([{ taskId: LEGEND.taskId }]);
    expect(home.record().goesUp).toBeUndefined();
  });
});

const FIX = "t-fix";

describe("a later answer while Try again combines", () => {
  it("ends Try again's combine when a send-back declares its own fix, so the batch waits for that fix", async () => {
    const home = await held();
    const { head } = home.open();
    const pushes = home.heard.pushes.length;
    const letGo = home.slowRead("combine");
    const tried = heard(home.batches.answer(REPO, { action: "try-again", head }));
    await settle();
    expect(home.record().goesUp).toMatchObject({ join: "retry", head });

    const sent = heard(
      home.batches.answer(
        REPO,
        { action: "send-back", head, changes: [{ taskId: EXPORT.taskId, reason: "fails" }] },
        FIX,
        FIX,
      ),
    );
    await settle();
    expect(sent).toEqual({ value: undefined, done: true });
    expect(home.record().goesUp).toBeUndefined();
    expect(home.record().repairSet?.awaits).toBe(FIX);

    letGo();
    await settle();
    await home.pass();
    expect(tried.done).toBe(true);
    expect(home.heard.pushes).toHaveLength(pushes);
    expect(home.open().hold?.head).toBe(head);
    expect(home.record().repairSet?.awaits).toBe(FIX);
  });

  it("ends Try again's combine when a repair declares the held version passed, so that version is not pushed over", async () => {
    const home = await held();
    const { head } = home.open();
    const pushes = home.heard.pushes.length;
    const letGo = home.slowRead("combine");
    const tried = heard(home.batches.answer(REPO, { action: "try-again", head }));
    await settle();

    const declared = heard(home.batches.declarePassed(REPO, head));
    await settle();
    expect(declared).toEqual({ value: undefined, done: true });
    expect(home.record().goesUp).toBeUndefined();
    expect(home.record().repairSet?.passed).toMatchObject({ head, checks: ["build"] });

    letGo();
    await settle();
    await home.pass();
    expect(tried.done).toBe(true);
    expect(home.heard.pushes).toHaveLength(pushes);
    expect(home.record().repairSet?.passed?.head).toBe(head);
  });

  it("drops Try again's push kept after a cut when a repair then declares the held version passed, so it is never sent over it", async () => {
    const home = await held();
    const { head } = home.open();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const pushes = home.heard.pushes.length;
    home.cutPushes("lost", "lost");
    await expect(home.batches.answer(REPO, { action: "try-again", head })).rejects.toThrow();
    expect(home.record().pushing).toBeDefined();

    expect(await home.batches.declarePassed(REPO, head)).toBeUndefined();
    expect(home.record().pushing).toBeUndefined();
    await home.pass();
    expect(home.heard.pushes).toHaveLength(pushes);
    expect(home.open().head).toBe(head);
    expect(home.record().repairSet?.passed).toMatchObject({ head, checks: ["build"] });
  });

  it("records a repair's fix declaration at once while Try again combines, and Try again still goes up", async () => {
    const home = await held();
    const { head } = home.open();
    const pushes = home.heard.pushes.length;
    const letGo = home.slowRead("combine");
    const tried = heard(home.batches.answer(REPO, { action: "try-again", head }));
    await settle();

    const declared = heard(home.batches.declareFix(REPO, FIX));
    await settle();
    expect(declared).toEqual({ value: undefined, done: true });
    expect(tried.done).toBe(false);
    expect(home.record().repairSet?.fixes).toMatchObject([{ taskId: FIX }]);

    letGo();
    await settle();
    await home.pass();
    expect(tried).toEqual({ value: undefined, done: true });
    expect(home.heard.pushes).toHaveLength(pushes + 1);
    expect(home.open().hold).toBeUndefined();
    expect(home.record().goesUp).toBeUndefined();
  });
});

describe("what goes up after the app closed", () => {
  it("carries out Try again on the next pass when its combine was cut before the push", async () => {
    const home = await held();
    const { head, branch } = home.open();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const mend = cutUntilRestart(home);
    await expect(home.batches.answer(REPO, { action: "try-again", head })).rejects.toThrow(
      "git was cut",
    );
    expect(home.open().hold?.head).toBe(head);
    expect(home.record().goesUp).toMatchObject({ join: "retry", head });

    const pushes = home.heard.pushes.length;
    mend();
    await home.restart();
    expect(home.heard.pushes).toHaveLength(pushes + 1);
    expect(home.open().branch).toBe(branch);
    expect(home.open().head).not.toBe(head);
    expect(home.open().hold).toBeUndefined();
    expect(home.record().goesUp).toBeUndefined();
  });

  it("combines a closed batch's own changes on the next pass while paused, leaving the line waiting", async () => {
    const home = await waitedOnPaused();
    const { head, branch } = home.open();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const mend = cutUntilRestart(home);
    await expect(home.batches.answer(REPO, { action: "try-again", head })).rejects.toThrow(
      "git was cut",
    );
    expect(home.record().open).toBeUndefined();

    mend();
    await home.restart();
    expect(home.open().branch).not.toBe(branch);
    expect(home.members()).toEqual([PARSER.taskId]);
    expect(home.record().line).toMatchObject([{ taskId: LEGEND.taskId }]);
    expect(home.record().goesUp).toBeUndefined();
  });

  it("keeps Try again for the next pass when the host refuses its push", async () => {
    const home = await held();
    const { head, branch } = home.open();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    home.refusePushes("remote: This branch is locked.");
    await expect(home.batches.answer(REPO, { action: "try-again", head })).rejects.toThrow();
    expect(home.record().pushing).toBeUndefined();
    expect(home.record().goesUp).toMatchObject({ join: "retry", head });

    home.refusePushes(undefined);
    const pushes = home.heard.pushes.length;
    await home.pass();
    expect(home.heard.pushes).toHaveLength(pushes + 1);
    expect(home.open().branch).toBe(branch);
    expect(home.open().hold).toBeUndefined();
    expect(home.record().goesUp).toBeUndefined();
  });
  it("carries on a paused project's replaced merge whose push was cut, combining it once", async () => {
    const home = await waitedOnPaused();
    const { head } = home.open();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const combines = home.heard.combinedOn.length;
    const tried = home.heard.pushTries.length;
    // The push and the one try after it in the same turn are both cut and never land; set as
    // the combine starts, after the closed batch's branch is deleted. A pass asked before the
    // press carries out the mark first and meets the cut, so the press's job finds the push kept.
    home.whileCombining(() => home.cutPushes("lost", "lost"));
    await home.batches.answer(REPO, { action: "try-again", head });
    const cut = home.heard.pushTries[tried];
    expect(cut).toBeDefined();
    expect(home.heard.pushTries.slice(tried).every((each) => each.head === cut?.head)).toBe(true);
    expect(home.heard.combinedOn).toHaveLength(combines + 1);
    expect(home.heard.pushes.at(-1)).toMatchObject({ branch: cut?.branch, head: cut?.head });
    expect(home.record().pushing).toBeUndefined();
    expect(home.open().branch).toBe(cut?.branch);
    expect(home.members()).toEqual([PARSER.taskId]);
    expect(home.record().line).toMatchObject([{ taskId: LEGEND.taskId }]);
    expect(home.record().goesUp).toBeUndefined();

    await home.pass();
    expect(home.heard.combinedOn).toHaveLength(combines + 1);
  });

  it("follows a batch merged by hand while its Try again's combine keeps failing, and combines nothing for it", async () => {
    const home = await held();
    const { head, number } = home.open();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const mend = cutUntilRestart(home);
    await expect(home.batches.answer(REPO, { action: "try-again", head })).rejects.toThrow(
      "git was cut",
    );
    home.host.land(number as number, "squash");
    const combines = home.heard.combinedOn.length;

    await home.pass();
    mend();
    expect(home.record().open).toBeUndefined();
    expect(home.record().goesUp).toBeUndefined();
    expect(home.heard.combinedOn).toHaveLength(combines);
  });
});
