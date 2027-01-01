import type { ContainerRuntime, RuntimeFact } from "@shared/runsIn";
import { describe, expect, it } from "vitest";
import { CONTAINER_APP_STATES, containerAppsOf } from "./containerApps";

/**
 * Settings asks the project's chosen computer how its container apps are, and
 * shows no state for one that cannot say (the captain's answer to INF-19653's
 * review question, INF-18976).
 */
const HOME_STATES: Record<ContainerRuntime, RuntimeFact["state"]> = {
  docker: "ready",
  podman: "missing",
  container: "stopped",
  "tart-linux": "ready",
  "tart-macos": "ready",
};
const THERE: RuntimeFact[] = [
  { runtime: "docker", state: "missing" },
  { runtime: "podman", state: "ready" },
  { runtime: "container", state: "missing" },
];

function asked(
  deviceId: string | null,
  there: {
    guests?: boolean;
    inReach?: boolean;
    changes?: string[];
    answer?: () => Promise<unknown>;
  } = {},
) {
  const asks: unknown[][] = [];
  const answer = containerAppsOf(deviceId, {
    guests: there.guests ?? false,
    fact: async (runtime) => ({ runtime, state: HOME_STATES[runtime] }),
    work: {
      inReach: () => there.inReach ?? true,
      version: () => ({ changes: there.changes ?? [CONTAINER_APP_STATES] }),
      ask: (...args: unknown[]) => {
        asks.push(args);
        return (there.answer ?? (async () => THERE))();
      },
    } as never,
    timeoutMs: 20,
  });
  return { answer, asks };
}

describe("a computer's container apps", () => {
  it("are the home's own for null, with no other computer asked", async () => {
    const { answer, asks } = asked(null);
    expect(await answer).toEqual([
      { runtime: "docker", state: "ready" },
      { runtime: "podman", state: "missing" },
      { runtime: "container", state: "stopped" },
    ]);
    expect(asks).toEqual([]);
  });

  it("are what the named computer says, never the home's", async () => {
    const { answer, asks } = asked("mini");
    expect(await answer).toEqual(THERE);
    expect(asks).toEqual([["mini", "inf:computer:container-apps", []]]);
  });

  // INF-18978: a project may run in a virtual machine, and a side from before that reads a list with
  // one in it as no answer at all (docs/contract.md, "The version rule": a new member of a closed set).
  it("name the virtual machines only to an asker that knows them, and ask only a computer that does", async () => {
    const guests = ["tart-linux", "tart-macos"];
    const names = async (asker: boolean) =>
      (await asked(null, { guests: asker }).answer)?.map(({ runtime }) => runtime);
    expect(await names(true)).toEqual(expect.arrayContaining(guests));
    expect(await names(false)).not.toEqual(expect.arrayContaining(guests.slice(0, 1)));
    const orders = async (changes: string[]) => {
      const { answer, asks } = asked("mini", { guests: true, changes });
      await answer;
      return asks.map((ask) => ask[2]);
    };
    expect(await orders([CONTAINER_APP_STATES])).toEqual([[]]);
    expect(await orders([CONTAINER_APP_STATES, "tart-guests"])).toEqual([[{ guests: true }]]);
  });

  it("are not asked of a computer out of reach or from before the read", async () => {
    for (const there of [{ inReach: false }, { changes: [] }]) {
      const { answer, asks } = asked("mini", there);
      expect(await answer).toBeNull();
      expect(asks).toEqual([]);
    }
  });

  it("are unknown where the answer is late, refused or in a form this build does not know", async () => {
    for (const answer of [
      () => new Promise(() => {}),
      () => Promise.reject(new Error("the connection closed")),
      async () => [{ runtime: "docker", state: "asleep" }],
    ])
      expect(await asked("mini", { answer }).answer).toBeNull();
  });
});
