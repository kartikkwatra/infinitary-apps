/**
 * For a test on a stood-in clock whose code writes real files: lets the code
 * run until it waits on the clock alone, so a second never passes while the
 * disk still works on the last one, however slow the disk is. It asks for
 * several quiet turns in a row, since each file request's end can start the
 * next. `setImmediate` must stay real.
 */
export async function fileRequestsSettled(): Promise<void> {
  for (let quiet = 0; quiet < 10; ) {
    await new Promise((resolve) => setImmediate(resolve));
    quiet = process.getActiveResourcesInfo().some((name) => name.startsWith("FSReq"))
      ? 0
      : quiet + 1;
  }
}
