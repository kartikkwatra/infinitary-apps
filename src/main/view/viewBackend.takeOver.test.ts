import { JoinedHome } from "@core/devices/joinedHome";
import type { FreshAuthentication } from "@core/secrets/approvals";
import type { MacApproverHost } from "@core/secrets/approverKey";
import { readTakeOverAsk } from "@core/standby/takeOver";
import type { UpdateChecker } from "@core/update/updateChecker";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { afterEach, describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { keptCopy } from "../../../tests/helpers/keptCopy";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { nativeApprover } from "../host/nativeSecrets";
import { ViewBackend } from "./viewBackend";

/**
 * #1465 (INF-13361's reproduction): on Linux, a window's Take over refused
 * with a Mac's Touch ID words and never asked the computer's own polkit
 * confirmation, because the view took the confirmation from the approver,
 * which Linux has none of. Here the view is wired as the app wires it on
 * Linux: the native approver for "linux" and, as its own confirmation, a
 * stand-in shaped as polkit's (`createLinuxFreshAuthentication`), whose real
 * pkcheck needs a Linux session.
 */

const views: ViewBackend[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.dispose();
});

const notUsed = (action: keyof UpdateChecker) => () => {
  throw new Error(`The update checker's ${action} is not used by this test.`);
};

const unusedUpdates: UpdateChecker = {
  getStatus: notUsed("getStatus"),
  checkNow: notUsed("checkNow"),
  setChannel: notUsed("setChannel"),
  openReleasePage: notUsed("openReleasePage"),
  install: notUsed("install"),
  later: notUsed("later"),
};

/** polkit as `createLinuxFreshAuthentication` answers: `available` from pkcheck without a dialog, `confirm` its yes. */
function polkit(available: boolean) {
  const asked: string[] = [];
  const authentication: FreshAuthentication = {
    available: async () => {
      asked.push("available");
      return available;
    },
    confirm: async (reason) => {
      asked.push(`confirm: ${reason}`);
      return true;
    },
  };
  return { asked, authentication };
}

/** A Linux computer that keeps a copy, whose window lost MacBook Pro. */
function linuxWindow(own: FreshAuthentication) {
  return windowOn({
    platform: "linux",
    approver: () =>
      nativeApprover({
        platform: "linux",
        choice: { kind: "flavor", flavor: "release", dir: scratchDir("view-take-over-data-") },
      }),
    own: () => own,
  });
}

/** A computer that keeps a copy, on `platform`, whose window lost MacBook Pro. */
function windowOn(wiring: {
  platform: NodeJS.Platform;
  approver: () => MacApproverHost | undefined;
  own: () => FreshAuthentication | undefined;
}) {
  const workDir = keptCopy();
  const view = new ViewBackend({
    joined: new JoinedHome(scratchDir("view-take-over-")),
    record: {
      version: 1,
      grant: {
        at: "127.0.0.1:1",
        homeKey: "unused",
        deviceId: "linux-desktop",
        kind: "mac",
        key: "unused",
        cert: "unused",
      },
      name: "MacBook Pro",
      joinedAt: 1,
    },
    workDir,
    platform: wiring.platform,
    approver: wiring.approver,
    ownAuthentication: wiring.own,
    broadcast: () => {},
    notifications: { supported: () => false, focused: () => true, show: () => {} },
    onThisMac: () => {},
    onRemoved: () => {},
    updates: unusedUpdates,
    link: () => ({
      start: () => {},
      state: () => ({
        contact: "lost",
        access: "full",
        homeVersion: PROTOCOL_VERSION,
        homeChanges: [],
        name: "MacBook Pro",
        takesWork: null,
        onHomeMac: null,
        heardAt: null,
        removed: false,
      }),
      invoke: async () => undefined,
      leave: async () => true,
      close: () => {},
    }),
  });
  views.push(view);
  return { view, workDir };
}

describe("Take over in a Linux window", () => {
  it("confirms with polkit and asks this computer's work", async () => {
    const { asked, authentication } = polkit(true);
    const { view, workDir } = linuxWindow(authentication);
    const click = view.takeOver();
    await expect.poll(() => readTakeOverAsk(workDir)).not.toBeNull();
    expect(asked).toEqual([
      "available",
      "confirm: Run your first mate here instead of on MacBook Pro.",
    ]);
    view.dispose();
    await click;
  });

  it("refuses in Linux words naming the way out where polkit cannot ask", async () => {
    const { asked, authentication } = polkit(false);
    const { view, workDir } = linuxWindow(authentication);
    const outcome = await view.takeOver();
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toBe(
      "This computer cannot ask for your password through polkit, so it cannot take over. Install Infinitary from its .deb, .rpm or Arch package or your NixOS system configuration and start it from the desktop at this computer's own screen, with a polkit authentication agent running, or take over from your phone.",
    );
    expect(asked).toEqual(["available"]);
    expect(readTakeOverAsk(workDir)).toBeNull();
  });
});

/** One confirmation's answer: none on this computer, one that cannot ask, or the person's no or yes. */
type Answer = "none" | "cannot ask" | "no" | "yes";
const ANSWERS: Answer[] = ["none", "cannot ask", "no", "yes"];

function confirmation(answer: Answer): FreshAuthentication | undefined {
  if (answer === "none") return undefined;
  return {
    available: async () => answer !== "cannot ask",
    confirm: async () => answer === "yes",
  };
}

/**
 * The rule, from docs/devices.md, "Taking over": nothing takes over without
 * the captain's confirmation on this computer - on a Mac its approver's Touch
 * ID or password, on a Windows PC and on Linux the computer's own
 * confirmation, Windows Hello or the password, or polkit.
 */
function confirmedBy(platform: NodeJS.Platform, own: Answer, approver: Answer): boolean {
  if (platform === "darwin") return approver === "yes";
  return own === "none" ? approver === "yes" : own === "yes";
}

describe("Take over's confirmation", () => {
  // Bounded check: every system the app ships for, times every answer of the
  // computer's own confirmation and of its approver's.
  it("writes the ask only after the system's own confirmation said yes", async () => {
    const wrong: string[] = [];
    for (const platform of ["darwin", "win32", "linux"] as const)
      for (const own of ANSWERS)
        for (const approver of ANSWERS) {
          const approverAuth = confirmation(approver);
          const { view, workDir } = windowOn({
            platform,
            approver: () =>
              approverAuth
                ? { custody: disposableCustody(), authentication: approverAuth }
                : undefined,
            own: () => confirmation(own),
          });
          const click = view.takeOver();
          // A refusal answers the click; a yes writes the ask, whose answer never comes here.
          let look: NodeJS.Timeout | undefined;
          await Promise.race([
            click,
            new Promise<void>((resolve) => {
              look = setInterval(() => {
                if (readTakeOverAsk(workDir) !== null) resolve();
              }, 5);
            }),
          ]);
          clearInterval(look);
          const asked = readTakeOverAsk(workDir) !== null;
          view.dispose();
          await click;
          if (asked !== confirmedBy(platform, own, approver))
            wrong.push(`${platform}, own ${own}, approver ${approver}: asked ${asked}`);
        }
    expect(wrong).toEqual([]);
  });
});
