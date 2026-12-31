import type { CloudDriver, Running } from "../../../worker-environments/drivers/cloud/driver.ts";
import type { Size } from "../../../worker-environments/drivers/cloud/provider.ts";
import {
  type Environment,
  EnvironmentError,
  type EnvironmentSpec,
  providerFailed,
  refused,
} from "../../../worker-environments/lib/protocol.ts";
import type { Handlers } from "../../../worker-environments/lib/serve.ts";
import { KeyedTurns } from "../keyedTurns";
import type { CloudSpendingStore } from "../storage/cloudSpendingStore";

/** What a request may take to reach the provider, every new try of it included (`Api.ask`). Its answer trims it. */
export const GRANT_MS = 10 * 60_000;
/** Before a lease's end, for the work inside to come home. */
const HOME_MS = 3 * 60_000;
/** A lease is asked for again only when that gives this much more. */
const WORTH_MS = 60_000;

/** What the app does as a machine starts and stops, for the task it belongs to. Each is awaited. */
export type MachineHooks = {
  /** It runs again after it had stopped, with its files. What ran in it can be gone, or run on with its streams lost. */
  woke(id: string): Promise<void>;
  /** Its lease is about to end: bring what only it holds here. `still` says whether nothing has worked in it since. */
  rest(id: string, still: () => boolean): Promise<void>;
  /** Something is about to work in it, so what came home may no longer be all it holds. */
  works(id: string): Promise<void>;
};

/** What a machine costs time for: a new one, a stopped one's next start, or more time for one that runs. */
export type MachineTime = "create" | "start" | "renew";

export type CloudMachinesOptions = {
  driver: CloudDriver;
  spending: CloudSpendingStore;
  /** The account its machines run in, which its costs count against. */
  connection: string;
  /** Why the person lets this machine have no such time now; undefined when they do. */
  refusal: (id: string, time: MachineTime) => string | undefined;
  /** How long a machine runs on after its last work, as the person has it now. */
  leaseMinutes: () => number;
  hooks: MachineHooks;
  /** A machine's running or its cost is not what it was. */
  changed?: () => void;
  log?: (line: string) => void;
  /** Stand in for this computer's clock in a test. */
  now?: () => number;
  later?: (ms: number, run: () => void) => () => void;
};

type Machine = {
  /** When its lease ends. A machine past it has stopped, or is stopping. */
  until: number;
  leaseMs: number;
  /** The crewmate's commands running in it now. */
  running: number;
  /** One for each command the crewmate ever started in it. */
  worked: number;
  /** When a command last started, ended or was seen running. The machine runs one lease from then, and no longer. */
  workedAt: number;
  /** Something failed in it, so it may have stopped before its time. */
  doubted?: boolean;
  stopClock?: () => void;
};

// i18n-exempt: said to the crewmate and the first mate as a command's own failure
const WORDS = {
  shorter: "the person has set a shorter lease since",
  limit: (title: string, used: number, limit: number) =>
    `the person's machines at ${title} have used or set aside $${used.toFixed(2)} of the $${limit.toFixed(2)} a month they allow in Settings, so it starts none now`,
};

const later = (ms: number, run: () => void) => {
  const timer = setTimeout(run, ms).unref();
  return () => clearTimeout(timer);
};

/**
 * The machines of one account within what the person allows
 * (docs/worker-environments.md, "Cloud sandboxes"). It stands before the
 * driver's create, start, renew and exec, and gives a machine time only when
 * its project may use the account and the account's limit has room for all of
 * it.
 *
 * A machine stops one lease after the crewmate last worked in it, by its
 * provider's own clock, whatever becomes of this app. Work moves that end
 * later once half of the lease is over. The next command starts a stopped
 * machine again. The conversation is never in it, so nothing but the time to
 * start is lost.
 */
export class CloudMachines {
  readonly #of: CloudMachinesOptions;
  readonly #now: () => number;
  readonly #later: typeof later;
  readonly #machines = new Map<string, Machine>();
  readonly #turns = new KeyedTurns();

  constructor(options: CloudMachinesOptions) {
    this.#of = options;
    this.#now = options.now ?? Date.now;
    this.#later = options.later ?? later;
  }

  /** The driver's own handlers, with these limits before those that cost something. */
  handlers(): Handlers {
    const { driver } = this.#of;
    return {
      ...driver.handlers(),
      "environment/create": ({ id, spec }) => this.#inTurn(id, () => this.#create(id, spec)),
      "environment/start": ({ id }) => this.#inTurn(id, () => this.#wake(id)),
      "lease/renew": ({ id }) => this.#inTurn(id, async () => this.#renew(id)),
      "environment/destroy": ({ id, owner }) =>
        this.#inTurn(id, async () => {
          await driver.destroy(id, owner);
          this.#of.spending.ended(id);
          this.#drop(id);
          this.#of.changed?.();
          return {};
        }),
    };
  }

  #inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    return this.#turns.run(id, work);
  }

  /** A command of the crewmate's own: it starts a stopped machine, and earns it its next lease. */
  async work(
    id: string,
    words: readonly string[],
    values?: Readonly<Record<string, string>>,
  ): Promise<Running> {
    const machine = await this.#inTurn(id, () => this.#awake(id));
    machine.running++;
    machine.worked++;
    machine.workedAt = this.#now();
    const over = () => {
      machine.running--;
      machine.workedAt = this.#now();
    };
    try {
      await this.#of.hooks.works(id);
      if (machine.until - this.#now() <= machine.leaseMs / 2)
        await this.#inTurn(id, () => this.#extend(id, machine));
      const command = await this.#of.driver.exec(id, words, values);
      command.ended.then(over, () => {
        over();
        machine.doubted = true;
      });
      return command;
    } catch (error) {
      over();
      machine.doubted = true;
      throw error;
    }
  }

  /** The app's own reading of what is inside: it starts a stopped machine, and earns it nothing. */
  async look(id: string, words: readonly string[]): Promise<Running> {
    await this.#inTurn(id, () => this.#awake(id));
    return this.#of.driver.exec(id, words);
  }

  /** What only accompanies a running machine, such as git's relay. It starts nothing. */
  async quiet(id: string, words: readonly string[]): Promise<Running> {
    const doubt = () => {
      const machine = this.#machines.get(id);
      if (machine) machine.doubted = true;
    };
    try {
      const command = await this.#of.driver.exec(id, words);
      // git's relay runs as long as its machine, so it is the first to tell of one its provider stopped early.
      command.ended.catch(doubt);
      return command;
    } catch (error) {
      doubt();
      throw error;
    }
  }

  /** The lease a new environment gets now. */
  leaseSeconds(): number {
    const { leaseMinutes, driver } = this.#of;
    return Math.min(leaseMinutes() * 60, driver.provider.longestLeaseSeconds);
  }

  dispose(): void {
    for (const id of [...this.#machines.keys()]) this.#drop(id);
  }

  #drop(id: string): void {
    this.#machines.get(id)?.stopClock?.();
    this.#machines.delete(id);
  }

  #allowed(id: string, time: MachineTime): void {
    const refusal = this.#of.refusal(id, time);
    if (refusal !== undefined) throw providerFailed(refusal, false);
  }

  /** Sets the cost of a lease that began at `from` aside before anyone asks the provider for it, and gives what is left of it. */
  #reserve(
    id: string,
    time: MachineTime,
    size: Size,
    from = this.#now(),
  ): { leaseMs: number; ms: number } {
    const { spending, driver, connection } = this.#of;
    this.#allowed(id, time);
    const leaseMs = this.leaseSeconds() * 1000;
    const ms = from + leaseMs - this.#now();
    const price = driver.provider.price(size);
    const reserved = spending.reserve(connection, id, price, ms + GRANT_MS);
    if (!reserved.ok) {
      const { usedUsd, limitUsd } = reserved;
      throw providerFailed(WORDS.limit(driver.provider.title, usedUsd, limitUsd), false);
    }
    return { leaseMs, ms };
  }

  async #create(id: string, spec: EnvironmentSpec): Promise<Environment> {
    const { driver, spending } = this.#of;
    // One this app already made is only finished or found again; its time was set aside as it began.
    const already = await this.#seen(id);
    // Left from before the person set a shorter one; its task asks again with that.
    if (!already && (spec.lease?.seconds ?? 0) > this.leaseSeconds())
      throw refused("lease.seconds", WORDS.shorter);
    let leaseMs = this.leaseSeconds() * 1000;
    if (already) this.#allowed(id, "create");
    else ({ leaseMs } = this.#reserve(id, "create", driver.provider.size(spec.resources)));
    let environment: Environment;
    try {
      environment = await driver.create(id, spec);
    } catch (error) {
      // Only the provider's own word that there is no machine takes its cost back.
      if (!mayHaveArrived(error) && !(await this.#seen(id).catch(() => true))) {
        spending.ended(id);
        this.#of.changed?.();
      }
      throw error;
    }
    this.#granted(id, environment, leaseMs);
    return environment;
  }

  async #seen(id: string): Promise<boolean> {
    try {
      await this.#of.driver.get(id);
      return true;
    } catch (error) {
      if (error instanceof EnvironmentError && error.failure.kind === "spec") return false;
      throw error;
    }
  }

  /** The machine as its provider told of it, asked once for each run of the app and again after a failure. */
  async #machine(id: string): Promise<Machine> {
    const known = this.#machines.get(id);
    if (known && !known.doubted) return known;
    const environment = await this.#of.driver.get(id);
    return this.#granted(id, environment, this.leaseSeconds() * 1000);
  }

  /** Notes the time a provider gave, and that its cost ends with it. */
  #granted(id: string, environment: Environment, leaseMs: number): Machine {
    const end = this.#endOf(environment);
    this.#of.spending.settle(id, end);
    const until = Number.isFinite(end) ? end : this.#now() + leaseMs;
    const known = this.#machines.get(id);
    // One this run of the app has not seen worked in earns nothing until it is.
    const machine = known ?? { until, leaseMs, running: 0, worked: 0, workedAt: until - leaseMs };
    Object.assign(machine, { until, leaseMs, doubted: false });
    this.#machines.set(id, machine);
    this.#wind(id, machine);
    this.#of.changed?.();
    return machine;
  }

  /** Looks again once half of the lease is left, and then before its end, where the work comes home. */
  #wind(id: string, machine: Machine): void {
    machine.stopClock?.();
    const left = machine.until - this.#now();
    if (left <= 0) return;
    const half = left - machine.leaseMs / 2;
    const home = Math.min(HOME_MS, machine.leaseMs / 4);
    machine.stopClock = this.#later(Math.max(0, half > 0 ? half : left - home), () => {
      // i18n-exempt: a log line
      this.#look(id, machine, half <= 0).catch((error) =>
        this.#of.log?.(`${id}: ${String(error)}`),
      );
    });
  }

  async #look(id: string, machine: Machine, last: boolean): Promise<void> {
    if (await this.#inTurn(id, () => this.#extend(id, machine))) return;
    if (this.#machines.get(id) !== machine) return;
    if (!last) return this.#wind(id, machine);
    const { worked } = machine;
    await this.#of.hooks.rest(id, () => machine.worked === worked && machine.running === 0);
  }

  /** Moves the end of a machine worked in since to one lease after that. Refused, it keeps the end it has. */
  async #extend(id: string, machine: Machine): Promise<boolean> {
    const now = this.#now();
    if (machine.running > 0) machine.workedAt = now;
    const { until, workedAt } = machine;
    if (this.#machines.get(id) !== machine || until <= now) return false;
    try {
      // The person can have set another lease since this one was given.
      if (workedAt + this.leaseSeconds() * 1000 - until < WORTH_MS) return false;
      await this.#renew(id, workedAt);
      return true;
    } catch (error) {
      // i18n-exempt: a log line
      this.#of.log?.(`${id} keeps its lease: ${String(error)}`);
      return false;
    }
  }

  async #renew(id: string, from?: number): Promise<Environment> {
    const { driver } = this.#of;
    const { size } = await driver.get(id);
    return this.#give(id, "renew", this.#reserve(id, "renew", size, from));
  }

  /** Asks the provider for the time just set aside. */
  async #give(
    id: string,
    how: "start" | "renew",
    { leaseMs, ms }: { leaseMs: number; ms: number },
  ): Promise<Environment> {
    const { driver, spending } = this.#of;
    try {
      const { owner } = await driver.get(id);
      const environment = await driver[how](id, owner, Math.max(1, Math.round(ms / 1000)));
      this.#granted(id, environment, leaseMs);
      return environment;
    } catch (error) {
      const now = mayHaveArrived(error) ? undefined : await driver.get(id).catch(() => undefined);
      if (now) spending.settle(id, this.#endOf(now));
      throw error;
    }
  }

  #endOf({ state, leaseEndsAt }: Environment): number {
    const now = this.#now();
    if (leaseEndsAt === undefined) return state === "stopped" ? now : Number.POSITIVE_INFINITY;
    return state === "stopped" ? Math.min(Date.parse(leaseEndsAt), now) : Date.parse(leaseEndsAt);
  }

  async #awake(id: string): Promise<Machine> {
    const machine = await this.#machine(id);
    if (machine.until > this.#now()) return machine;
    await this.#wake(id);
    return this.#machine(id);
  }

  async #wake(id: string): Promise<Environment> {
    const { size, state } = await this.#of.driver.get(id);
    // Its provider's clock can run a little behind this one, and starting a running machine gives it no time.
    const how = state === "ready" ? "renew" : "start";
    const environment = await this.#give(id, how, this.#reserve(id, "start", size));
    await this.#of.hooks.woke(id);
    return environment;
  }
}

/** Whether a request that failed may still have reached the provider, so that its cost stays set aside. */
const mayHaveArrived = (error: unknown) =>
  !(error instanceof EnvironmentError) ||
  (error.failure.kind === "provider" && error.failure.retry === true);
