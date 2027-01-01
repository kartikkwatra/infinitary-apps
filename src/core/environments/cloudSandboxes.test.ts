import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { type KeyedService, keyedService } from "../../../tests/helpers/keyedServices";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PROVIDERS } from "../../../worker-environments/drivers/cloud/providers.ts";
import { wordSaid } from "../../shared/i18n/said";
import { CloudSpendingStore } from "../storage/cloudSpendingStore";
import { type AppDatabase, openInMemoryDatabase } from "../storage/db";
import { type CloudSandboxes, type CloudTask, cloudSandboxes } from "./cloudSandboxes";
import { TaskEnvironments } from "./taskEnvironments";

/**
 * INF-18980's goal: "Each provider's key is kept in Secrets and never enters
 * the environment"; INF-23026's approved design: "A key is tried first, kept
 * in Secrets, and opens a row", "A new task takes the first provider in the
 * captain's order with a working key and room", "Each account has its own
 * key, order, limit, Stops after and list"; INF-18770's: a task that cannot
 * start says why by name. Secrets is the real controller over disposable
 * custody, the accounts the real tables, and every provider a local server
 * that takes one key.
 */

const KEY = "e2b_invented-key-for-tests";

const on = vi.hoisted(() => ({ platform: "darwin" as NodeJS.Platform }));
vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => on.platform,
}));

let stand: KeyedService;
let secrets: ReturnType<typeof integrationKeys>;
let db: AppDatabase;
let cloud: CloudSandboxes;
let environments: TaskEnvironments;
/** What the integrations' own settings say, by connection. */
let paused: Set<string>;
let served: Set<string>;

/** The accounts as the app opens them when it starts, on the platform of that moment. */
const open = () => {
  const dataDir = scratchDir("cloud-accounts-");
  environments = new TaskEnvironments({
    stateDir: dataDir,
    scriptsDir: "worker-environments",
    owner: "this-app",
    folderOf: () => dataDir,
    runsInside: () => true,
    cloud: {
      ...none,
      hosts: (id, hooks) => cloud.clouds.hosts(id, hooks),
    },
  });
  const cloud = cloudSandboxes({
    db,
    secrets: secrets.keys,
    dataDir,
    resourcesDir: ".",
    taskOf: (taskId) => tasks[taskId],
    standing: (id) => ({
      name: id === "e2b" ? "E2B" : id,
      paused: paused.has(id),
      served: served.has(id),
    }),
    environments: () => environments,
    now: () => Date.now(),
    changed: () => {},
    address: stand.url,
    log: () => {},
  });
  return cloud;
};
const none = {
  connections: () => [],
  name: () => undefined,
  choose: () => "",
  refusal: () => undefined,
};

beforeEach(async () => {
  stand = await keyedService("e2b", KEY);
  secrets = integrationKeys();
  db = openInMemoryDatabase();
  paused = new Set();
  served = new Set(["e2b", "e2b-2"]);
  cloud = open();
});
afterEach(async () => {
  on.platform = "darwin";
  vi.useRealTimers();
  cloud.dispose();
  void environments.dispose();
  await stand.close();
  db.close();
});

const shop = { repoId: "website", projectId: "shop" };
const tasks: Record<string, CloudTask> = {
  task: { ...shop, key: "SHOP-1", title: "Fix the cart", open: true },
  stopped: { ...shop, key: "SHOP-2", title: "Write the help page", open: true },
  closed: { ...shop, key: "SHOP-3", title: "Rename the button", open: false },
};

const e2b = { provider: "e2b", key: KEY } as const;
const chosen = () => {
  try {
    return cloud.clouds.choose("task");
  } catch (error) {
    return (error as Error).message;
  }
};
const refused = () => {
  const said = cloud.clouds.refusal("task");
  return said && wordSaid(said);
};
/** Another task's machine of E2B's default size, running for this many hours. */
const spend = (connection: string, hours: number, id = `another-${connection}`) => {
  const { price, size } = PROVIDERS.e2b({
    withKey: () => Promise.reject(),
    folder: ".",
    env: () => ({}),
  });
  const spent = new CloudSpendingStore(db);
  expect(spent.reserve(connection, id, price(size({})), hours * 3_600_000)).toEqual({ ok: true });
};

describe("an account at a cloud provider", () => {
  it("opens with a key the provider took, kept in Secrets alone", async () => {
    expect(await cloud.add(e2b)).toBe("e2b");
    expect(stand.asked.map(({ key }) => key)).toEqual([KEY]);
    expect(cloud.view("e2b")).toEqual({
      provider: "e2b",
      limitUsd: 10,
      leaseMinutes: 30,
      usedUsd: 0,
      tasks: [],
      allowed: [],
    });
    const [entry] = await secrets.entries();
    expect(entry).toMatchObject({ consumer: "cloud-sandboxes" });
    expect(db.serialize().toString("latin1")).not.toContain(KEY);
    // The person's own click on Connect was the consent.
    expect(secrets.cards).toEqual([]);
  });

  // A bearer header carries the spaces before a pasted key, where E2B's own header drops them.
  it("sends a pasted key without the spaces around it", async () => {
    await expect(cloud.add({ provider: "boat", key: `  ${KEY}\n` })).rejects.toThrow();
    expect(stand.asked[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it("does not open with a key the provider refuses, which is kept nowhere", async () => {
    await expect(cloud.add({ ...e2b, key: "e2b_another-key" })).rejects.toThrow(
      "E2B refused this key. Paste a working one.",
    );
    expect(cloud.connections()).toEqual([]);
    expect(await secrets.entries()).toEqual([]);
  });

  it("takes another key in place of its own, which Secrets then forgets, and leaves with its key", async () => {
    await cloud.add(e2b);
    const [before] = await secrets.entries();
    stand.takes("e2b_a-newer-key");
    await cloud.setKey("e2b", "e2b_a-newer-key");
    const entries = await secrets.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.ref).not.toBe(before?.ref);
    await cloud.remove("e2b");
    expect(await secrets.entries()).toEqual([]);
    expect(cloud.connections()).toEqual([]);
  });

  // The driver asks a provider that does not answer five times over five seconds.
  it("forgets nothing on Remove while its provider does not answer", {
    timeout: 20_000,
  }, async () => {
    await cloud.add(e2b);
    await stand.close();
    await expect(cloud.remove("e2b")).rejects.toThrow("nothing was removed");
    expect(cloud.connections()).toHaveLength(1);
    expect(await secrets.entries()).toHaveLength(1);
  });

  // The approved row's Running now, and Remove, which "names the tasks and asks": a task whose
  // machine stopped still has its work there, and a closed one has none.
  it("names the open tasks that work there, the running ones first", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await cloud.add(e2b);
    spend("e2b", 0.5, "stopped-00000000");
    spend("e2b", 0.5, "closed-00000000");
    vi.setSystemTime(Date.now() + 3_600_000);
    spend("e2b", 0.5, "task-00000000");
    expect(cloud.view("e2b")?.tasks).toEqual([
      { task: "SHOP-1", title: "Fix the cart", running: true },
      { task: "SHOP-2", title: "Write the help page", running: false },
    ]);
  });

  // Found in review: a window that had read an older limit put it back as it saved the lease.
  it("has limits of its own, each changed alone", async () => {
    await cloud.add(e2b);
    await cloud.add({ ...e2b, name: "Client work" });
    cloud.setLimits("e2b", { limitUsd: 40, leaseMinutes: 60 });
    cloud.setLimits("e2b", { limitUsd: 5 });
    expect(cloud.view("e2b")).toMatchObject({ limitUsd: 5, leaseMinutes: 60 });
    cloud.setLimits("e2b", { leaseMinutes: 15 });
    expect(cloud.view("e2b")).toMatchObject({ limitUsd: 5, leaseMinutes: 15 });
    expect(cloud.view("e2b-2")).toMatchObject({ limitUsd: 10, leaseMinutes: 30 });
    expect(cloud.connections().map(({ name }) => name)).toEqual([undefined, "Client work"]);
  });
});

describe("a new task's account", () => {
  beforeEach(async () => {
    await cloud.add(e2b);
    await cloud.add({ ...e2b, name: "Client work" });
    cloud.allow(
      cloud.connections().map(({ id }) => id),
      ["website"],
    );
  });

  it("is the first in the person's order that can take it", () => {
    expect(chosen()).toBe("e2b");
    cloud.first("e2b-2");
    expect(chosen()).toBe("e2b-2");
    cloud.first("e2b");
    expect(chosen()).toBe("e2b");
  });

  it.each([
    ["paused", () => paused.add("e2b")],
    ["kept from the project by Use on", () => served.delete("e2b")],
    [
      "without room under its limit",
      () => {
        cloud.setLimits("e2b", { limitUsd: 1, leaseMinutes: 60 });
        spend("e2b", 5);
      },
    ],
    [
      "whose key the provider refused",
      async () => {
        stand.takes("e2b_the-other-account's-key");
        expect(await cloud.reaches("e2b")).toBe(false);
      },
    ],
  ])("skips one %s", async (_, set) => {
    await set();
    expect(chosen()).toBe("e2b-2");
  });
});

describe("a task that no cloud provider can take", () => {
  it("names what is missing in turn: a provider, its Use on, the project's yes, then room", async () => {
    expect(refused()).toBe(
      "No cloud sandbox provider is connected. Connect one in Settings → Integrations, then start the task again.",
    );
    await cloud.add(e2b);
    served.clear();
    expect(refused()).toBe(
      "E2B does not serve this project. Change its Use on in Settings → Integrations, then start the task again.",
    );
    served.add("e2b");
    expect(refused()).toBe(
      "This project’s code may not go to E2B yet. Allow it in the project’s settings, under Runs on, then start the task again.",
    );
    cloud.allow(["e2b"], ["another"]);
    expect(refused()).toContain("may not go to E2B yet");
    cloud.allow(["e2b"], ["website"]);
    expect(refused()).toBeUndefined();
    paused.add("e2b");
    expect(refused()).toBe(
      "E2B is paused, so no cloud sandbox starts there. Turn it on in Settings → Integrations, then start the task again.",
    );
    paused.clear();
    cloud.setLimits("e2b", { limitUsd: 1, leaseMinutes: 60 });
    spend("e2b", 5);
    expect(refused()).toBe(
      "E2B’s monthly limit of $1 has no room for another cloud sandbox. Raise it in Settings → Integrations, or wait for next month.",
    );
  });

  // INF-24121's approved plan: the ask names the account, and comes only where a yes starts the task.
  it("asks for the person's yes only at an account that a yes alone would open", async () => {
    expect(cloud.offered()).toBe(false);
    await cloud.add(e2b);
    expect(cloud.offered()).toBe(true);
    expect(cloud.asks("task")).toEqual({ id: "e2b", name: "E2B", limitUsd: 10 });
    paused.add("e2b");
    expect(cloud.asks("task")).toBeUndefined();
    expect(refused()).toContain("E2B is paused");
    paused.clear();
    served.clear();
    expect(cloud.asks("task")).toBeUndefined();
    served.add("e2b");
    cloud.allow(["e2b"], ["website"]);
    expect(cloud.asks("task")).toBeUndefined();
  });

  // The same plan's Details row: "boat.dev, $0.04 so far", which is time run and never time set aside.
  it("says what a task's machines have cost and at whose account, and nothing for a task that had none", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await cloud.add(e2b);
    expect(cloud.spent("task")).toBeUndefined();
    spend("e2b", 5, "task-00000000");
    spend("e2b", 5, "stopped-00000000");
    vi.setSystemTime(Date.now() + 3_600_000);
    const spent = cloud.spent("task");
    expect(spent?.provider).toBe("E2B");
    // E2B's 2 processors at $0.000014 and 4 GiB at $0.0000045 a second, for one hour.
    expect(spent?.usd).toBeCloseTo(0.1656, 4);
  });

  it("says the provider refused its key once a request of the app's own came back so, and not after another key", async () => {
    await cloud.add(e2b);
    cloud.allow(["e2b"], ["website"]);
    stand.takes("e2b_the-key-was-revoked");
    expect(await cloud.reaches("e2b")).toBe(false);
    expect(refused()).toBe(
      "E2B refused its API key. Give it a working one in Settings → Integrations, then start the task again.",
    );
    await cloud.setKey("e2b", "e2b_the-key-was-revoked");
    expect(refused()).toBeUndefined();
  });

  // Its live check's words: "set one for a task that runs on another computer or on Windows. Each is
  // refused by name before anything is created, and says what can be used instead."
  it("is refused by name on Windows", async () => {
    await cloud.add(e2b);
    cloud.allow(["e2b"], ["website"]);
    expect(refused()).toBeUndefined();
    on.platform = "win32";
    cloud.dispose();
    secrets.restart();
    cloud = open();
    expect(refused()).toBe(
      "This computer runs Windows, where Infinitary cannot run a task in a cloud sandbox yet. In the project’s settings, set Runs on to This computer, then start the task again.",
    );
  });
});
