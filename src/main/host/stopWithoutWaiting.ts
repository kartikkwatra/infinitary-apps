/** How long a stopped helper has to end on SIGTERM before it gets SIGKILL, as Electron's own kill() allows. */
export const STOP_GRACE_MS = 2_000;

/** The slice of an Electron utility process the stop reads and replaces. */
export type StoppableProcess = { readonly pid?: number | undefined; kill(): boolean };

/**
 * Makes a utility process's kill() return at once (outside bug #524). On a Mac, Electron's own
 * kill() calls Chromium's EnsureProcessTerminated on the main thread: it waits up to 2 s for the
 * helper to exit, then sends SIGKILL and waits in a blocking waitpid, so a helper stuck in a read
 * freezes the whole app. This sends SIGTERM and, if the helper is still running after the grace,
 * SIGKILL from a timer; Electron still reaps the helper and emits its exit event. A grace of 0
 * sends SIGKILL at once, for a helper that only reads and may be stopped as the app exits, when
 * no timer runs again.
 */
export function stopsWithoutWaiting<T extends StoppableProcess>(
  child: T,
  graceMs = STOP_GRACE_MS,
): T {
  const electronKill = child.kill.bind(child);
  child.kill = () => {
    const pid = child.pid;
    // No pid: not started yet or already exited, so Electron's kill() has no process to wait on.
    if (pid === undefined) return electronKill();
    if (graceMs === 0) return signal(pid, "SIGKILL");
    if (!signal(pid, "SIGTERM")) return false;
    // Electron clears pid once the exit is handled, so a changed pid means this helper is gone
    // and the number may belong to another process.
    setTimeout(() => {
      if (child.pid === pid) signal(pid, "SIGKILL");
    }, graceMs).unref();
    return true;
  };
  return child;
}

function signal(pid: number, name: NodeJS.Signals): boolean {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    // ESRCH: the helper exited between the pid read and the signal.
    return false;
  }
}
