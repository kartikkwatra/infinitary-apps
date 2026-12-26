import { hostEnv } from "../hostEnv";
import { findOnPath } from "../userBin";
import { systemSystemctl } from "./background";
import type { Systemctl } from "./serviceLifecycle";

/** What a program needs to draw on the person's desktop; empty where there is none to name. */
export type SessionDisplay = {
  DISPLAY?: string;
  WAYLAND_DISPLAY?: string;
  XAUTHORITY?: string;
};

/**
 * The desktop session's display on Linux, as the user's systemd holds it at
 * this moment. A run started at login or boot can begin before the session
 * hands its display to systemd, so what the run started with cannot answer.
 * A user manager that is missing or does not answer reads as none.
 */
export async function readSessionDisplay(
  systemctl: () => Systemctl | null = userSystemctl,
): Promise<SessionDisplay> {
  const program = systemctl();
  if (!program) return {};
  const read = await program(["--user", "show-environment"]).catch(() => undefined);
  if (!read?.ok) return {};
  const session: SessionDisplay = {};
  for (const line of read.output.split("\n")) {
    const [, name, value] = /^(DISPLAY|WAYLAND_DISPLAY|XAUTHORITY)=(\S.*)$/.exec(line.trim()) ?? [];
    if (name && value) session[name as keyof SessionDisplay] = value;
  }
  return session;
}

function userSystemctl(): Systemctl | null {
  const found = findOnPath("systemctl", hostEnv());
  return found ? systemSystemctl(found) : null;
}
