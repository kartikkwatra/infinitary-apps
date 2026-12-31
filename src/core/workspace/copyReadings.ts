import { AsyncLocalStorage } from "node:async_hooks";

/**
 * What one crewmate call read of a working copy, kept for the rest of that
 * call (docs/helper/one-reading-for-a-call.md): prepare_change, open_change
 * and show_merge_card each ask several times which commit is checked out, and
 * each answer costs the computer holding the copy dozens of program starts.
 *
 * A reading never outlives a step of the app that can change the copy: such a
 * step runs inside `changingCopy`, which drops the task's readings as it
 * begins and as it ends. What the crewmate itself does to the copy cannot be
 * seen from here, so a step that must speak for the copy as it is now, such as
 * the last check before a merge card, asks for a new reading (`readAgain`).
 */

type CallReadings = { open: boolean; tasks: Map<string, Map<string, Promise<unknown>>> };

const calls = new AsyncLocalStorage<CallReadings>();
/** Every call still running, since a step of one can change the copy another has read. */
const running = new Set<CallReadings>();

function current(): CallReadings | undefined {
  const call = calls.getStore();
  return call?.open ? call : undefined;
}

/** Runs one call, whose readings of a working copy are shared until it settles. */
export async function withCopyReadings<T>(run: () => Promise<T> | T): Promise<T> {
  if (current()) return run();
  const call: CallReadings = { open: true, tasks: new Map() };
  running.add(call);
  try {
    return await calls.run(call, async () => run());
  } finally {
    // A timer or a woken turn set off in here keeps this context for as long as it lives.
    call.open = false;
    running.delete(call);
  }
}

/**
 * The call's reading of the task's working copy named `what`, or `read` run
 * now. Outside a call every ask reads. A read that fails, or answers null
 * because nothing could say, is asked again.
 */
export function copyReading<T>(taskId: string, what: string, read: () => Promise<T>): Promise<T> {
  const call = current();
  if (!call) return read();
  const kept = call.tasks.get(taskId) ?? new Map<string, Promise<unknown>>();
  call.tasks.set(taskId, kept);
  const known = kept.get(what);
  if (known) return known as Promise<T>;
  const reading = read();
  kept.set(what, reading);
  const drop = () => {
    if (kept.get(what) === reading) kept.delete(what);
  };
  reading.then((answer) => {
    if (answer === null) drop();
  }, drop);
  return reading;
}

/** The call's reading named `what` where it has one, without asking for it. */
export function knownCopyReading<T>(taskId: string, what: string): Promise<T> | undefined {
  return current()?.tasks.get(taskId)?.get(what) as Promise<T> | undefined;
}

/** Makes the call's next ask about the task's working copy read it again. */
export function readAgain(taskId: string): void {
  current()?.tasks.delete(taskId);
}

/** Runs a step that can change a working copy: the task's, or any when it names none. */
export async function changingCopy<T>(
  taskId: string | undefined,
  change: () => Promise<T>,
): Promise<T> {
  const drop = () => {
    for (const call of running)
      if (taskId === undefined) call.tasks.clear();
      else call.tasks.delete(taskId);
  };
  drop();
  try {
    return await change();
  } finally {
    // A reading that began while the copy was changing may hold what it was before.
    drop();
  }
}
