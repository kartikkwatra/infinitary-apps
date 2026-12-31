import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Who made the calls of one of a host's counts, for the hour's line in the
 * calls log (docs/forge.md, "Sharing the calls that are left"). `HostCalls`
 * hears each answer far from whoever asked, so the asker is kept on the async
 * context. The watches' calls are told apart by their rounds (`forRound`).
 */

type Owner = { task?: string; open: boolean };
const owners = new AsyncLocalStorage<Owner>();

/** The most tasks an hour's line names; the rest are one number. */
const TASKS_NAMED = 5;

async function ownedBy<T>(task: string | undefined, run: () => Promise<T>): Promise<T> {
  const owner: Owner = { ...(task === undefined ? {} : { task }), open: true };
  try {
    return await owners.run(owner, run);
  } finally {
    // A timer or a woken turn set off in here keeps this context for as long as it lives.
    owner.open = false;
  }
}

/** Runs what a task, or the first mate, asked for: each call it makes until it settles is that caller's. */
export const callsByTask = <T>(task: string, run: () => Promise<T>): Promise<T> =>
  ownedBy(task, run);

/** Runs one of the batch line's steps: each call it makes until it settles is the line's. */
export const callsByBatchLine = <T>(run: () => Promise<T>): Promise<T> => ownedBy(undefined, run);

export type CallTally = {
  batchLine: number;
  app: number;
  tasks: Map<string, number>;
  /** Answers the host did not count, since nothing had changed. */
  free: number;
};

export const emptyTally = (): CallTally => ({ batchLine: 0, app: 0, tasks: new Map(), free: 0 });

/** Counts one call for whoever is making it. */
export function countOwn(tally: CallTally): void {
  const owner = owners.getStore();
  if (!owner?.open) tally.app += 1;
  else if (owner.task === undefined) tally.batchLine += 1;
  else tally.tasks.set(owner.task, (tally.tasks.get(owner.task) ?? 0) + 1);
}

export function addTally(into: CallTally, more: CallTally): void {
  into.batchLine += more.batchLine;
  into.app += more.app;
  into.free += more.free;
  for (const [task, calls] of more.tasks) into.tasks.set(task, (into.tasks.get(task) ?? 0) + calls);
}

/**
 * The tally as the calls log writes it. `used` is the host's count of the
 * same calls, where it covers the whole hour: what the app did not make is
 * then named too, `gh` and the time before the app started among it.
 */
export function tallyWords(tally: CallTally, watches: number, used?: number): string {
  const tasks = [...tally.tasks].sort((a, b) => b[1] - a[1]);
  const sum = (rows: [string, number][]) => rows.reduce((total, [, calls]) => total + calls, 0);
  const rest = tasks.slice(TASKS_NAMED);
  const named = [
    ...tasks.slice(0, TASKS_NAMED).map(([task, calls]) => `${task} ${calls}`),
    // i18n-exempt: a line of the calls log, read by no person
    ...(rest.length > 0 ? [`${rest.length} more ${sum(rest)}`] : []),
  ];
  const names = named.length > 0 ? ` (${named.join(", ")})` : "";
  const known = watches + tally.batchLine + tally.app + sum(tasks);
  // i18n-exempt: a line of the calls log, read by no person
  const outside = used === undefined ? "" : `, outside the app ${Math.max(0, used - known)}`;
  // i18n-exempt: a line of the calls log, read by no person
  return `watches ${watches}, batch line ${tally.batchLine}, other app work ${tally.app}, tasks ${sum(tasks)}${names}${outside}, answered free ${tally.free}`;
}
