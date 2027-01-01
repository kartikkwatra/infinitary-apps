import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { HomeMoveOrderChannel } from "@shared/homeMove";
import { REMOTE_ACCESS_DISABLED } from "@shared/managedPolicy";
import { describe, expect, it, vi } from "vitest";
import {
  destination,
  filesUnder,
  finished,
  move,
  oldHome,
  ownRecord,
} from "../../../tests/helpers/homeMoveHarness";
import { DeviceOutOfReachError } from "../connection/connection";
import { readHomeNumber } from "../devices/homeNumber";
import { HOME_ARRIVING_DIR } from "./arriving";
import { START_HERE_OFFER_MS } from "./outgoing";
import { movePending } from "./pendingMove";
import { HOME_MOVE_WORDS } from "./words";

// The move's git runs at the test run's own priority (docs/test-cohorts.md, "Budgets").
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Real git, SQLite backups and files crossing between two folders, as homeMove.test.ts.
vi.setConfig({ testTimeout: 10_000 });

describe("moving the first mate to a computer that runs work", () => {
  it("asks the commit again when the connection goes mid-arrive, and the destination answers the arrive it is running, starting one first mate", async () => {
    const old = oldHome();
    const to = destination();
    let releaseStart = () => {};
    const starting = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const slow = to.incomingAt(async () => {
      await starting;
      to.started.push(to.homeData);
      return true;
    });
    const arrives: string[] = [];
    let dropped: unknown;
    const { outgoing, progress, handOvers } = move(old, to, {
      ask: async (_id, channel, args) => {
        const sent = JSON.parse(JSON.stringify(args));
        const answer = slow.answer(channel as HomeMoveOrderChannel, sent);
        if (channel === "inf:home:arrive" && arrives.push(channel) === 1) {
          // The connection goes while the destination still puts the record in place.
          answer.catch(() => {});
          await vi.waitFor(() => expect(existsSync(join(to.homeData, "firstmate.db"))).toBe(true));
          // An abandon now is refused: the first mate is being put in place there.
          dropped = await slow.answer("inf:home:abandon", [{ move: sent[0].move }]);
          setTimeout(releaseStart, 50);
          throw new DeviceOutOfReachError();
        }
        return JSON.parse(JSON.stringify(await answer));
      },
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
    expect(dropped).toEqual({ dropped: false });
    expect(progress.map((step) => step.text)).toContain(HOME_MOVE_WORDS.waitingFor("Mac mini"));
    expect(arrives).toHaveLength(2);
    expect(to.started).toHaveLength(1);
    // The old home never starts again beside the new one.
    expect(handOvers).toEqual([expect.objectContaining({ homeNumber: 2 })]);
  });

  it("restarts the first mate here, with nothing lost, once the destination undid an arrive that failed after the stop", async () => {
    const old = oldHome();
    const to = destination(async () => {
      throw new Error("The disk there is full.");
    });
    ownRecord(to);
    const before = filesUnder(to.homeData);
    const { outgoing, progress, handOvers, held, orders } = move(old, to);
    await outgoing.start("mini");
    expect(await finished(progress)).toEqual(
      expect.objectContaining({
        stage: "failed",
        text: HOME_MOVE_WORDS.failedAfterStop(
          "Mac mini",
          "This computer could not start the first mate.",
          null,
        ),
      }),
    );
    expect(held).toEqual([HOME_MOVE_WORDS.holding("Mac mini")]);
    expect(handOvers).toEqual([null]);
    expect(existsSync(join(old.userData, "firstmate.db"))).toBe(true);
    // The old home started again only after the destination said it dropped the move.
    expect(orders.slice(-2)).toEqual(["inf:home:arrive", "inf:home:abandon"]);
    expect(filesUnder(to.homeData)).toEqual(before);
    expect(readFileSync(join(to.homeData, "firstmate.db"), "utf8")).toBe("the mini's own record");
    expect(existsSync(join(to.homeData, "fleet", "website"))).toBe(false);
    expect(filesUnder(join(to.homeData, "work", HOME_ARRIVING_DIR))).toEqual([]);
  });

  it("undoes an arrive a restart cut short, where the first mate does not start, when the old home asks again, and then lets it go", async () => {
    const old = oldHome();
    // The destination stops while it starts the first mate: its arrive never answers.
    const to = destination(() => new Promise<boolean>(() => {}));
    ownRecord(to);
    const before = filesUnder(to.homeData);
    let order: unknown;
    const { outgoing, progress } = move(old, to, {
      ask: async (_id, channel, args) => {
        const sent = JSON.parse(JSON.stringify(args));
        if (channel === "inf:home:arrive") {
          order = sent;
          void to.incoming.answer(channel, sent);
          // It stops as it starts the first mate, its record already in place; its connection goes with it.
          await vi.waitFor(() =>
            expect(existsSync(join(to.homeData, "devices", "home-number.json"))).toBe(true),
          );
          throw new DeviceOutOfReachError();
        }
        return JSON.parse(
          JSON.stringify(await to.incoming.answer(channel as HomeMoveOrderChannel, sent)),
        );
      },
    });
    await outgoing.start("mini");
    await vi.waitFor(() => {
      expect(order).toBeDefined();
      expect(existsSync(join(to.homeData, "devices", "home-number.json"))).toBe(true);
    });
    // The work mode there starts again, with nothing in memory of the arrive, and cannot start the first mate.
    const restarted = to.incomingAt(async () => false);
    await expect(restarted.answer("inf:home:arrive", order)).rejects.toThrow(
      "The move was cut short here and is undone.",
    );
    // The record is as it was; the move's own files wait in the work folder until it is let go.
    expect(
      filesUnder(to.homeData).filter((path) => !path.startsWith(`./work/${HOME_ARRIVING_DIR}/`)),
    ).toEqual(before);
    expect(to.started).toEqual([]);
    const [{ move: moveId }] = order as [{ move: string }];
    expect(await restarted.answer("inf:home:abandon", [{ move: moveId }])).toEqual({
      dropped: true,
      kept: null,
    });
    expect(filesUnder(join(to.homeData, "work", HOME_ARRIVING_DIR, moveId))).toEqual([]);
    expect(progress.at(-1)?.stage).toBe("arriving");
  });

  it("keeps a move a restart cut short while the first mate started, since it may run on the placed record, and refuses its abandon", async () => {
    const old = oldHome();
    // The destination stops while it starts the first mate: its arrive never answers.
    const to = destination(() => new Promise<boolean>(() => {}));
    let order: unknown;
    const { outgoing, progress, handOvers } = move(old, to, {
      ask: async (_id, channel, args) => {
        const sent = JSON.parse(JSON.stringify(args));
        if (channel === "inf:home:arrive" && order === undefined) {
          order = sent;
          void to.incoming.answer(channel, sent);
          await vi.waitFor(() =>
            expect(existsSync(join(to.homeData, "devices", "home-number.json"))).toBe(true),
          );
          // The work mode there starts again; the first mate it starts now answers.
          to.incoming = to.incomingAt(async () => {
            to.started.push(to.homeData);
            return true;
          });
          throw new DeviceOutOfReachError();
        }
        return JSON.parse(
          JSON.stringify(await to.incoming.answer(channel as HomeMoveOrderChannel, sent)),
        );
      },
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
    expect(handOvers).toEqual([expect.objectContaining({ homeNumber: 2 })]);
    expect(to.started).toEqual([to.homeData]);
    expect(readHomeNumber(join(to.homeData, "devices"))).toBe(2);
    expect(existsSync(join(to.homeData, "firstmate.db"))).toBe(true);
    const [{ move: moveId }] = order as [{ move: string }];
    expect(await to.incoming.answer("inf:home:abandon", [{ move: moveId }])).toEqual({
      dropped: false,
    });
  });

  it("settles an arrive a restart cut short once, however many abandons and arrives the old home asks meanwhile", async () => {
    const old = oldHome();
    // The destination stops while it starts the first mate: its arrive never answers.
    const to = destination(() => new Promise<boolean>(() => {}));
    let order: [{ move: string; homeNumber: number; manifestSha256: string }] | undefined;
    const { outgoing } = move(old, to, {
      ask: async (_id, channel, args) => {
        const sent = JSON.parse(JSON.stringify(args));
        if (channel === "inf:home:arrive") {
          order = sent;
          void to.incoming.answer(channel, sent);
          // The old home quits here; the test asks its orders itself.
          return new Promise(() => {});
        }
        return JSON.parse(
          JSON.stringify(await to.incoming.answer(channel as HomeMoveOrderChannel, sent)),
        );
      },
    });
    await outgoing.start("mini");
    await vi.waitFor(() =>
      expect(existsSync(join(to.homeData, "devices", "home-number.json"))).toBe(true),
    );
    // The work mode there starts again; starting the first mate takes a moment.
    let starts = 0;
    let letStart: (started: boolean) => void = () => {};
    to.incoming = to.incomingAt(() => {
      starts++;
      return new Promise<boolean>((resolve) => {
        letStart = resolve;
      });
    });
    const [{ move: moveId }] = order as NonNullable<typeof order>;
    const abandons = [
      to.incoming.answer("inf:home:abandon", [{ move: moveId }]),
      to.incoming.answer("inf:home:abandon", [{ move: moveId }]),
    ];
    const arrive = to.incoming.answer("inf:home:arrive", order as NonNullable<typeof order>);
    await vi.waitFor(() => expect(starts).toBe(1));
    letStart(true);
    expect(await Promise.all(abandons)).toEqual([{ dropped: false }, { dropped: false }]);
    expect(await arrive).toMatchObject({ addresses: ["192.168.1.30:47213"] });
    expect(starts).toBe(1);
    expect(existsSync(join(to.homeData, "firstmate.db"))).toBe(true);
  });

  it("keeps the first mate stopped across a restart of the old home, and asks the destination again from its mark", async () => {
    const old = oldHome();
    const to = destination();
    const first = move(old, to, {
      ask: async (_id, channel, args) => {
        const answer = await to.incoming.answer(
          channel as HomeMoveOrderChannel,
          JSON.parse(JSON.stringify(args)),
        );
        // The old home quits before the destination's answer reaches it.
        if (channel === "inf:home:arrive") return new Promise(() => {});
        return JSON.parse(JSON.stringify(answer));
      },
    });
    await first.outgoing.start("mini");
    await vi.waitFor(() => expect(to.started).toHaveLength(1));
    expect(movePending(join(old.userData, "home-moving"))).toBe(true);
    expect(first.handOvers).toEqual([]);
    // The old home cannot ask for the committed arrival while managed access is off.
    let restricted = AbortSignal.abort(new Error(REMOTE_ACCESS_DISABLED));
    let attempts = 0;
    const second = move(old, to, {
      remoteAccessSignal: () => restricted,
      inReach: () => !restricted.aborted,
      ask: async (_id, channel, args) => {
        attempts++;
        if (restricted.aborted) throw new DeviceOutOfReachError();
        return to.incoming.answer(channel as HomeMoveOrderChannel, args);
      },
    });
    expect(await second.outgoing.resume()).toBe(true);
    expect(attempts).toBe(1);
    expect(second.handOvers).toEqual([]);
    restricted = new AbortController().signal;
    expect(second.outgoing.startHere().ok).toBe(false);
    expect(await finished(second.progress)).toMatchObject({ stage: "moved" });
    expect(second.held).toEqual([HOME_MOVE_WORDS.holding("Mac mini")]);
    expect(second.handOvers).toEqual([expect.objectContaining({ homeNumber: 2 })]);
    expect(to.started).toHaveLength(1);
    expect(await move(oldHome(), destination()).outgoing.resume()).toBe(false);
  });

  it("keeps asking the abandon when the destination refuses it, and starts the first mate here only once it dropped the move", async () => {
    const old = oldHome();
    const to = destination(async () => false);
    let refusals = 0;
    const { outgoing, progress, handOvers } = move(old, to, {
      ask: async (_id, channel, args) => {
        if (channel === "inf:home:abandon" && refusals++ === 0)
          throw new Error("A folder there is in use.");
        return JSON.parse(
          JSON.stringify(
            await to.incoming.answer(
              channel as HomeMoveOrderChannel,
              JSON.parse(JSON.stringify(args)),
            ),
          ),
        );
      },
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "failed" });
    expect(progress.map((step) => step.text)).toContain(
      HOME_MOVE_WORDS.notDropped("Mac mini", "A folder there is in use."),
    );
    expect(handOvers).toEqual([null]);
    expect(movePending(join(old.userData, "home-moving"))).toBe(false);
  }, 15_000);

  it("offers to start the first mate here again only once the destination stayed out of reach a while, and then the old home takes the higher home number and stops asking", async () => {
    const old = oldHome();
    const to = destination();
    let clock = 1_000_000;
    let arrives = 0;
    let back = false;
    const raised: number[] = [];
    const removed: string[] = [];
    const { outgoing, progress, handOvers } = move(old, to, {
      now: () => clock,
      inReach: () => back,
      raiseHomeNumber: (homeNumber) => raised.push(homeNumber),
      removeMovedHome: (deviceId) => removed.push(deviceId),
      ask: async (_id, channel, args) => {
        // The destination goes dark for good once the old home stopped.
        if (channel === "inf:home:arrive") {
          arrives++;
          throw new DeviceOutOfReachError();
        }
        return JSON.parse(
          JSON.stringify(
            await to.incoming.answer(
              channel as HomeMoveOrderChannel,
              JSON.parse(JSON.stringify(args)),
            ),
          ),
        );
      },
    });
    await outgoing.start("mini");
    await vi.waitFor(() => expect(arrives).toBe(1));
    // Too soon: the old home keeps asking and offers nothing.
    expect(progress.some((step) => step.startHere)).toBe(false);
    expect(outgoing.startHere()).toEqual({
      ok: false,
      text: HOME_MOVE_WORDS.stillAsking("Mac mini"),
    });
    clock += START_HERE_OFFER_MS;
    await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ startHere: true }), {
      timeout: 5_000,
    });
    // The destination comes back for a moment: the offer goes and Start here is refused.
    back = true;
    await vi.waitFor(() => expect(progress.at(-1)?.startHere).toBeUndefined(), { timeout: 5_000 });
    expect(outgoing.startHere().ok).toBe(false);
    // Out of reach again, the wait starts over.
    back = false;
    const asked = arrives;
    await vi.waitFor(() => expect(arrives).toBeGreaterThan(asked), { timeout: 5_000 });
    expect(outgoing.startHere().ok).toBe(false);
    clock += START_HERE_OFFER_MS;
    await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ startHere: true }), {
      timeout: 5_000,
    });
    expect(outgoing.startHere()).toEqual({
      ok: true,
      text: HOME_MOVE_WORDS.startedHere("Mac mini"),
    });
    // One above the number the destination would take, so devices refuse it if it comes back.
    expect(raised).toEqual([3]);
    expect(removed).toEqual(["old-home"]);
    expect(movePending(join(old.userData, "home-moving"))).toBe(false);
    expect(handOvers).toEqual([null]);
    expect(progress.at(-1)).toMatchObject({
      stage: "failed",
      text: HOME_MOVE_WORDS.startedHere("Mac mini"),
    });
    const last = arrives;
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(arrives).toBe(last);
    expect(handOvers).toEqual([null]);
    expect(outgoing.startHere().ok).toBe(false);
  }, 30_000);

  it("refuses an abandon once the first mate arrived, so the old home never starts beside it", async () => {
    const old = oldHome();
    const to = destination();
    let moveId = "";
    const { outgoing, progress } = move(old, to, {
      ask: async (_id, channel, args) => {
        const sent = JSON.parse(JSON.stringify(args));
        if (channel === "inf:home:arrive") moveId = sent[0].move;
        return JSON.parse(
          JSON.stringify(await to.incoming.answer(channel as HomeMoveOrderChannel, sent)),
        );
      },
    });
    await outgoing.start("mini");
    expect(await finished(progress)).toMatchObject({ stage: "moved" });
    expect(await to.incoming.answer("inf:home:abandon", [{ move: moveId }])).toEqual({
      dropped: false,
    });
    expect(existsSync(join(to.homeData, "firstmate.db"))).toBe(true);
  });
});
