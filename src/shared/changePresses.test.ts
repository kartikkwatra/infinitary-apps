import { describe, expect, it } from "vitest";
import { CHANGE_PRESSES, NOT_YET_MOVED, pressOf, unclassedChanges } from "./changePresses";
import { invokeContract, VIEW_INVOKE_CHANNELS } from "./ipc";

/**
 * The approved plan for "almost every action i take has a delay": every change
 * a window can send has a class in one table, and the check names one that has
 * none, so the slow way cannot come back unseen (primitives/predicted-changes.md).
 */
describe("the change table", () => {
  const changing = VIEW_INVOKE_CHANNELS.filter(
    (channel) => invokeContract[channel].effect === "change",
  );

  it("classes every change a window can send, or names it as not yet moved", () => {
    const wrong = unclassedChanges(changing, Object.keys(CHANGE_PRESSES), NOT_YET_MOVED);
    expect(
      wrong,
      "Give each a class in CHANGE_PRESSES (primitives/predicted-changes.md, Classing a change)",
    ).toEqual([]);
  });

  it("names a change with no class, one classed twice, and a line for a change that is gone", () => {
    expect(
      unclassedChanges(
        ["inf:cards:close", "inf:cards:act", "inf:cards:new"],
        ["inf:cards:close", "inf:cards:act", "inf:cards:gone"],
        new Set(["inf:cards:act", "inf:cards:left"]),
      ),
    ).toEqual(["inf:cards:act", "inf:cards:new", "inf:cards:gone", "inf:cards:left"]);
  });

  it("reads each card press off its own request", () => {
    expect(pressOf("inf:cards:act", ["c1", "merge", "chrome"])).toEqual({
      kind: "choose",
      card: "c1",
      action: "merge",
    });
    expect(pressOf("inf:cards:minimize", ["c1", true])).toEqual({ kind: "putAside", card: "c1" });
    expect(pressOf("inf:cards:minimize", ["c1", false])).toEqual({ kind: "bringBack", card: "c1" });
    expect(pressOf("inf:cards:close", ["c1"])).toEqual({ kind: "close", card: "c1", corner: true });
    expect(pressOf("inf:cards:note-done", ["c1"])).toEqual({ kind: "close", card: "c1" });
    expect(pressOf("inf:cards:reply", ["c1", { text: "Yes", images: [] }])).toEqual({
      kind: "reply",
      card: "c1",
      line: { text: "Yes" },
    });
    // Everything a reply may carry without words, as its line in the thread names it.
    const note = {
      start: 0,
      key: "p1",
      kind: "paragraph",
      excerpt: "Fri 6 to Sun 8",
      line: 3,
      comment: "",
    };
    const answers = [{ name: "harbour", values: ["north"], changed: true }];
    expect(
      pressOf("inf:cards:reply", [
        "c1",
        {
          images: [{ mimeType: "image/png", data: "AAAA" }],
          files: [{ text: "high water 09:14" }, { text: "é", name: "tides.txt" }],
          attachedFiles: [
            { name: "chart.pdf", data: "AAAA" },
            { kind: "reference", name: "survey.mov", path: "/survey.mov", bytes: 9, sha256: "a" },
          ],
          notes: [note],
          answers,
        } as never,
      ]),
    ).toEqual({
      kind: "reply",
      card: "c1",
      line: {
        text: "",
        notes: [note],
        answers,
        files: [
          { name: "pasted-text.txt", bytes: 16, pasted: true },
          { name: "tides.txt", bytes: 2 },
          { name: "chart.pdf", bytes: 3 },
          { name: "survey.mov", bytes: 9 },
        ],
        pictures: true,
      },
    });
    expect(pressOf("inf:converse", ["Hello"])).toBeUndefined();
  });

  it("reads no card press off a change a Settings section draws over its own view", () => {
    expect(CHANGE_PRESSES["inf:accounts:rename"]).toEqual({
      shows: "at-press",
      over: "saved view",
    });
    expect(pressOf("inf:accounts:rename", ["a1", "Work"])).toBeUndefined();
  });

  /**
   * The approved plan's Settings part: "Class every settings, sign-in, device,
   * model, secret, upkeep and knowledge change channel in the table".
   */
  it("leaves no Settings change waiting to be moved", () => {
    const settings =
      /^inf:(settings|accounts|auth|forges|integrations|devices|standby|home-|browsers|models|decisions|live-voice|quota|secrets|retention|knowledge|repos|projects|automation|browser:(sign-ins|private-sites))/;
    expect([...NOT_YET_MOVED].filter((channel) => settings.test(channel))).toEqual([]);
  });
});
