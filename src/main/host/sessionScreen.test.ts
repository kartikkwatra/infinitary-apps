import type { Systemctl } from "@core/helper/serviceLifecycle";
import { describe, expect, it } from "vitest";
import { desktopLogin, sessionScreen } from "./sessionScreen";

/** `systemctl --user show-environment` as it answers in each session, trimmed to what matters. */
const GNOME_WAYLAND = [
  "HOME=/home/sam",
  "LANG=en_US.UTF-8",
  "PATH=/usr/local/bin:/usr/bin:/bin",
  "WAYLAND_DISPLAY=wayland-0",
  "XDG_CURRENT_DESKTOP=ubuntu:GNOME",
  "XDG_RUNTIME_DIR=/run/user/1000",
].join("\n");
const X11 = ["DISPLAY=:0", "HOME=/home/sam", "XDG_RUNTIME_DIR=/run/user/1000"].join("\n");
const SERVER = [
  "HOME=/home/lab",
  "LANG=C.UTF-8",
  "PATH=/usr/local/bin:/usr/bin:/bin",
  "XDG_RUNTIME_DIR=/run/user/1000",
].join("\n");

function manager(answer: { ok: boolean; output: string }) {
  const asked: string[][] = [];
  const systemctl = Object.assign(async (args: readonly string[]) => {
    asked.push([...args]);
    return answer;
  }) as Systemctl;
  return { asked, systemctl: () => systemctl };
}

// Intent: INF-10221's review of the approved plan for a first mate's computer
// with no screen (keyring-from-window): only a home with no display says so on
// its own Unlock. A run its systemd unit started at login or boot may start
// before the desktop session hands systemd its display, and the unit drops
// WAYLAND_DISPLAY, so the session is read from the user's systemd at each ask.
describe("whether the desktop session can show the store's prompt", () => {
  it("reads a Wayland or X11 desktop from the user's systemd, asked each time", async () => {
    for (const output of [GNOME_WAYLAND, X11]) {
      const { asked, systemctl } = manager({ ok: true, output });
      const screen = sessionScreen({}, systemctl);
      expect(await screen()).toBe(true);
      expect(await screen()).toBe(true);
      expect(asked).toEqual([
        ["--user", "show-environment"],
        ["--user", "show-environment"],
      ]);
    }
  });

  it("reads none on a server whose user manager names no display, or that does not answer", async () => {
    expect(await sessionScreen({}, manager({ ok: true, output: SERVER }).systemctl)()).toBe(false);
    expect(await sessionScreen({}, manager({ ok: false, output: "" }).systemctl)()).toBe(false);
    expect(await sessionScreen({}, () => null)()).toBe(false);
  });

  it("takes a display the run started with as a yes, read before the run makes its own", async () => {
    const started: NodeJS.ProcessEnv = { DISPLAY: ":0" };
    const { asked, systemctl } = manager({ ok: true, output: SERVER });
    const screen = sessionScreen(started, systemctl);
    // A run then points DISPLAY at a display of its own, which no person sees.
    started.DISPLAY = ":99";
    expect(await screen()).toBe(true);
    expect(asked).toEqual([]);
    const later: NodeJS.ProcessEnv = {};
    const own = sessionScreen(later, manager({ ok: true, output: SERVER }).systemctl);
    later.DISPLAY = ":99";
    expect(await own()).toBe(false);
  });
});

// Intent: a computer with a person's screen and an open keyring keeps its
// keyring (outside issue 2922; docs/secrets.md, "Linux TPM custody"), also when
// its unit starts the work at login, before systemd holds the desktop's display.
describe("whether logind holds a desktop session for this user", () => {
  /** `loginctl show-user` and `show-session` as they answer with `--value`. */
  function logind(display: string | undefined, type = "") {
    return Object.assign(async (args: readonly string[]) => {
      if (args[0] === "show-user" && args[1] === "1000" && args[2] === "--property=Display")
        return display === undefined
          ? {
              ok: false,
              code: 1,
              output: "Failed to get user: User ID 1000 is not logged in or lingering",
            }
          : { ok: true, code: 0, output: display };
      if (args[0] === "show-session" && args[1] === display && args[2] === "--property=Type")
        return { ok: true, code: 0, output: type };
      throw new Error(`logind was not asked this: ${args.join(" ")}`);
    }) as Systemctl;
  }

  it.each([
    { login: "a Wayland desktop", answers: logind("2", "wayland"), desktop: true },
    { login: "an X11 desktop", answers: logind("c1", "x11"), desktop: true },
    { login: "a console or SSH login", answers: logind("3", "tty"), desktop: false },
    { login: "a start at boot, with nobody logged in", answers: logind(""), desktop: false },
    { login: "a user logind does not know", answers: logind(undefined), desktop: false },
    { login: "no logind", answers: null, desktop: false },
  ])("$login reads $desktop", async ({ answers, desktop }) => {
    expect(await desktopLogin(answers, 1000)).toBe(desktop);
  });
});
