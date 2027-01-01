import type { ChangeEvent } from "@shared/changePresses";
import { LOST_ANSWER } from "@shared/lostAnswer";
import { describe, expect, it, vi } from "vitest";
import { createChangeDoor } from "./changeDoor";

/**
 * The approved plan for "almost every action i take has a delay": the page
 * hears of each change before it leaves and how it ended, through one door
 * (primitives/predicted-changes.md).
 */
function followed() {
  const door = createChangeDoor();
  const heard: ChangeEvent[] = [];
  door.follow((event) => heard.push(event));
  return { door, heard };
}
const outcomes = (heard: ChangeEvent[]) =>
  heard.flatMap((event) => (event.phase === "settled" ? [event.outcome] : []));

describe("the change door", () => {
  it("tells of a press before its request leaves, and of its answer before the caller hears it", async () => {
    const { door, heard } = followed();
    const order: string[] = [];
    door.follow((event) => order.push(event.phase));
    const answer = await door.send("inf:cards:note-done", ["c1"], async () => {
      order.push("asked");
      return { ok: true };
    });
    order.push("answered");
    expect(order).toEqual(["sent", "asked", "settled", "answered"]);
    expect(answer).toEqual({ ok: true });
    expect(heard).toEqual([
      {
        phase: "sent",
        id: 1,
        channel: "inf:cards:note-done",
        press: { kind: "close", card: "c1" },
      },
      { phase: "settled", id: 1, channel: "inf:cards:note-done", outcome: "accepted" },
    ]);
  });

  it("reads a refusal said in the answer, one thrown, and an answer the connection lost", async () => {
    const { door, heard } = followed();
    const act = (ask: () => Promise<unknown>) =>
      door.send("inf:cards:act", ["c1", "go"], ask).catch(() => {});
    await act(async () => ({ refusal: "This card changed." }));
    await act(async () => ({ ok: false, reason: "closed" }));
    await act(async () => {
      throw new Error(`The card says ${LOST_ANSWER}`);
    });
    // As Electron hands the page an error thrown in the main process.
    await act(async () => {
      throw new Error(
        `Error invoking remote method 'inf:cards:act': ${LOST_ANSWER}: The connection went.`,
      );
    });
    // As the browser door's own link rejects.
    await act(async () => {
      throw Object.assign(new Error("The connection went."), { name: LOST_ANSWER });
    });
    expect(outcomes(heard)).toEqual(["refused", "refused", "refused", "lost", "lost"]);
  });

  it("tells nothing of a read, and nothing to one that stopped following", async () => {
    const door = createChangeDoor();
    const listener = vi.fn();
    const stop = door.follow(listener);
    await door.send("inf:cards:list", [], async () => []);
    stop();
    await door.send("inf:cards:close", ["c1"], async () => ({ ok: true }));
    expect(listener).not.toHaveBeenCalled();
  });
});
