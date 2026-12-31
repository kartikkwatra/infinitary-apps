import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  CLOUD_NAMES,
  type CloudLimits,
  type CloudProvider,
  type IntegrationCloudView,
} from "@shared/cloudSandboxes";
import { formatUsd } from "@shared/costLimit";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { Account } from "../../../worker-environments/drivers/cloud/driver.ts";
import type { Price } from "../../../worker-environments/drivers/cloud/provider.ts";
import { PROVIDERS } from "../../../worker-environments/drivers/cloud/providers.ts";
import { englishOf, type SaidPart, saidPart } from "../../shared/i18n/said";
import { SaidError } from "../../shared/i18n/saidError";
import { hostEnv } from "../hostEnv";
import type { IntegrationKeys } from "../integrations/secrets";
import { hostPlatform } from "../platform";
import { type CloudConnection, CloudConnectionStore } from "../storage/cloudConnectionStore";
import { CloudSpendingStore } from "../storage/cloudSpendingStore";
import type { AppDatabase } from "../storage/db";
import type { TaskRecord } from "../storage/taskRecordTypes";
import { cloudFolder, cloudHosts } from "./cloudDriver";
import { CLOUD_CONSUMER, cloudKeys } from "./cloudKeys";
import { GRANT_MS, type MachineTime } from "./cloudMachines";
import { containerOwner, ENVIRONMENTS_DIR } from "./environmentFolders";
import { taskOfEnvironment } from "./environmentId";
import { type EnvironmentClouds, type TaskEnvironments, TasksStay } from "./taskEnvironments";

/** What the integrations say of a connection: its name, its pause, and whether its Use on serves the project. */
export type CloudStanding = { name: string; paused: boolean; served: boolean };

/** A task as a machine's row and list name it. */
export type CloudTask = {
  repoId: string | undefined;
  projectId: string | null;
  key: string | undefined;
  title: string;
  /** Neither done nor dropped, so a machine asked for it may still be there. */
  open: boolean;
};

/** A saved task as the accounts know it. */
export const cloudTask = (task: TaskRecord | null | undefined): CloudTask | undefined =>
  task
    ? {
        repoId: task.repoId ?? undefined,
        projectId: task.projectId ?? null,
        key: task.key ?? undefined,
        title: task.title,
        open: task.status === "open" || task.status === "active",
      }
    : undefined;

/** One machine of an account as the list action tells it. */
export type CloudMachineLine =
  | {
      ours: true;
      task: string;
      projectId: string | null;
      running: boolean;
      until?: string;
      usd: number;
    }
  | { ours: false; id: string; running: boolean };

/** Keeps a key's value in Secrets under a label, and answers its reference. */
export type KeepCloudKey = (label: string) => Promise<string>;

/** The accounts a person connected at cloud providers, on the one computer that holds their keys. */
export type CloudSandboxes = {
  /** The driver's ways in are POSIX programs, so none is offered on Windows. */
  supported: boolean;
  /** For `TaskEnvironments`: which account takes a task, and the ways into its machines. */
  clouds: EnvironmentClouds;
  connections(): CloudConnection[];
  view(id: string): IntegrationCloudView | undefined;
  /** Where a key of this provider is sent. */
  origin(provider: CloudProvider): string;
  /** Tries the key with its provider, keeps it, and answers the new connection's id. It throws words. */
  add(
    given: { provider: CloudProvider; key: string; name?: string | undefined },
    claim?: (id: string) => boolean,
    keep?: KeepCloudKey,
  ): Promise<string>;
  /** The same for another key of an account that has one. */
  setKey(id: string, key: string, keep?: KeepCloudKey): Promise<void>;
  /** The person replaced the value kept there, so its refusal was of the earlier one. */
  keyReplaced(ref: string): void;
  setLimits(
    id: string,
    limits: { [Name in keyof CloudLimits]?: CloudLimits[Name] | undefined },
  ): void;
  first(id: string): void;
  /** Whether a task could name a cloud sandbox: this computer can reach one, and an account is connected. */
  offered(): boolean;
  /** The account a task waits to be allowed at, when the person's yes is all it lacks there. */
  asks(taskId: string): { id: string; name: string; limitUsd: number } | undefined;
  /** What a task's machines have cost until now, and at whose; undefined when it had none. */
  spent(taskId: string): { provider: string; usd: number } | undefined;
  /** The person's own click, and nothing else, calls it. */
  allow(ids: readonly string[], repoIds: readonly string[]): void;
  /** Whether the provider answers now. */
  reaches(id: string): Promise<boolean>;
  /** Every machine of the account now. */
  machines(id: string): Promise<CloudMachineLine[]>;
  /** What this month cost, by the task's project. */
  cost(id: string): { usedUsd: number; limitUsd: number; projects: Map<string | null, number> };
  /** Brings each task's work home, deletes the machines, then forgets the key. It throws words and forgets nothing. */
  remove(id: string): Promise<void>;
  dispose(): void;
};

export function cloudSandboxes(options: {
  db: AppDatabase;
  secrets: IntegrationKeys;
  dataDir: string;
  resourcesDir: string;
  taskOf: (taskId: string) => CloudTask | undefined;
  /** Both built after this, and asked only once something runs. */
  standing: (id: string, projectId: string | null) => CloudStanding | undefined;
  environments: () => Pick<TaskEnvironments, "leave" | "account">;
  /** A connection's row is not what it was. */
  changed: () => void;
  /** Answers in every provider's place in a development run. */
  address?: string | undefined;
  now?: () => number;
  log: (line: string) => void;
}): CloudSandboxes {
  const { db, secrets, dataDir, resourcesDir, taskOf, standing, address, log } = options;
  const now = options.now ?? Date.now;
  const spending = new CloudSpendingStore(db, now);
  const store = new CloudConnectionStore(db, now);
  const keys = cloudKeys({ secrets, store, address, marked: () => changed() });
  const stateDir = join(dataDir, ENVIRONMENTS_DIR);
  const supported = hostPlatform() !== "win32";
  /** Those being removed: nothing new starts there, though what brings their tasks' work home still can. */
  const leaving = new Map<string, Promise<void>>();
  const nameOf = (one: CloudConnection) =>
    standing(one.id, null)?.name ?? one.name ?? CLOUD_NAMES[one.provider];

  // A machine that stops by its lease tells nobody, so its row is drawn again as that ends.
  let clock: NodeJS.Timeout | undefined;
  const changed = () => {
    options.changed();
    wind();
  };
  const wind = () => {
    clearTimeout(clock);
    const ends = store.all().flatMap(({ id }) => spending.running(id).map(({ until }) => until));
    if (!ends.length) return;
    clock = setTimeout(changed, Math.max(0, Math.min(...ends) - now()) + 1000);
    clock.unref();
  };

  const prices = new Map<CloudProvider, Price>();
  const priceOf = (provider: CloudProvider): Price => {
    let price = prices.get(provider);
    if (!price) {
      const of = PROVIDERS[provider]({
        // i18n-exempt: never reached, since a price is on no provider's own list to ask
        withKey: () => Promise.reject(new Error("A price asks nothing.")),
        folder: stateDir,
        env: () => hostEnv(),
      });
      price = of.price(of.size({}));
      prices.set(provider, price);
    }
    return price;
  };

  /** Why a project's code may not go there, or go on there; undefined when it may. */
  const barred = (one: CloudConnection, taskId: string): SaidPart | undefined => {
    const provider = nameOf(one);
    const task = taskOf(taskId);
    if (!task || !standing(one.id, task.projectId)?.served)
      return saidPart("crewmateCloudNotServed", { provider });
    if (task.repoId === undefined || !store.allows(one.id, task.repoId))
      return saidPart("crewmateCloudNotAllowed", { provider });
    return undefined;
  };
  /** Why the account starts no machine now, whoever's it is. */
  const idle = (one: CloudConnection): SaidPart | undefined => {
    const provider = nameOf(one);
    // A row that is not there says nothing of a pause, so nothing starts.
    if (standing(one.id, null)?.paused !== false)
      return saidPart("crewmateCloudPaused", { provider });
    if (one.refused) return saidPart("crewmateCloudKeyRefused", { provider });
    return undefined;
  };
  const full = (one: CloudConnection): SaidPart | undefined => {
    const { hour, afterLease } = priceOf(one.provider);
    const hours = (one.leaseMinutes * 60_000 + GRANT_MS) / 3_600_000;
    if (spending.usedUsd(one.id) + hour * hours + afterLease <= one.limitUsd) return undefined;
    return saidPart("crewmateCloudLimit", {
      provider: nameOf(one),
      limit: formatUsd(one.limitUsd),
    });
  };

  /**
   * The account a task with no sandbox starts in: the first in the person's order that can take it.
   * `asks` is the account that refused it when a yes to the project is all it lacks.
   */
  const choice = (
    taskId: string,
  ): { id: string } | { refused: SaidPart; asks?: CloudConnection } => {
    if (!supported) return { refused: saidPart("crewmateCloudWindowsHere") };
    const connected = store.all().filter(({ id }) => !leaving.has(id));
    let refused: { said: SaidPart; near: number; asks?: CloudConnection } | undefined;
    for (const one of connected) {
      const no = barred(one, taskId);
      const later = idle(one) ?? full(one);
      const why = no ?? later;
      if (!why) return { id: one.id };
      const unasked = no?.m === "crewmateCloudNotAllowed";
      // The words that help are those of the account nearest to taking it, the first of them in the order.
      const near = !no ? 3 : !unasked ? 0 : later ? 1 : 2;
      if (!refused || near > refused.near)
        refused = {
          // Where a yes would not start it either, what stops it is said first, and no yes is asked for.
          said: unasked && later ? later : why,
          near,
          ...(near === 2 ? { asks: one } : {}),
        };
    }
    if (!refused) return { refused: saidPart("crewmateCloudNone") };
    return { refused: refused.said, ...(refused.asks ? { asks: refused.asks } : {}) };
  };

  const timeRefusal = (connection: string, id: string, time: MachineTime): string | undefined => {
    const one = store.get(connection);
    if (!one || (time === "create" && leaving.has(connection)))
      return englishOf(saidPart("crewmateCloudNone"));
    const why = barred(one, taskOfEnvironment(id)) ?? (time === "renew" ? undefined : idle(one));
    return why && englishOf(why);
  };

  const clouds: EnvironmentClouds = {
    connections: () => store.all().map(({ id }) => id),
    name: (id) => {
      const one = store.get(id);
      return one ? nameOf(one) : undefined;
    },
    choose(taskId) {
      const chosen = choice(taskId);
      if ("refused" in chosen) throw new SaidError(chosen.refused);
      return chosen.id;
    },
    refusal(taskId, at) {
      const one = at && store.get(at.connection);
      if (!one) {
        const chosen = choice(taskId);
        return "refused" in chosen ? chosen.refused : undefined;
      }
      // A machine that runs goes on until its lease ends, whatever the settings say since.
      const runs = spending.running(one.id).some(({ environment }) => environment === at.id);
      if (!runs) return barred(one, taskId) ?? idle(one) ?? full(one);
      return one.refused
        ? saidPart("crewmateCloudKeyRefused", { provider: nameOf(one) })
        : undefined;
    },
    hosts(id, hooks) {
      const one = store.get(id);
      if (!one) return undefined;
      return cloudHosts({
        provider: one.provider,
        connection: id,
        stateDir,
        execScript: join(resourcesDir, "worker-environments", "drivers", "cloud", "exec.sh"),
        owner: containerOwner(dataDir),
        withKey: keys.withKey(id),
        spending,
        refusal: (environment, time) => timeRefusal(id, environment, time),
        leaseMinutes: () => store.get(id)?.leaseMinutes ?? 0,
        hooks,
        changed,
        log,
        ...(address ? { address } : {}),
      });
    },
  };

  const labelOf = (provider: CloudProvider, name?: string) =>
    m.integrationsCloudKeyLabel({ provider: name ?? CLOUD_NAMES[provider] });
  const keepTyped =
    (key: string): KeepCloudKey =>
    async (label) => {
      const value = Buffer.from(key, "utf8");
      const ref = await secrets.keepHidden({ label, value, consumer: CLOUD_CONSUMER });
      if (!ref) throw new Error(m.integrationsCloudNoSecrets());
      return ref;
    };
  const test = async (provider: CloudProvider, key: string) => {
    const name = CLOUD_NAMES[provider];
    if (!secrets.shown()) throw new Error(m.integrationsCloudNoSecrets());
    const answer = key ? await keys.tried(provider, key) : "refused";
    if (answer === "refused") throw new Error(m.integrationsCloudKeyRefused({ provider: name }));
    if (answer === "unanswered")
      throw new Error(m.integrationsCloudUnreachable({ provider: name }));
  };

  const tasksAt = (id: string): IntegrationCloudView["tasks"] => {
    const running = new Set(spending.running(id).map(({ environment }) => environment));
    const named = new Set<string>();
    return [...running, ...spending.environments(id)]
      .flatMap((environment) => {
        const taskId = taskOfEnvironment(environment);
        const task = taskOf(taskId);
        const runs = running.has(environment);
        if (!task || named.has(taskId) || !(runs || task.open)) return [];
        named.add(taskId);
        return [{ task: task.key ?? "", title: task.title.slice(0, 200), running: runs }];
      })
      .slice(0, 200);
  };

  /** Why a task's work could not come home from there, where the person's own settings keep its machine from starting. */
  const stuck = (one: CloudConnection, taskIds: readonly string[]): string => {
    const provider = nameOf(one);
    const names = taskIds.map((task) => taskOf(task)?.key ?? taskOf(task)?.title ?? task);
    const words = { provider, tasks: formatList(names) };
    const running = new Set(
      spending.running(one.id).map(({ environment }) => taskOfEnvironment(environment)),
    );
    const stopped = taskIds.filter((task) => !running.has(task));
    // A refused key is told by the row itself, which takes another in place.
    if (stopped.length && !store.get(one.id)?.refused) {
      if (standing(one.id, null)?.paused) return m.integrationsCloudRemoveStuckPaused(words);
      if (stopped.some((task) => !standing(one.id, taskOf(task)?.projectId ?? null)?.served))
        return m.integrationsCloudRemoveStuckNotServed(words);
      if (full(one)) return m.integrationsCloudRemoveStuckLimit(words);
    }
    return m.integrationsCloudRemoveStuck(words);
  };

  const leave = async (id: string): Promise<void> => {
    const one = store.get(id);
    try {
      if (!one) return;
      const tasks = new Set(spending.environments(id).map(taskOfEnvironment));
      await options.environments().leave(id, tasks, one.refused);
      // It can have another key by now.
      const { ref } = store.get(id) ?? one;
      store.remove(id);
      // A forget refused now leaves the entry unnamed: Secrets forgets it when it next opens.
      await secrets.forgetHidden(ref).catch(() => false);
      await rm(cloudFolder(stateDir, id), { recursive: true, force: true });
    } catch (error) {
      log(`${id} stays: ${String(error)}`);
      if (!one) throw error;
      if (error instanceof TasksStay) throw new Error(stuck(one, error.tasks));
      throw new Error(m.integrationsCloudRemoveUnanswered({ provider: nameOf(one) }));
    } finally {
      leaving.delete(id);
      changed();
    }
  };

  // Machines an earlier run of the app left running.
  wind();

  return {
    supported,
    clouds,
    connections: () => store.all(),
    view(id) {
      const one = store.get(id);
      return (
        one && {
          provider: one.provider,
          limitUsd: one.limitUsd,
          leaseMinutes: one.leaseMinutes,
          usedUsd: spending.usedUsd(id),
          tasks: tasksAt(id),
          allowed: store.allowed(id),
        }
      );
    },
    origin: keys.origin,
    async add({ provider, key: given, name }, claim, keep) {
      const key = given.trim();
      await test(provider, key);
      let id: string | undefined;
      for (let n = 1; n < 100 && id === undefined; n++) {
        const candidate = n === 1 ? provider : `${provider}-${n}`;
        if (!store.has(candidate) && !leaving.has(candidate) && (claim?.(candidate) ?? true))
          id = candidate;
      }
      // i18n-exempt: never reached with fewer than 99 accounts of one provider
      if (id === undefined) throw new Error("Too many accounts.");
      const others = store.all().filter((one) => one.provider === provider).length;
      const called = name ?? (others ? `${CLOUD_NAMES[provider]} ${others + 1}` : undefined);
      const ref = await (keep ?? keepTyped(key))(labelOf(provider, called));
      store.add({ id, provider, ref, ...(called === undefined ? {} : { name: called }) });
      changed();
      return id;
    },
    async setKey(id, given, keep) {
      const one = store.get(id);
      // i18n-exempt: a window that named a connection removed since; it draws the rows again
      if (!one) throw new Error(`No cloud connection ${id}.`);
      const key = given.trim();
      await test(one.provider, key);
      const replaced = store.setKey(
        id,
        await (keep ?? keepTyped(key))(labelOf(one.provider, one.name)),
      );
      // A forget refused now leaves the entry unnamed: Secrets forgets it when it next opens.
      if (replaced) await secrets.forgetHidden(replaced).catch(() => false);
      changed();
    },
    keyReplaced(ref) {
      if (store.mark(ref, false)) changed();
    },
    setLimits(id, limits) {
      store.setLimits(id, limits);
      changed();
    },
    first(id) {
      store.first(id);
      changed();
    },
    offered: () => supported && store.all().some(({ id }) => !leaving.has(id)),
    asks(taskId) {
      const chosen = choice(taskId);
      const one = "refused" in chosen ? chosen.asks : undefined;
      return one && { id: one.id, name: nameOf(one), limitUsd: one.limitUsd };
    },
    spent(taskId) {
      const cost = spending.taskUsd(taskId);
      const one = cost && store.get(cost.connection);
      return one && { provider: nameOf(one), usd: cost.usd };
    },
    allow(ids, repoIds) {
      store.allow(ids, repoIds);
      changed();
    },
    async reaches(id) {
      return options
        .environments()
        .account(id)
        .then(
          () => true,
          () => false,
        );
    },
    async machines(id) {
      const { environments, others }: Account = await options.environments().account(id);
      const costs = spending.eachUsd(id);
      return [
        ...environments.map((one): CloudMachineLine => {
          const taskId = taskOfEnvironment(one.id);
          const task = taskOf(taskId);
          const running = one.state !== "stopped" && one.state !== "failed";
          return {
            ours: true,
            task: task?.key ?? taskId,
            projectId: task?.projectId ?? null,
            running,
            ...(running && one.leaseEndsAt ? { until: one.leaseEndsAt } : {}),
            usd: costs.get(one.id) ?? 0,
          };
        }),
        ...others.map(
          ({ handle, running }): CloudMachineLine => ({ ours: false, id: handle, running }),
        ),
      ];
    },
    cost(id) {
      const projects = new Map<string | null, number>();
      for (const [environment, usd] of spending.eachUsd(id)) {
        const project = taskOf(taskOfEnvironment(environment))?.projectId ?? null;
        projects.set(project, (projects.get(project) ?? 0) + usd);
      }
      return { usedUsd: spending.usedUsd(id), limitUsd: store.get(id)?.limitUsd ?? 0, projects };
    },
    remove(id) {
      // Asked again meanwhile, it ends as the first one does, so no caller forgets more than it did.
      let removal = leaving.get(id);
      if (!removal) {
        removal = Promise.resolve().then(() => leave(id));
        leaving.set(id, removal);
      }
      return removal;
    },
    dispose: () => clearTimeout(clock),
  };
}
