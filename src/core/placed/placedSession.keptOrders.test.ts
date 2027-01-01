/**
 * A stop or a message asked of a computer that falls silent before it answers: the home finds
 * that computer out of reach only 30 to 60 seconds later, and until it wakes, which can be hours,
 * the order is kept. Whoever asked stops waiting once the home finds it out of reach; the order
 * still goes once, in order, when the computer is back.
 */
import type { WorkOrderChannel } from "@shared/work";
import { describe, expect, it } from "vitest";
import { CLAUDE_CONTROL_PROFILE } from "../claude/claudeQueryCore";
import { DeviceOutOfReachError } from "../connection/connection";
import { KeptUntilBack } from "./crewMachines";
import { PlacedSession, type PlacedSessionLink } from "./placedSession";

type Sent = { channel: WorkOrderChannel; args: unknown };

/** A computer that takes orders but answers none until the home finds it gone or it is back. */
function silentComputer() {
  let inReach = true;
  let answering = false;
  const sent: Sent[] = [];
  const unanswered: { reject: (error: Error) => void }[] = [];
  let refuse: Error | undefined;
  const link: PlacedSessionLink = {
    task: "t-1",
    backend: "claude",
    recordDir: "/tmp/t-1",
    callbacks: undefined,
    order: (channel, args) => {
      if (!inReach) return Promise.reject(new DeviceOutOfReachError());
      sent.push({ channel, args });
      if (refuse) return Promise.reject(refuse);
      if (answering)
        return Promise.resolve(
          (channel === "inf:session:steer" ? { delivered: true } : { ok: true }) as never,
        );
      return new Promise((_resolve, reject) => {
        unanswered.push({ reject });
      });
    },
    inReach: () => inReach,
    takesIdleLetGo: () => false,
    takesFirstSteer: () => false,
    takesBackgroundCommands: () => false,
    copy: async () => {},
    interrupted: () => "",
    unheard: () => "",
    released: () => {},
  };
  const placed = new PlacedSession(link, CLAUDE_CONTROL_PROFILE, {
    sessionId: "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b",
    backend: "claude",
    controlProfile: CLAUDE_CONTROL_PROFILE,
    streaming: false,
  });
  return {
    placed,
    sent,
    /** The home finds it gone: the orders it never answered fail as the connection's do. */
    noticed() {
      inReach = false;
      for (const order of unanswered.splice(0))
        order.reject(
          new DeviceOutOfReachError("The connection to that computer went mid-request."),
        );
    },
    back(refusing?: Error) {
      inReach = true;
      answering = true;
      refuse = refusing;
      placed.reached();
    },
  };
}

const settled = async <T>(promise: Promise<T>) => {
  let result: { value: T } | { error: unknown } | undefined;
  promise.then(
    (value) => {
      result = { value };
    },
    (error: unknown) => {
      result = { error };
    },
  );
  for (let i = 0; i < 10; i++) await Promise.resolve();
  return result;
};

const steerTexts = (sent: Sent[]) =>
  sent
    .filter((order) => order.channel === "inf:session:steer")
    .map((order) => (order.args as [{ text: string }])[0].text);

const orderIds = (sent: Sent[]) =>
  sent.map((order) => (order.args as [{ orderId: string }])[0].orderId);

describe("an order asked of a computer that falls silent before it answers", () => {
  it("lets a stop's caller go once the home finds the computer gone, and stops it there once it is back", async () => {
    const computer = silentComputer();
    const stop = computer.placed.abort();
    expect(await settled(stop)).toBeUndefined();
    computer.noticed();
    expect(await settled(stop)).toEqual({ value: undefined });
    computer.back();
    await settled(Promise.resolve());
    // Asked again under its first order id, which the computer answers once.
    expect(computer.sent.map((order) => order.channel)).toEqual([
      "inf:session:abort",
      "inf:session:abort",
    ]);
    expect(new Set(orderIds(computer.sent)).size).toBe(1);
  });

  it("answers a message as kept, and sends it and the next once each, in order, once it is back", async () => {
    const computer = silentComputer();
    const first = computer.placed.steer("Make it blue too.");
    const second = computer.placed.steer("And one more thing.");
    expect(await settled(first)).toBeUndefined();
    computer.noticed();
    const firstAnswer = await settled(first);
    expect(firstAnswer && "error" in firstAnswer && firstAnswer.error).toBeInstanceOf(
      KeptUntilBack,
    );
    const secondAnswer = await settled(second);
    expect(secondAnswer && "error" in secondAnswer && secondAnswer.error).toBeInstanceOf(
      KeptUntilBack,
    );
    expect(computer.placed.takeUndeliveredSteers()).toEqual([]);

    computer.back();
    await settled(Promise.resolve());
    expect(steerTexts(computer.sent)).toEqual([
      "Make it blue too.",
      "And one more thing.",
      "Make it blue too.",
      "And one more thing.",
    ]);
    expect(orderIds(computer.sent).slice(2)).toEqual(orderIds(computer.sent).slice(0, 2));
    expect(computer.placed.takeUndeliveredSteers()).toEqual([]);
  });

  it("gives a kept message's words back for the turn's end when the returning computer refuses it", async () => {
    const computer = silentComputer();
    const steer = computer.placed.steer("Make it blue too.");
    computer.noticed();
    await settled(steer);
    computer.back(new Error("No conversation is open there."));
    await settled(Promise.resolve());
    expect(computer.placed.takeUndeliveredSteers()).toEqual(["Make it blue too."]);
  });

  it("still answers a message the computer takes before it falls silent", async () => {
    const computer = silentComputer();
    computer.back();
    expect(await settled(computer.placed.steer("Make it blue too."))).toEqual({
      value: undefined,
    });
  });
});
