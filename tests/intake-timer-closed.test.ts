/**
 * An accepted pull request the silence timer closed, in the list of what a round owes a look
 * (docs/outside-intake.md, "What a round lists").
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SavedItem } from "../scripts/intake/owed-items.mjs";
import { owedItems, readSaved, readsToSave } from "../scripts/intake/owed-items.mjs";
import { crew, item, PERMISSIONS, printedRead } from "./helpers/savedReads";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("an accepted pull request the timer closed", () => {
  // INF-20364's plan, part 1: "an accepted one it closes goes to the next round, whose usual card asks
  // whether the crew finishes it".
  it("lists an accepted pull request the timer closed until an answer takes its label off", () => {
    const closed = "2026-12-04T01:00:00Z";
    const timed = ["accepted", "waiting on author", "closed by timer"];
    const list = (inFlight: number[] = []) =>
      owedItems({
        since: "2026-12-04T00:00:00Z",
        closed: [
          item(32, "2026-11-01T08:00:00Z", { closed, pull: true, comments: 3, labels: timed }),
          // Never accepted, so nobody has said the change is wanted.
          item(33, "2026-11-01T08:00:00Z", { closed, pull: true, labels: timed.slice(1) }),
          // The answer took the label off.
          item(34, "2026-11-01T08:00:00Z", { closed, pull: true, labels: ["accepted"] }),
        ],
        inFlight,
        permissions: PERMISSIONS,
      });
    expect(list()).toMatchObject({ batches: [[32]], timedOut: [32] });
    expect(list([32])).toMatchObject({ batches: [], timedOut: [] });
  });

  // The page's rule for an item in flight ("What a round lists"): another live task holds it until a
  // crew reply newer than that task's marking, such as one answer of a round's task still open for others.
  it("lists one a live task still names once a crew reply is newer than its marking", () => {
    const list = (markedAt: string | null) =>
      owedItems({
        since: "2026-12-04T00:00:00Z",
        closed: [
          item(32, "2026-11-01T08:00:00Z", {
            closed: "2026-12-04T03:00:00Z",
            pull: true,
            labels: ["accepted", "waiting on author", "closed by timer"],
          }),
        ],
        comments: [crew(32, "2026-12-04T02:00:00Z")],
        inFlight: [
          {
            number: 32,
            key: "TASK-1",
            markedAt: markedAt === null ? null : Date.parse(markedAt),
            waiting: false,
          },
        ],
        permissions: PERMISSIONS,
      });
    expect(list("2026-12-04T01:00:00Z")).toMatchObject({ batches: [[32]], timedOut: [32] });
    for (const held of ["2026-12-04T04:00:00Z", null])
      expect(list(held)).toMatchObject({ batches: [], timedOut: [], skipped: { inFlight: 1 } });
  });

  // The review of this change: the 100 closed items updated last pushed such a pull request out of the
  // only read of closed ones, so nobody was asked about it again.
  it("lists one the timer closed long ago from a read of its own, and one both reads hold once", () => {
    const dir = mkdtempSync(join(tmpdir(), "owed-items-timer-"));
    dirs.push(dir);
    const want = readsToSave(readSaved(dir), { repo: "example-org/infinitary" });
    expect(want.find(({ file }) => file === "closed-timer-1")).toMatchObject({
      path: "/repos/example-org/infinitary/issues?state=closed&labels=accepted,closed%20by%20timer&sort=created&direction=asc&per_page=100&page=1",
      fields: expect.arrayContaining(["labels.name", "pull_request.url", "closed_at"]),
    });
    const timed = (number: number, closed: string) =>
      item(number, "2026-08-01T08:00:00Z", {
        closed,
        pull: true,
        labels: ["accepted", "waiting on author", "closed by timer"],
      });
    const recent = timed(33, "2026-12-04T01:00:00Z");
    const save = (file: string, items: SavedItem[]) =>
      writeFileSync(
        join(dir, file),
        printedRead(
          `/${file}`,
          want.flatMap((each) => (each.file === file && "fields" in each ? each.fields : [])),
          items,
        ),
      );
    save("closed-1", [
      item(90, "2026-12-03T08:00:00Z", { closed: "2026-12-04T02:00:00Z" }),
      recent,
    ]);
    save("closed-timer-1", [timed(32, "2026-09-04T01:00:00Z"), recent]);
    expect(
      owedItems({ ...readSaved(dir), turns: null, since: "2026-12-04T00:00:00Z" }),
    ).toMatchObject({
      batches: [[32, 33]],
      timedOut: [33, 32],
      skipped: { unchanged: 1 },
    });
  });
});
