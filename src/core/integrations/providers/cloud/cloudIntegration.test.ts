import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { MemoryCloud } from "../../../../../tests/worker-environments/memoryCloud";
import { providerFailed } from "../../../../../worker-environments/lib/protocol.ts";
import type { CloudHosts } from "../../../environments/cloudDriver";
import {
  type CloudSandboxes,
  type CloudTask,
  cloudSandboxes,
} from "../../../environments/cloudSandboxes";
import { TasksStay } from "../../../environments/taskEnvironments";
import { type AppDatabase, openInMemoryDatabase } from "../../../storage/db";
import type { IntegrationBinding } from "../../binding";
import { IntegrationRefusal } from "../../serviceTypes";
import { cloudIntegration } from "./cloudIntegration";

/**
 * INF-23026's approved design: "List active sandboxes and Read this month's
 * cost answer through the same integration command as every other action. No
 * answer holds a key", "foreign sandboxes only id and state, never touched",
 * and on Remove "nothing is forgotten and the row says which task's work
 * could not come home". The accounts, the driver and the records of cost are
 * the app's own, over a provider kept in memory at a dollar an hour.
 */

const KEY = "e2b_invented-key-for-tests";
const account = vi.hoisted(() => ({ now: undefined as MemoryCloud | undefined }));
vi.mock("../../../../../worker-environments/drivers/cloud/providers.ts", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../../../../worker-environments/drivers/cloud/providers.ts")
    >();
  return { ...real, PROVIDERS: { ...real.PROVIDERS, e2b: () => account.now?.provider("app") } };
});

const NOW = new Date("2026-06-10T09:00:00Z");
const tasks: Record<string, CloudTask> = {
  cart: { repoId: "website", projectId: "shop", key: "SHOP-1", title: "Fix the cart", open: true },
  help: { repoId: "website", projectId: "shop", key: "SHOP-2", title: "Write help", open: true },
  next: { repoId: "website", projectId: "shop", key: "SHOP-3", title: "Add a gift", open: true },
};

let db: AppDatabase;
let sandboxes: CloudSandboxes;
let binding: IntegrationBinding;
let hosts: CloudHosts;
let leave: () => Promise<void>;
/** What the row's own settings say. */
let paused: boolean;
let served: boolean;
/** A machine of the task's, as its first command makes it. */
let work: (task: string, id?: string) => Promise<unknown>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  account.now = new MemoryCloud(Date.now);
  db = openInMemoryDatabase();
  leave = async () => {};
  paused = false;
  served = true;
  const dataDir = scratchDir("cloud-integration-");
  sandboxes = cloudSandboxes({
    db,
    secrets: integrationKeys().keys,
    dataDir,
    resourcesDir: ".",
    taskOf: (id) => tasks[id],
    standing: () => ({ name: "E2B", paused, served }),
    environments: () => ({ account: () => hosts.account(), leave: () => leave() }),
    changed: () => {},
    log: () => {},
  });
  binding = cloudIntegration({
    sandboxes,
    projectName: (id) => (id === "shop" ? "Storefront" : undefined),
    changed: () => {},
  });
  await sandboxes.add({ provider: "e2b", key: KEY });
  sandboxes.allow(["e2b"], ["website"]);
  const none = async () => {};
  const opened = sandboxes.clouds.hosts("e2b", { woke: none, rest: none, works: none });
  if (!opened) throw new Error("No account.");
  hosts = opened;
  work = (task, id = "00000000") => {
    const workspace = { mode: "inside" as const, path: join(dataDir, task) };
    const spec = { network: { egress: "open" as const }, ...hosts.spec(), workspace };
    return hosts.work.create(`${task}-${id}`, spec);
  };
  for (const task of ["help", "cart"]) {
    await work(task);
    // The first one's half hour ends before the second begins.
    if (task === "help") vi.setSystemTime(NOW.getTime() + 60 * 60_000);
  }
  account.now.machines.set("someone-elses", {
    handle: "someone-elses",
    key: "k",
    tags: {},
    running: true,
    leases: 0,
  });
});

afterEach(async () => {
  await hosts.close();
  sandboxes.dispose();
  db.close();
  vi.useRealTimers();
});

const answer = async (action: string) => {
  const said = await binding.call("e2b", action, {}, {} as never);
  return "text" in said ? said.text : "";
};

it("lists each task's sandbox with its project, state and cost, and of any other only its id and state", async () => {
  const listed = await answer("list_sandboxes");
  expect(listed.split("\n").sort()).toEqual([
    "- SHOP-1 (Storefront): running, stops at 2026-06-10T10:30:00.000Z unless its task goes on; $0.50 this month.",
    "- SHOP-2 (Storefront): stopped; $0.50 this month.",
    "- someone-elses: running. Not made by Infinitary, which never touches it.",
  ]);
  expect(listed).not.toContain(KEY);
});

it("reads the month's cost against the account's limit, by project", async () => {
  const cost = await answer("read_month_cost");
  expect(cost).toContain("$1 used of the $10 monthly limit");
  expect(cost).toContain("- Storefront: $1");
  expect(cost).not.toContain(KEY);
});

it("offers only actions that read", () => {
  const [row] = binding.connections();
  expect(row?.actions.map(({ name, effect }) => [name, effect])).toEqual([
    ["list_sandboxes", "reads"],
    ["read_month_cost", "reads"],
  ]);
});

const removed = () =>
  Promise.resolve(binding.remove("e2b")).then(
    () => "gone",
    (error: unknown) => {
      expect(error).toBeInstanceOf(IntegrationRefusal);
      return (error as Error).message;
    },
  );
const named = () => sandboxes.view("e2b")?.tasks.map(({ task, running }) => [task, running]);

// Found in review: the row and Remove's question named a task by each machine it ever had.
it("names a task once after its machine was replaced, and none whose machine was never made", async () => {
  await hosts.work.destroy("help-00000000");
  expect(named()).toEqual([["SHOP-1", true]]);
  await work("help", "11111111");
  expect(named()).toEqual([
    ["SHOP-1", true],
    ["SHOP-2", true],
  ]);
  if (account.now)
    account.now.granting = () => {
      throw providerFailed("no more machines today", false);
    };
  await expect(work("next")).rejects.toThrow("no more machines today");
  expect(named()).toEqual([
    ["SHOP-1", true],
    ["SHOP-2", true],
  ]);
});

// Found in review: the second one succeeded at once, so the row's pause and Use on were forgotten.
it("ends a second Remove as the first one ends", async () => {
  let ended = (_: Error) => {};
  leave = () =>
    new Promise((_, reject) => {
      ended = reject;
    });
  const both = [removed(), removed()];
  const second = vi.fn();
  void both[1]?.then(second);
  await new Promise((done) => setImmediate(done));
  expect(second).not.toHaveBeenCalled();
  ended(new TasksStay(["cart"]));
  const words =
    "E2B stays: the work of SHOP-1 could not come home from there. Nothing was forgotten.";
  expect(await Promise.all(both)).toEqual([words, words]);
  expect(binding.connections()).toHaveLength(1);
  leave = async () => {};
  expect(await removed()).toBe("gone");
  expect(binding.connections()).toEqual([]);
});

it("starts no sandbox there while Remove runs, for a task that begins meanwhile", async () => {
  expect(sandboxes.clouds.choose("next")).toBe("e2b");
  let end = () => {};
  leave = () =>
    new Promise((done) => {
      end = done;
    });
  const removing = removed();
  await new Promise((done) => setImmediate(done));
  expect(() => sandboxes.clouds.choose("next")).toThrow("No cloud sandbox provider is connected");
  const { bought } = account.now ?? {};
  await expect(work("next")).rejects.toThrow("No cloud sandbox provider is connected");
  expect(account.now?.bought).toBe(bought);
  end();
  expect(await removing).toBe("gone");
});

// INF-23026's approved design: "Pause: nothing new or stopped starts", and the row says why it stays.
it.each([
  [
    "is paused",
    () => {
      paused = true;
    },
    "and none starts there while E2B is paused. Resume E2B, then remove it again.",
  ],
  [
    "no longer serves its project",
    () => {
      served = false;
    },
    "and E2B no longer serves its project. Change Use on, then remove E2B again.",
  ],
  [
    "has no room under its limit",
    () => sandboxes.setLimits("e2b", { limitUsd: 1 }),
    "and the monthly limit has no room to start it. Raise the limit, then remove E2B again.",
  ],
])(
  "says how to go on when a stopped sandbox holds a task's work and the account %s",
  async (_, set, way) => {
    leave = async () => {
      throw new TasksStay(["help"]);
    };
    set();
    expect(await removed()).toBe(`E2B stays: the work of SHOP-2 is in a stopped sandbox, ${way}`);
    expect(binding.connections()).toHaveLength(1);
  },
);

it("refuses Remove by the task's key and forgets nothing when its work could not come home", async () => {
  leave = async () => {
    throw new TasksStay(["cart"]);
  };
  expect(await removed()).toBe(
    "E2B stays: the work of SHOP-1 could not come home from there. Nothing was forgotten.",
  );
  expect(binding.connections()).toHaveLength(1);
});
