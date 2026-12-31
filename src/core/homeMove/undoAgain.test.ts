import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { HOME_ABANDON_ORDER, HOME_ARRIVE_ORDER, type HomeMoveOrderChannel } from "@shared/homeMove";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  destination,
  finished,
  move,
  oldHome,
  ownRecord,
} from "../../../tests/helpers/homeMoveHarness";
import { arrivingHere, openArriving } from "./arrivingState";
import { homeMoveHandlers } from "./handlers";
import { HOME_ARRIVING_DIR } from "./record";

/**
 * Outside issue #2774: an undo that could not finish waited for the old
 * home, which may be off or gone, and the old home then said nothing was
 * lost whatever a first mate had written on the other computer. An undo now
 * tries again by itself, and says where it kept what was written there
 * (docs/devices.md, "The app while a move is placed").
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const TIMEOUT_MS = 15_000;
const TAKEOVER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

describe("an undo on the computer a move was going to", () => {
  it(
    "tries again by itself while the old home is gone, then lets its own first mate start, and tells the old home once it is back",
    async () => {
      const to = destination();
      ownRecord(to);
      const arrivals = join(to.homeData, "work", HOME_ARRIVING_DIR);
      const held = join(to.homeData, "crewmates", "task-1");
      // The first mate does not start, and the system will not let go of a task's folder.
      to.incoming = to.incomingAt(
        async () => {
          chmodSync(held, 0o500);
          onTestFinished(() => {
            if (existsSync(held)) chmodSync(held, 0o700);
          });
          return false;
        },
        undefined,
        undefined,
        50,
      );
      onTestFinished(() => to.incoming.drain());
      let order: unknown;
      const { outgoing } = move(oldHome(), to, {
        ask: async (_id, channel, args) => {
          const sent = JSON.parse(JSON.stringify(args));
          if (channel !== HOME_ARRIVE_ORDER)
            return JSON.parse(
              JSON.stringify(await to.incoming.answer(channel as HomeMoveOrderChannel, sent)),
            );
          order = sent;
          // The old home is off before the refusal reaches it, and asks nothing more.
          await to.incoming.answer(channel, sent).catch(() => {});
          return new Promise(() => {});
        },
      });
      await outgoing.start("mini");
      await vi.waitFor(async () =>
        expect(await arrivingHere(to.homeData)).toMatchObject({
          doing: "undoing",
          held: expect.stringContaining(join(to.homeData, "crewmates")),
        }),
      );

      chmodSync(held, 0o700);
      await vi.waitFor(async () => expect(await openArriving(to.homeData)).toBeNull());
      expect(readFileSync(join(to.homeData, "firstmate.db"), "utf8")).toBe("the mini's own record");

      // Back on, the old home asks its arrive again: it is placed no second time, and let go.
      await expect(to.incoming.answer(HOME_ARRIVE_ORDER, order)).rejects.toThrow(
        "The move was cut short here and is undone.",
      );
      const [{ move: id }] = order as [{ move: string }];
      expect(await to.incoming.answer(HOME_ABANDON_ORDER, [{ move: id }])).toEqual({
        dropped: true,
        kept: null,
      });
      expect(existsSync(join(arrivals, id))).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "names the held file on the old home beside a start that waits, until the undo is done",
    async () => {
      const to = destination();
      ownRecord(to);
      const held = join(to.homeData, "crewmates");
      to.incoming = to.incomingAt(async () => {
        chmodSync(join(held, "task-1"), 0o500);
        onTestFinished(() => {
          if (existsSync(join(held, "task-1"))) chmodSync(join(held, "task-1"), 0o700);
        });
        return false;
      });
      onTestFinished(() => to.incoming.drain());
      const { outgoing, progress } = move(oldHome(), to);
      await outgoing.start("mini");
      const stuck = () => progress.filter((each) => each.text.includes(held));
      await vi.waitFor(() => expect(stuck().length).toBeGreaterThanOrEqual(2), { timeout: 10_000 });
      chmodSync(join(held, "task-1"), 0o700);
      expect(await finished(progress)).toMatchObject({ stage: "failed" });

      for (const each of stuck()) {
        expect(each.text).toBe(
          `Mac mini is taking back what the move changed, but cannot move ${held}. Close the program there that has it open, and Mac mini goes on by itself.`,
        );
        // The move panel shows the words of a running move only while one of its steps waits.
        expect(each.move?.steps.at(-1)).toMatchObject({ id: "start", state: "waiting" });
      }
      expect(progress.at(-1)?.move?.steps.at(-1)).toMatchObject({ id: "start", state: "failed" });
    },
    TIMEOUT_MS,
  );

  it(
    "gives no reason on the old home when its app started again during the undo and heard only that it goes on",
    async () => {
      const to = destination();
      ownRecord(to);
      const held = join(to.homeData, "crewmates", "task-1");
      to.incoming = to.incomingAt(async () => {
        chmodSync(held, 0o500);
        onTestFinished(() => {
          if (existsSync(held)) chmodSync(held, 0o700);
        });
        return false;
      });
      onTestFinished(() => to.incoming.drain());
      const old = oldHome();
      const answer = (channel: string, args: unknown) =>
        to.incoming.answer(channel as HomeMoveOrderChannel, JSON.parse(JSON.stringify(args)));
      let refused = false;
      const first = move(old, to, {
        ask: async (_id, channel, args) => {
          if (channel !== HOME_ABANDON_ORDER) return answer(channel, args);
          // It heard why the move failed, and its app ends before it hears how the undo goes.
          await answer(channel, args);
          refused = true;
          return new Promise(() => {});
        },
      });
      await first.outgoing.start("mini");
      await vi.waitFor(() => expect(refused).toBe(true), { timeout: 10_000 });

      const { outgoing, progress } = move(old, to, {
        ask: async (_id, channel, args) => {
          // The program lets go once the arrive was refused, so this abandon finishes the undo.
          if (channel === HOME_ABANDON_ORDER) chmodSync(held, 0o700);
          return answer(channel, args);
        },
      });
      expect(await outgoing.resume()).toBe(true);
      expect(await finished(progress)).toMatchObject({
        stage: "failed",
        text: "Your first mate could not move to Mac mini. It starts again on this computer with nothing lost.",
      });
    },
    TIMEOUT_MS,
  );

  it(
    "names a damaged mark on the old home and changes nothing, then takes the move back once the mark reads again",
    async () => {
      const to = destination();
      ownRecord(to);
      const held = join(to.homeData, "crewmates", "task-1");
      to.incoming = to.incomingAt(async () => {
        chmodSync(held, 0o500);
        onTestFinished(() => {
          if (existsSync(held)) chmodSync(held, 0o700);
        });
        return false;
      });
      onTestFinished(() => to.incoming.drain());
      const damaged = { file: "", whole: "" };
      const { outgoing, progress } = move(oldHome(), to, {
        ask: async (_id, channel, args) => {
          const sent = JSON.parse(JSON.stringify(args));
          if (channel === HOME_ABANDON_ORDER && !damaged.file) {
            // As a drive that lost it leaves it, once the first try of the undo is over.
            damaged.file = join(
              to.homeData,
              "work",
              HOME_ARRIVING_DIR,
              sent[0].move,
              "arriving.json",
            );
            damaged.whole = readFileSync(damaged.file, "utf8");
            writeFileSync(damaged.file, "");
            chmodSync(held, 0o700);
          }
          return JSON.parse(
            JSON.stringify(await to.incoming.answer(channel as HomeMoveOrderChannel, sent)),
          );
        },
      });
      await outgoing.start("mini");
      const said = () => progress.filter((each) => each.text.includes(damaged.file || "not yet"));
      await vi.waitFor(() => expect(said().length).toBeGreaterThanOrEqual(2), { timeout: 10_000 });
      expect(said().at(-1)?.text).toBe(
        `Mac mini has not dropped the move yet, so your first mate stays stopped on this computer and asks again. The computer the move went to cannot read ${damaged.file}, which says how far the move went, so it cannot take back what the move changed by itself. Leave that file where it is, and write to help@getinfinitary.com for help.`,
      );
      expect(existsSync(held)).toBe(true);
      expect(readFileSync(damaged.file, "utf8")).toBe("");

      writeFileSync(damaged.file, damaged.whole);
      expect(await finished(progress)).toMatchObject({
        stage: "failed",
        text: expect.stringContaining("with nothing lost"),
      });
      expect(readFileSync(join(to.homeData, "firstmate.db"), "utf8")).toBe("the mini's own record");
    },
    TIMEOUT_MS,
  );

  it(
    "places no later move over one whose mark is damaged, and takes that one back by itself once the mark reads again",
    async () => {
      const to = destination();
      ownRecord(to);
      const file = join(to.homeData, "work", HOME_ARRIVING_DIR, TAKEOVER, "arriving.json");
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "");
      to.incoming = to.incomingAt(undefined, undefined, undefined, 20);
      onTestFinished(() => to.incoming.drain());
      to.incoming.watchUndos();
      const { outgoing, progress } = move(oldHome(), to);
      await outgoing.start("mini");
      expect(await finished(progress)).toMatchObject({
        stage: "failed",
        text: expect.stringContaining(`cannot read ${file}`),
      });
      expect(to.started).toEqual([]);
      expect(readFileSync(join(to.homeData, "firstmate.db"), "utf8")).toBe("the mini's own record");

      writeFileSync(
        file,
        JSON.stringify({
          aside: false,
          homeNumber: null,
          clones: [],
          guarded: true,
          takeover: true,
        }),
      );
      await vi.waitFor(() => expect(existsSync(join(file, ".."))).toBe(false));
    },
    TIMEOUT_MS,
  );

  it("removes a takeover's folder itself, which no old home asks after, and leaves a move that may have started its first mate to its old home", async () => {
    const to = destination();
    const arrivals = join(to.homeData, "work", HOME_ARRIVING_DIR);
    const mark = { aside: false, homeNumber: null, clones: [], guarded: true };
    const started = "7c0f4b52-3f0e-4e0f-9d53-1f8f5a4f2f10";
    for (const [id, went] of [
      [TAKEOVER, { takeover: true }],
      [started, { starting: true }],
    ] as const) {
      mkdirSync(join(arrivals, id), { recursive: true });
      writeFileSync(join(arrivals, id, "arriving.json"), JSON.stringify({ ...mark, ...went }));
    }
    const incoming = to.incomingAt(undefined, undefined, undefined, 20);
    onTestFinished(() => incoming.drain());
    incoming.watchUndos();
    await vi.waitFor(() => expect(existsSync(join(arrivals, TAKEOVER))).toBe(false));
    expect(existsSync(join(arrivals, started, "arriving.json"))).toBe(true);
  });

  it(
    "says on the old home where it kept what a first mate wrote there, never that nothing was lost",
    async () => {
      const note = join("crewmates", "made-here", "note.txt");
      const to = destination(async () => {
        // The app opens on the record the move placed, is asked something, and does not last.
        expect(await openArriving(to.homeData)).toBeNull();
        mkdirSync(join(to.homeData, note, ".."), { recursive: true });
        writeFileSync(join(to.homeData, note), "asked on the new computer\n");
        return false;
      });
      ownRecord(to);
      const old = oldHome();
      const { outgoing, progress, handOvers } = move(old, to);
      await outgoing.start("mini");
      const { stage, text } = await finished(progress);
      expect(stage).toBe("failed");
      const [id] = readdirSync(join(to.homeData, "moved-away"));
      const kept = join(to.homeData, "moved-away", id as string);
      expect(text).toBe(
        `Your first mate could not move to Mac mini, and starts again where it was. What was written on Mac mini before the move was taken back is kept there, in ${kept}. This computer could not start the first mate.`,
      );
      expect(readFileSync(join(kept, "made-since", note), "utf8")).toBe(
        "asked on the new computer\n",
      );
      expect(readFileSync(join(to.homeData, "firstmate.db"), "utf8")).toBe("the mini's own record");

      // The old home's app starts again at once, and the window that heard the line goes with it.
      await vi.waitFor(() => expect(handOvers).toEqual([null]));
      const devicesTab = () => {
        const started = homeMoveHandlers(move(old, to).outgoing, () => null);
        return async () => await started["inf:home-move:now"]();
      };
      const shown = devicesTab();
      expect(await shown()).toMatchObject({ deviceId: "mini", stage: "failed", text });
      expect(await shown()).toMatchObject({ text });
      // The run after that one says it no more.
      expect(await devicesTab()()).toBeNull();
    },
    TIMEOUT_MS,
  );
});
