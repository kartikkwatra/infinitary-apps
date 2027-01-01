import { taskOfEnvironment } from "../environments/environmentId";
import type { AppDatabase } from "./db";
import { prepared } from "./statements";

const HOUR_MS = 3_600_000;
const MICROS = 1_000_000;
/** A provider deletes a stopped machine within this time (`KEPT_SECONDS`, and a day to do it). */
const STOPPED_MS = 15 * 24 * HOUR_MS;

/** What one machine costs, in US dollars (`Price` in worker-environments/drivers/cloud/provider.ts). */
export type MachinePrice = { hour: number; afterLease: number };

export type Reserved = { ok: true } | { ok: false; limitUsd: number; usedUsd: number };

type Row = {
  environment: string;
  from_at: number;
  until_at: number;
  connection: string;
  month: string;
  hour_micros: number;
  after_micros: number;
};

/**
 * One row for each stretch of time a machine runs in an account a person
 * connected, whichever project it is for (docs/saved-data/cloud-sandboxes.md).
 *
 * A stretch is written before the provider is asked to run or renew a
 * machine, so the bill can never be ahead of the record: whatever becomes of
 * the request or of the app, the machine stops at the latest when the
 * stretch does. Months are this computer's own, and what a stopped machine
 * may still cost counts whole in each month it can reach into.
 */
export class CloudSpendingStore {
  constructor(
    private readonly db: AppDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  /** What the account's machines cost this month, with what the running ones may still cost, in US dollars. */
  usedUsd(connection: string): number {
    return this.used(connection, monthOf(this.now())) / MICROS;
  }

  /** Each machine's share of that, by its environment. */
  eachUsd(connection: string): Map<string, number> {
    const month = monthOf(this.now());
    const each = new Map<string, number>();
    for (const row of this.reaching(connection, month))
      each.set(row.environment, (each.get(row.environment) ?? 0) + share(row, month) / MICROS);
    return each;
  }

  /**
   * What one task's machines have cost until now, over every month and account, and the account of
   * the latest; undefined when it had none. Time set aside for a machine that still runs is not spent.
   */
  taskUsd(taskId: string): { connection: string; usd: number } | undefined {
    const rows = prepared(
      this.db,
      // An environment is named for its task (`environmentId.ts`), and "." follows "-".
      // i18n-exempt: SQL, never shown
      "SELECT * FROM cloud_spending WHERE environment >= ? AND environment < ? ORDER BY from_at",
    ).all(`${taskId}-`, `${taskId}.`) as Row[];
    const own = rows.filter(({ environment }) => taskOfEnvironment(environment) === taskId);
    const last = own.at(-1);
    if (!last) return undefined;
    const now = this.now();
    const micros = own.reduce((total, row) => {
      const ran = cost(row, Math.min(row.until_at, now) - row.from_at);
      return total + ran + Math.min(row.after_micros, cost(row, now - row.until_at));
    }, 0);
    return { connection: last.connection, usd: micros / MICROS };
  }

  /** The machines that run now, and the latest each stops. */
  running(connection: string): { environment: string; until: number }[] {
    const rows = prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      `SELECT environment, MAX(until_at) AS until FROM cloud_spending
       WHERE connection = ? AND gone = 0 AND until_at > ? GROUP BY environment ORDER BY MIN(from_at), environment`,
    ).all(connection, this.now()) as { environment: string; until: number }[];
    return rows;
  }

  /** The machines that may still be there: each one asked of the account until the provider let it go. */
  environments(connection: string): string[] {
    const rows = prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "SELECT DISTINCT environment FROM cloud_spending WHERE connection = ? AND gone = 0",
    ).all(connection) as { environment: string }[];
    return rows.map(({ environment }) => environment);
  }

  /**
   * Sets a machine's running time aside from now for `ms`, or longer where an
   * earlier stretch already runs longer. It refuses, and writes nothing, when
   * any month it reaches into would pass the account's limit.
   */
  reserve(connection: string, environment: string, price: MachinePrice, ms: number): Reserved {
    return this.db.transaction((): Reserved => {
      const now = this.now();
      const rows = this.stretches(environment);
      const last = rows.at(-1);
      const target = now + ms;
      const running = last !== undefined && last.until_at > now;
      if (running && last.until_at >= target) return { ok: true };

      const hour = Math.ceil(price.hour * MICROS);
      const wanted: Row[] = [];
      if (last) {
        // It runs again, so what was set aside for its time stopped ends now.
        const stopped = running ? 0 : Math.min(last.after_micros, cost(last, now - last.until_at));
        wanted.push({ ...last, after_micros: stopped });
      }
      for (let from = running ? last.until_at : now; from < target; ) {
        const until = Math.min(target, nextMonth(from));
        const open = wanted.at(-1);
        if (running && open?.month === monthOf(from) && open.hour_micros === hour)
          open.until_at = until;
        else
          wanted.push({
            environment,
            from_at: from,
            until_at: until,
            connection,
            month: monthOf(from),
            hour_micros: hour,
            after_micros: 0,
          });
        from = until;
      }
      (wanted.at(-1) as Row).after_micros = Math.ceil(price.afterLease * MICROS);

      const limitUsd = this.limitUsd(connection);
      for (const month of new Set(wanted.flatMap(monthsOf))) {
        const used = this.used(connection, month);
        const total = used - (last ? share(last, month) : 0) + sum(wanted, month);
        if (total > limitUsd * MICROS) return { ok: false, limitUsd, usedUsd: used / MICROS };
      }
      for (const row of wanted) this.write(row);
      return { ok: true };
    })();
  }

  /** The machine stops no later than this, by its provider's own word. It never makes a stretch longer. */
  settle(environment: string, until: number): void {
    this.db.transaction(() => {
      const rows = this.stretches(environment);
      // A stretch that ended as it began stays: the machine was started again, and is kept that much longer.
      const last = rows.findLastIndex((row, index) => index === 0 || row.from_at <= until);
      for (const row of rows.slice(last + 1)) this.remove(row);
      rows.slice(0, last + 1).forEach((row, index) => {
        this.write({
          ...row,
          until_at: Math.max(row.from_at, Math.min(row.until_at, until)),
          // What its time stopped may cost follows its last stretch.
          after_micros: index === last ? (rows.at(-1) as Row).after_micros : row.after_micros,
        });
      });
    })();
  }

  /** The provider let the machine go, so nothing of it costs from now on. */
  ended(environment: string): void {
    this.db.transaction(() => {
      const now = this.now();
      this.settle(environment, now);
      const last = this.stretches(environment).at(-1);
      if (!last) return;
      const stopped = Math.min(last.after_micros, cost(last, now - last.until_at));
      this.write({ ...last, after_micros: stopped });
      // i18n-exempt: SQL, never shown
      prepared(this.db, "UPDATE cloud_spending SET gone = 1 WHERE environment = ?").run(
        environment,
      );
    })();
  }

  /** None for an account that was removed. */
  private limitUsd(connection: string): number {
    const row = prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "SELECT limit_usd FROM cloud_connections WHERE id = ?",
    ).get(connection) as { limit_usd: number } | undefined;
    return row?.limit_usd ?? 0;
  }

  private used(connection: string, month: string): number {
    return sum(this.reaching(connection, month), month);
  }

  /** Every stretch that can cost something in the month. */
  private reaching(connection: string, month: string): Row[] {
    return prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "SELECT * FROM cloud_spending WHERE connection = ? AND month IN (?, ?)",
    ).all(connection, month, monthBefore(month)) as Row[];
  }

  private stretches(environment: string): Row[] {
    return prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "SELECT * FROM cloud_spending WHERE environment = ? ORDER BY from_at",
    ).all(environment) as Row[];
  }

  /** One written again is there again, as when the provider is asked anew for a machine it refused. */
  private write(row: Row): void {
    prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      `INSERT OR REPLACE INTO cloud_spending
         (environment, from_at, until_at, connection, month, hour_micros, after_micros)
       VALUES (@environment, @from_at, @until_at, @connection, @month, @hour_micros, @after_micros)`,
    ).run(row);
  }

  private remove({ environment, from_at }: Row): void {
    prepared(
      this.db,
      // i18n-exempt: SQL, never shown
      "DELETE FROM cloud_spending WHERE environment = ? AND from_at = ?",
    ).run(environment, from_at);
  }
}

/** What a time costs at a stretch's price, rounded up to a millionth of a dollar. */
const cost = (row: Pick<Row, "hour_micros">, ms: number) =>
  Math.ceil((row.hour_micros * Math.max(0, ms)) / HOUR_MS);

/** Every month a stretch may cost something in: its own, and the next when its machine can still be there stopped. */
function monthsOf(row: Row): string[] {
  const reaches = row.after_micros > 0 && row.until_at + STOPPED_MS > nextMonth(row.from_at);
  return reaches ? [row.month, monthOf(nextMonth(row.from_at))] : [row.month];
}

/** What a stretch costs in one month. */
function share(row: Row, month: string): number {
  if (!monthsOf(row).includes(month)) return 0;
  const running = row.month === month ? cost(row, row.until_at - row.from_at) : 0;
  return running + row.after_micros;
}

const sum = (rows: readonly Row[], month: string) =>
  rows.reduce((total, row) => total + share(row, month), 0);

function monthOf(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function nextMonth(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime();
}

function monthBefore(month: string): string {
  const [year = 0, number = 1] = month.split("-").map(Number);
  return monthOf(new Date(year, number - 2, 1).getTime());
}
