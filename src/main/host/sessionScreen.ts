import { systemSystemctl } from "@core/helper/background";
import type { Systemctl } from "@core/helper/serviceLifecycle";
import { readSessionDisplay } from "@core/helper/sessionDisplay";
import { hostEnv } from "@core/hostEnv";
import { findOnPath } from "@core/userBin";

/**
 * Whether this user's desktop session can show the secret store's prompt on
 * Linux (docs/secrets.md, "Opening GNOME Keyring with its password"), asked
 * at each Unlock and each ask card. The store's prompt is started by the
 * store, which the user's systemd starts with its own environment, so that
 * environment's DISPLAY or WAYLAND_DISPLAY is the answer. A run started at
 * login or boot can begin before the session hands its display to systemd,
 * and its unit drops WAYLAND_DISPLAY, so its own environment is not; it
 * counts only as a yes, read once at start before a run points DISPLAY at a
 * display of its own. A user manager that does not answer reads as none.
 */
export function sessionScreen(
  startedWith: NodeJS.ProcessEnv,
  systemctl?: () => Systemctl | null,
): () => Promise<boolean> {
  const started = Boolean(startedWith.DISPLAY || startedWith.WAYLAND_DISPLAY);
  return async () => {
    if (started) return true;
    const session = await readSessionDisplay(systemctl);
    return Boolean(session.DISPLAY || session.WAYLAND_DISPLAY);
  };
}

/**
 * Whether logind holds a graphical session for this user. A run its unit
 * starts at login can ask before the desktop hands systemd its display, but
 * logind has the session, with its type, before it starts the user's units.
 * It says a person's desktop is here, never that a prompt can show: some
 * desktops never hand systemd a display, so `sessionScreen` answers that alone.
 */
export async function desktopLogin(
  loginctl: Systemctl | null = userProgram("loginctl"),
  user: number | undefined = process.getuid?.(),
): Promise<boolean> {
  if (!loginctl || user === undefined) return false;
  const read = async (args: readonly string[]) => {
    const answer = await loginctl(args).catch(() => undefined);
    return answer?.ok ? answer.output.trim() : "";
  };
  // logind's own pick among the user's sessions, a graphical one before a console or SSH login.
  const session = await read(["show-user", String(user), "--property=Display", "--value"]);
  if (!session) return false;
  const type = await read(["show-session", session, "--property=Type", "--value"]);
  return type === "wayland" || type === "x11" || type === "mir";
}

function userProgram(name: string): Systemctl | null {
  const found = findOnPath(name, hostEnv());
  return found ? systemSystemctl(found) : null;
}
