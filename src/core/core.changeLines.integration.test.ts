import { rmSync } from "node:fs";
import type { OwnWindowAsked } from "@shared/ownWindow";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { fakeHost, quotaFixture, serveConnection } from "../../tests/helpers/bootedCore";
import { connectClient } from "../../tests/helpers/connectionClient";
import { ANOTHER_USER } from "../../tests/helpers/connectionHome";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { CONTRACT_CHANGES } from "./connection/contractChanges";
import { claimLink } from "./devices/dial";
import { CHANGE_LINE_LIMIT_MS, ChangeLines } from "./dispatcher/changeLines";
import { type Core, startCore } from "./index";
import { START_AT_LOGIN_ANSWER_MS } from "./ownWindow";
import { createAppTools } from "./pi/appTools";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Intent: outside issue #2549, "a setting change or a request to another computer that never
// answers no longer blocks every later setting change, Keep on a direction included": the whole
// core, the first mate's own app_change and a paired computer over the real connection.

let dir: string;
let core: Core;
let served: Awaited<ReturnType<typeof serveConnection>>;

beforeAll(async () => {
  dir = scratchDir("infinitary-change-lines-");
  process.env.PI_OFFLINE = "1";
  quotaFixture("infinitary-change-lines-quota-");
  core = await startCore(fakeHost(dir).host, { startedByCommand: true });
  served = await serveConnection(core);
  core.services.workDevices.attach(served.connection);
}, 60_000);

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await served?.connection.close();
  await core?.dispose();
  await catalogRefreshesSettled();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.INFINITARY_QUOTA_FIXTURE_DIR;
}, 60_000);

/** The first mate saving a direction, as it does after the captain's Keep. */
const keep = async (text: string, signal?: AbortSignal): Promise<string> => {
  const change = createAppTools({
    dispatch: core.dispatch,
    actor: () => ({ kind: "firstmate", wake: "captain" }),
  }).find((tool) => tool.name === "app_change");
  if (!change) throw new Error("Missing app_change");
  const answer = await change.run(
    { action: "direction", value: { op: "add", text }, evidence: "The captain pressed Keep." },
    signal,
  );
  return answer.text;
};

const kept = async (text: string): Promise<number> => {
  const directions = await core.dispatch("inf:knowledge:directions", []);
  if (directions.state !== "ready") throw new Error(directions.reason);
  return directions.rows.filter((row) => row.text === text).length;
};

/** A computer that runs work, connected and in reach, that never answers `silent`. */
const silentComputer = async (name: string, silent: string) => {
  const { link } = await core.dispatch("inf:devices:invite", [{ kind: "work", at: served.at }]);
  await served.connection.settled();
  // Another user's computer on the same machine is named by that user.
  const user = { ...ANOTHER_USER, name: name.toLowerCase() };
  const grant = await claimLink(link, { kind: "work", name, user });
  const client = await connectClient(grant, {
    as: "work",
    changes: CONTRACT_CHANGES.names,
    answer: (channel) => {
      if (channel.endsWith(silent)) return new Promise(() => {});
      throw new Error("Nothing here.");
    },
  });
  await expect.poll(() => core.services.workDevices.inReach(grant.deviceId)).toBe(true);
  const asked = () => client.asked.filter(({ channel }) => channel.endsWith(silent)).length;
  return { deviceId: grant.deviceId, client, asked };
};

it("saves a direction while Refresh waits on a computer that never answers", async () => {
  const studio = await silentComputer("Studio", "sign-ins:read-allowance");
  let refreshed = false;
  const refresh = core.dispatch("inf:quota:refresh", []).then(() => {
    refreshed = true;
  });
  await expect.poll(studio.asked).toBe(1);

  await keep("Water the garden at dawn.");

  expect(await kept("Water the garden at dawn.")).toBe(1);
  expect(refreshed).toBe(false);
  await studio.client.close();
  await refresh;
});

it("holds only a computer's own next change behind one it never answers", async () => {
  const attic = await silentComputer("Attic", "sign-ins:commit-identity");
  const set = () =>
    core.dispatch("inf:forges:commit-identity", [
      "github.com",
      null,
      "a".repeat(64),
      attic.deviceId,
    ]);
  const first = set().catch((error: Error) => error.message);
  await expect.poll(attic.asked).toBe(1);
  const second = set().catch((error: Error) => error.message);

  await keep("Prune the roses in March.");

  expect(await kept("Prune the roses in March.")).toBe(1);
  expect(attic.asked()).toBe(1);
  await attic.client.close();
  expect(await first).toBe("Attic is out of reach, so nothing was sent.");
  expect(await second).toBe("Attic is out of reach, so nothing was sent.");
});

it("gives up on a window that never answers, and never saves what was given up behind it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const asked: OwnWindowAsked["ask"][] = [];
  const detach = core.events.subscribe((channel, payload) => {
    if (channel === "inf:own-window:ask") asked.push((payload as OwnWindowAsked).ask);
  });
  await core.dispatch(
    "inf:own-window:here",
    [],
    { kind: "captain" },
    { show: () => {}, onGone: () => {} },
  );
  const login = core
    .dispatch("inf:presence:set", [{ startAtLogin: true, showInDock: true }])
    .catch((error: Error) => error.message);
  await vi.waitFor(() => expect(asked.length).toBe(1));
  const call = new AbortController();
  const givenUp = keep("Paint the fence.", call.signal);
  const later = keep("Oil the gate.");
  await vi.advanceTimersByTimeAsync(START_AT_LOGIN_ANSWER_MS - 1);
  call.abort();
  expect(await givenUp).toContain("nothing was changed");
  expect(await kept("Oil the gate.")).toBe(0);

  await vi.advanceTimersByTimeAsync(1);

  expect(await login).toBe(
    "Infinitary's window on this computer did not answer about start at login. Check the switch, then try again.",
  );
  await later;
  expect(await kept("Oil the gate.")).toBe(1);
  expect(await kept("Paint the fence.")).toBe(0);
  detach();
});

// The rule its fix must hold: a late answer never overwrites a newer choice. A project's settings
// are saved beside the settings store, so they are checked here on the project itself.
it("keeps a project's newer choice when an earlier change of it answers late", async () => {
  const { repo } = await core.services.repos.setup({ kind: "init", name: "garden" });
  const lines = new ChangeLines(() => undefined);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const late = lines
    .run("own", { action: "project-settings" }, async () => {
      await held;
      core.services.repos.configure(repo.id, { rigor: "reviewed" });
    })
    .catch((error: Error) => error.message);
  const newer = lines.run("own", { action: "project-settings" }, async () => {
    core.services.repos.configure(repo.id, { rigor: "quick" });
  });
  await vi.advanceTimersByTimeAsync(CHANGE_LINE_LIMIT_MS);
  await newer;
  answer();
  expect(await late).toBe(
    "That change got no answer in time, and the setting was changed again since. The newer choice was kept.",
  );
  expect(core.services.repos.get(repo.id)?.rigor).toBe("quick");
});
