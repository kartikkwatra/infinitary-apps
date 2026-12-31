import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AdminOffer } from "@shared/adminStep";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  SSH_SERVER_AVAILABLE,
  type SshServer,
  startSshServer,
} from "../../../tests/helpers/sshServer";
import { ownKeysHere } from "../devices/addressSignIn";
import { shellWord } from "../devices/joinCommand";
import { makeOwnKey } from "../devices/ownKey";
import type { SshProgram } from "../devices/ssh";
import { appPathsFor } from "../paths";
import { sshStep } from "./sshStep";

/**
 * Signing in for an administrator step (docs/required-actions.md, "Running
 * from another computer"), over a real SSH server: the reported press typed
 * the account's right password on a computer with no key let in, and heard
 * that Remote Login was off. A stand-in answers sudo, so no test asks this
 * computer's own.
 */

// Real processes: sshd, ssh and ssh-keygen.
vi.setConfig({ testTimeout: 15_000 });

/** An invented password: no person's. */
const INVENTED = "invented-pw-7d20";

const servers: SshServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
});

async function firstMate(options: Parameters<typeof startSshServer>[0] = {}) {
  const server = await startSshServer({ passwords: true, ...options });
  servers.push(server);
  const dir = scratchDir("infinitary-admin-step-");
  const ran = join(dir, "ran");
  const sudo = join(dir, "sudo");
  // sudo's part of the exchange: ask on stderr with the prompt it was given, read one line, answer.
  writeFileSync(
    sudo,
    [
      "#!/bin/sh",
      '[ "$1" = -k ] && exit 0',
      "printf '%s' \"$3\" >&2",
      "IFS= read -r typed",
      `[ "$typed" = ${INVENTED} ]`,
      "",
    ].join("\n"),
  );
  chmodSync(sudo, 0o755);
  const [type, publicKey] = readFileSync(server.knownHostsFile, "utf8").trim().split(" ").slice(1);
  const offer: AdminOffer = {
    deviceId: "laptop",
    name: "Studio",
    address: server.address,
    step: {
      source: { kind: "updates" },
      terminal: { command: `echo ran > ${shellWord(ran)}`, on: ["this-mac"] },
      platform: process.platform === "linux" ? "linux" : "darwin",
      user: server.address.split("@")[0]!,
      key: { type, publicKey, line: "" } as AdminOffer["step"]["key"],
    },
  };
  const press = (
    ssh: Parameters<SshServer["ssh"]>[0] = {},
    typed = INVENTED,
    ownKeys: Parameters<typeof sshStep>[4] = [],
  ) => {
    const program: SshProgram = server.ssh({
      key: "refused",
      password: INVENTED,
      programs: { "/usr/bin/sudo": sudo },
      ...ssh,
    });
    return sshStep(program, offer, Buffer.from(typed), async () => true, ownKeys);
  };
  return {
    server,
    offer,
    press,
    ran: () => existsSync(ran),
    /** Whether each connection offered keys or typed the password, in order. */
    signIns: () =>
      server
        .sshRuns()
        .map(({ args }) => (args.includes("PubkeyAuthentication=no") ? "password" : "keys")),
  };
}

describe.runIf(SSH_SERVER_AVAILABLE)("signing in for an administrator step", () => {
  it("runs the step with the typed password where no key is let in, and shows it to no process", async () => {
    const there = await firstMate();
    expect(await there.press()).toEqual({ result: "done", exit: 0 });
    expect(there.ran()).toBe(true);
    expect(there.signIns()).toEqual(["keys", "password"]);
    const runs = there.server.sshRuns();
    expect(runs.some(({ envHeldPassword }) => envHeldPassword)).toBe(false);
    expect(JSON.stringify(runs)).not.toContain(INVENTED);
  });

  it("signs in with Infinitary's own key where it is let in, typing no password to sign in", async () => {
    const home = scratchDir("infinitary-admin-home-");
    // Kept in the devices folder, as a computer that had a first mate of its own keeps it.
    const data = scratchDir("infinitary-admin-own-");
    const own = await makeOwnKey(appPathsFor(data).devicesDir);
    mkdirSync(join(home, ".ssh"));
    writeFileSync(join(home, ".ssh", "authorized_keys"), `${own.publicLine}\n`, { mode: 0o600 });
    const there = await firstMate({ home });
    expect(await there.press({}, INVENTED, ownKeysHere(data))).toEqual({ result: "done", exit: 0 });
    expect(there.ran()).toBe(true);
    expect(there.signIns()).toEqual(["keys"]);
  });

  it("names each reason a sign-in stops for, and runs nothing", async () => {
    const there = await firstMate();
    expect((await there.press({}, "not-it")).result).toBe("password");
    expect((await there.press({}, "")).result).toBe("refused");
    expect((await there.press({ port: await claimedPort() })).result).toBe("offline");
    const other = await firstMate();
    there.offer.step.key = other.offer.step.key;
    expect((await there.press()).result).toBe("host-key");
    const keysOnly = await firstMate({ passwords: false });
    expect((await keysOnly.press()).result).toBe("no-passwords");
    expect((await keysOnly.press({}, "")).result).toBe("no-passwords");
    expect(keysOnly.signIns()).toEqual(["keys", "keys"]);
    const another = await firstMate();
    another.offer.step.user = "someone-else";
    expect((await another.press()).result).toBe("changed");
    expect([there.ran(), keysOnly.ran(), another.ran()]).toEqual([false, false, false]);
  });
});
