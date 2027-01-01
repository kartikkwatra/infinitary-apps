import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { join } from "node:path";
import { BROWSER_CHALLENGE_PATH } from "@shared/browsers";
import { describe, expect, it } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  disposableCertificate,
  MAC_APP_OPENED_BY_MACOS,
  TAILSCALE_NAME as NAME,
  shellStandIn,
  tailscaleStatus as status,
  tailscaleFunnel,
  tailscalePrefs,
} from "../../../tests/helpers/tailscaleAppStandIn";
import { writeTailscaleStandIn } from "../../../tests/helpers/tailscaleStandIn";
import { startBrowserDoor } from "../connection/browserDoor";
import { hostEnv } from "../hostEnv";
import { HomeBrowserDoor, type HomeBrowserDoorOptions } from "./homeBrowserDoor";
import {
  fetchCertificate,
  keptCertificate,
  readTailscaleApp,
  tailscaleAppCommand,
} from "./tailscaleApp";

/**
 * How the browser door reads the Tailscale app, from the approved plan for
 * opening the first mate in a browser: it serves the app's certificate for the
 * computer's own name (`Self.DNSName`, listed in `CertDomains`), and with no
 * such name it serves nothing at Tailscale and Settings says what to turn on.
 * A shell script stands in for the Tailscale app's command line.
 */

function answering(json: string): string {
  const dir = scratchDir("tailscale-status-");
  writeFileSync(join(dir, "status.json"), json);
  return shellStandIn("tailscale", `[ "$1" = status ] && cat '${join(dir, "status.json")}'`);
}

describe.skipIf(process.platform === "win32")("the Tailscale app's reading", () => {
  it("reads the computer's name and addresses when Tailscale gets it a certificate", async () => {
    expect(await readTailscaleApp(answering(status()))).toEqual({
      state: "ready",
      name: NAME,
      addresses: ["100.101.102.103", "fd7a:115c:a1e0::1"],
    });
  });

  it("says no certificates when HTTPS is off on the network", async () => {
    expect(await readTailscaleApp(answering(status({ certDomains: null })))).toEqual({
      state: "no-certificates",
    });
    expect(
      await readTailscaleApp(answering(status({ certDomains: ["other.tail4f2a9c.ts.net"] }))),
    ).toEqual({ state: "no-certificates" });
  });

  it("reads no app when none is installed, it is stopped or it answers nothing", async () => {
    expect(await readTailscaleApp(null)).toEqual({ state: "none" });
    expect(await readTailscaleApp(answering(status({ backend: "Stopped" })))).toEqual({
      state: "none",
    });
    expect(
      await readTailscaleApp(shellStandIn("tailscale", "echo 'failed to connect' >&2; exit 1")),
    ).toEqual({
      state: "none",
    });
  });

  it("lets an unpackaged run name its stand-in, or no app", async () => {
    expect(await tailscaleAppCommand(false, { INFINITARY_TAILSCALE_APP_BIN: "none" })).toBeNull();
    expect(
      await tailscaleAppCommand(false, { INFINITARY_TAILSCALE_APP_BIN: "/opt/stand-in" }),
    ).toBe("/opt/stand-in");
    expect(
      await tailscaleAppCommand(true, { INFINITARY_TAILSCALE_APP_BIN: "none" }, "freebsd"),
    ).toBeNull();
  });

  it("keeps the certificate Tailscale writes to standard output, its key only the owner reads", async () => {
    const made = disposableCertificate();
    // `tailscale cert --cert-file - --key-file -` writes the certificate, then the key.
    const command = shellStandIn(
      "tailscale",
      `[ "$1" = cert ] && [ "$6" = '${NAME}' ] && cat '${join(made, "cert.pem")}' '${join(made, "key.pem")}'`,
    );
    const kept = scratchDir("tailscale-kept-");
    const certificate = await fetchCertificate(command, NAME, kept);
    expect(certificate.cert).toBe(readFileSync(join(made, "cert.pem"), "utf8"));
    expect(certificate.key).toBe(readFileSync(join(made, "key.pem"), "utf8"));
    expect(statSync(join(kept, "tailscale-key.pem")).mode & 0o077).toBe(0);
    expect((await keptCertificate(kept, NAME))?.validTo).toBe(certificate.validTo);
    expect(await keptCertificate(kept, "other.tail4f2a9c.ts.net")).toBeNull();
    expect(await keptCertificate(kept, NAME, certificate.validTo)).toBeNull();
  });
});

describe.skipIf(process.platform === "win32")("the browser door at the Tailscale name", () => {
  /**
   * The Tailscale app answering status, and a certificate for each `cert`, each ask written to
   * `asked`; `first` runs before any answer.
   */
  function tailscaleApp(first = "") {
    const made = disposableCertificate();
    writeFileSync(join(made, "status.json"), status());
    const asked = join(made, "asked");
    const command = shellStandIn(
      "tailscale",
      [
        first,
        `echo "$1 $6" >> '${asked}'`,
        tailscaleFunnel(made),
        `[ "$1" = status ] && exec cat '${join(made, "status.json")}'`,
        `[ "$1" = cert ] && exec cat '${join(made, "cert.pem")}' '${join(made, "key.pem")}'`,
        "exit 1",
      ].join("\n"),
    );
    const asks = () => (existsSync(asked) ? readFileSync(asked, "utf8").trim().split("\n") : []);
    const certAsks = () => asks().filter((each) => each.startsWith("cert "));
    /** Tailscale's settings changed: what the app says from now on. */
    const says = (json: string) => writeFileSync(join(made, "status.json"), json);
    /** The funnel open now: the port on this computer it passes connections to, and its command. */
    const funnel = () => {
      if (!existsSync(join(made, "pid"))) return null;
      const pid = Number(readFileSync(join(made, "pid"), "utf8"));
      try {
        process.kill(pid, 0);
      } catch {
        return null;
      }
      return Number(readFileSync(join(made, "forward"), "utf8").split(":")[1]);
    };
    /** Every run of `tailscale funnel`: its process, and what it was asked. */
    const funnels = () =>
      readFileSync(join(made, "funnels"), "utf8")
        .trim()
        .split("\n")
        .map((line) => ({ pid: Number(line.split(" ")[0]), asked: line.replace(/^\d+ /, "") }));
    const ca = readFileSync(join(made, "cert.pem"));
    return { command, asks, certAsks, says, funnel, funnels, ca };
  }

  function door(
    command: string | null,
    dir: string,
    holds = true,
    options: Partial<HomeBrowserDoorOptions> = {},
  ) {
    const home = new HomeBrowserDoor({
      dir,
      computer: "harbour",
      tailscaleCommand: Promise.resolve(command),
      allows: () => true,
      emit: () => {},
      port: 47_624,
      ...options,
    });
    // The stand-in's Tailscale addresses are not this computer's, so no real door can listen
    // there; a door holding every address it is asked about stands in, and the links read
    // only what the Tailscale app said. browserDoor.test.ts owns a port another program holds.
    home.attachDoor({
      reconcile: async () => {},
      serves: () => holds,
      servesName: () => false,
      servesAnyDevice: () => false,
      followAnyDevice: async () => {},
    });
    return home;
  }

  it("asks before the first certificate, then links at the computer's name", async () => {
    const { command, asks, certAsks } = tailscaleApp();
    const dir = scratchDir("browser-door-home-");
    const home = door(command, dir);
    await home.read();
    // With no browser paired and no link open, the Tailscale app is never asked.
    expect(home.tailscale()).toEqual({ state: "none" });
    expect(asks()).toEqual([]);

    expect((await home.invite()).tailscale).toBeUndefined();
    await home.read();
    // The name would land in public certificate logs, so nothing is fetched before the press.
    expect(home.tailscale()).toEqual({ state: "ask", name: NAME });
    expect(certAsks()).toEqual([]);

    const view = await home.fetchTailscaleCertificate();
    expect(view.tailscale).toEqual({ state: "ready", name: NAME });
    expect(certAsks()).toEqual([`cert ${NAME}`]);
    expect((await home.invite()).tailscale).toMatch(
      new RegExp(`^https://${NAME.replaceAll(".", "\\.")}:47624/pair#[A-Za-z0-9_-]{43}$`),
    );
    expect(home.doorTailscale()?.addresses).toEqual(["100.101.102.103", "fd7a:115c:a1e0::1"]);
    home.close();

    // The first link after a start has the app read and waits for it, so it carries the address.
    const restarted = door(command, dir);
    expect((await restarted.invite()).tailscale).toMatch(
      new RegExp(`^https://${NAME.replaceAll(".", "\\.")}:47624/pair#`),
    );
    expect(restarted.tailscale()).toEqual({ state: "ready", name: NAME });
    expect(certAsks()).toEqual([`cert ${NAME}`]);
    restarted.close();
  });

  // The person's report: with the Tailscale app running on the Mac, Settings still said to turn it on.
  it("reads the Mac's Tailscale app and gets its certificate when macOS opened Infinitary", async () => {
    const { command, certAsks } = tailscaleApp(MAC_APP_OPENED_BY_MACOS);
    const home = door(command, scratchDir("browser-door-home-"));
    await home.invite();
    await home.read();
    expect(home.tailscale()).toEqual({ state: "ask", name: NAME });
    expect((await home.fetchTailscaleCertificate()).tailscale).toEqual({
      state: "ready",
      name: NAME,
    });
    expect(certAsks()).toEqual([`cert ${NAME}`]);
    home.close();
  });

  // The person's ask to be just given an address (docs/browser-door.md, "The steps to an
  // address"): once they allow one on Tailscale's page, the panel goes on by itself.
  it("reads the app often while a link still waits for an address", async () => {
    const { command, says } = tailscaleApp();
    says(status({ certDomains: null }));
    const home = door(command, scratchDir("browser-door-home-"), true, { setupReadMs: 50 });
    await home.invite();
    expect(home.tailscale()).toEqual({ state: "no-certificates" });
    says(status());
    await expect.poll(() => home.tailscale()).toEqual({ state: "ask", name: NAME });
    home.close();
  });

  it("opens the page Tailscale names to allow addresses, and only a page of Tailscale's own", async () => {
    const permissionPage = async (command: string | null) => {
      const home = door(command, scratchDir("browser-door-home-"));
      const page = await home.tailscalePermissionPage();
      home.close();
      return page;
    };
    // As the Mac app 1.98.10 prints it: a line of its own, then Tailscale's answer.
    const saying = (answer: object) =>
      shellStandIn(
        "tailscale",
        `[ "$*" = "debug localapi POST query-feature?feature=serve" ] || exit 1
echo '# doing POST http://local-tailscaled.sock/localapi/v0/query-feature?feature=serve'
cat <<'ANSWER'
${JSON.stringify(answer)}
ANSWER`,
      );
    const page = "https://login.tailscale.com/f/serve?node=nQ8vJ2kL4mCNTRL";
    expect(await permissionPage(saying({ URL: page, ShouldWait: true }))).toBe(page);

    const settings = "https://login.tailscale.com/admin/dns";
    expect(await permissionPage(saying({ Complete: true }))).toBe(settings);
    for (const elsewhere of [
      "http://login.tailscale.com/f/serve",
      "https://login.tailscale.com.harbour.example/f/serve",
      "https://harbour.example/login.tailscale.com",
      "file:///Applications/Calculator.app",
      "not a page",
    ])
      expect(await permissionPage(saying({ URL: elsewhere })), elsewhere).toBe(settings);
    expect(await permissionPage(shellStandIn("tailscale", "exit 1"))).toBe(settings);
    expect(await permissionPage(null)).toBe(settings);
  });

  // The careful review of the built-in device's door: with another program at the app's address,
  // Settings said it was getting a certificate it already had, with no end.
  it("says the app's name is ready while another program holds the door's port there", async () => {
    const { command, certAsks } = tailscaleApp();
    const home = door(command, scratchDir("browser-door-home-"), false);
    // The pairing itself opens the link: the door's own invite closes one it can hand out nowhere.
    home.pairing.invite();
    await home.read();
    const view = await home.fetchTailscaleCertificate();
    expect(certAsks()).toEqual([`cert ${NAME}`]);
    expect(view.tailscale).toEqual({ state: "ready", name: NAME });
    home.close();
  });

  // The captain's answer to a code review: under ufw, name the door's port only when
  // Tailscale's own setting says its rules are off, and say nothing when it cannot be read.
  it("knows Tailscale's own rules are off only where its setting says so", async () => {
    const rulesOff = async (command: string | null) => {
      const home = door(command, scratchDir("browser-door-home-"));
      const off = await home.tailscaleRulesOff();
      home.close();
      return off;
    };
    const saying = (prefs: string) =>
      shellStandIn(
        "tailscale",
        `[ "$*" = "debug prefs" ] || exit 1\ncat <<'PREFS'\n${prefs}\nPREFS`,
      );
    expect(await rulesOff(saying(tailscalePrefs({ NetfilterMode: 0 })))).toBe(true);
    expect(await rulesOff(saying(tailscalePrefs({ NetfilterMode: 1 })))).toBe(false);
    expect(await rulesOff(saying(tailscalePrefs({ NetfilterMode: 2 })))).toBe(false);
    expect(await rulesOff(saying(tailscalePrefs({})))).toBe(false);
    expect(await rulesOff(shellStandIn("tailscale", "echo 'unknown' >&2; exit 1"))).toBe(false);
    expect(await rulesOff(null)).toBe(false);
  });

  /** A first mate whose address is the app's, with the real door behind it. */
  async function homeAtTheApp(command: string) {
    const home = new HomeBrowserDoor({
      dir: scratchDir("browser-door-home-"),
      computer: "harbour",
      tailscaleCommand: Promise.resolve(command),
      tailscaleHelper: writeTailscaleStandIn(scratchDir("browser-door-helper-")),
      allows: () => true,
      emit: () => {},
      port: await claimedPort(),
    });
    const door = startBrowserDoor({
      browsers: home.pairing,
      files: () => null,
      accept: (_request, socket) => socket.destroy(),
      allows: () => home.allows(),
      tailscale: () => home.doorTailscale(),
      anyDevice: () => home.doorAnyDevice(),
      facts: () => ({ protocolVersion: "1.0.0", appVersion: "0.8.23" }),
      port: home.port,
      tailnetRetryMs: 100,
      onProblem: () => {},
    });
    const unfollow = home.subscribe(() => void door.reconcile());
    home.attachDoor(door);
    const close = async () => {
      unfollow();
      await door.close();
      home.close();
    };
    return { home, close };
  }

  // From the captain's pick of a private address with a switch for any device, for a computer
  // whose address is the Tailscale app's (docs/browser-door.md, "Any device").
  it("lets any device in through the app while the switch is on, and ends that with it", async () => {
    const { command, says, funnel, ca } = tailscaleApp();
    const { home, close } = await homeAtTheApp(command);
    /** What a stranger's browser is answered through the port the app passes them to. */
    const challenge = (port: number) =>
      new Promise<number>((done, fail) => {
        const asked = request(
          {
            host: "127.0.0.1",
            port,
            servername: NAME,
            ca,
            method: "POST",
            path: BROWSER_CHALLENGE_PATH,
            headers: { host: NAME, origin: `https://${NAME}` },
            agent: false,
          },
          (answer) => {
            answer.resume();
            done(answer.statusCode ?? 0);
          },
        );
        asked.on("error", fail);
        asked.end();
      });
    try {
      await home.invite();
      await home.read();
      expect((await home.fetchTailscaleCertificate()).anyDevice).toEqual({ state: "off" });
      expect(funnel()).toBeNull();

      // The network does not allow it yet, so the app is not asked to open anything.
      await home.setAnyDevice({ on: true, name: NAME });
      await expect.poll(() => home.view().anyDevice).toEqual({ state: "allow" });
      expect(funnel()).toBeNull();

      says(status({ funnel: true }));
      await expect
        .poll(() => home.view().anyDevice, { timeout: 10_000 })
        .toEqual({ state: "open" });
      expect((await home.invite()).tailscale).toMatch(
        new RegExp(`^https://${NAME.replaceAll(".", "\\.")}/pair#`),
      );
      const port = funnel() as number;
      expect(await challenge(port)).toBe(200);

      const off = await home.setAnyDevice({ on: false, name: NAME });
      expect(off.anyDevice).toEqual({ state: "off" });
      expect(off.address).toBe(`https://${NAME}:${home.port}`);
      await expect(challenge(port)).rejects.toThrow();
      await expect.poll(funnel).toBeNull();
    } finally {
      await close();
      await expect.poll(funnel).toBeNull();
    }
  }, 30_000);

  // The person's own `tailscale funnel` at port 443 is never replaced (docs/browser-door.md, "Any device").
  it("leaves the person's own use of the public way alone, says it could not open, and opens once it ends", async () => {
    const { command, says, funnel, funnels } = tailscaleApp();
    says(status({ funnel: true }));
    const theirs = spawn(command, ["funnel", "--tcp=443", "tcp://127.0.0.1:3000"], {
      env: hostEnv(),
      stdio: "ignore",
    });
    const { home, close } = await homeAtTheApp(command);
    try {
      await expect.poll(funnel).toBe(3000);
      await home.invite();
      await home.read();
      await home.fetchTailscaleCertificate();
      await home.setAnyDevice({ on: true, name: NAME });
      await expect
        .poll(() => home.view().anyDevice, { timeout: 10_000 })
        .toEqual({ state: "failed" });
      expect(home.view().address).toBe(`https://${NAME}:${home.port}`);
      const alive = () =>
        [...new Set(funnels().map(({ pid }) => pid))].filter((pid) => {
          try {
            return process.kill(pid, 0);
          } catch {
            return false;
          }
        });
      await home.setAnyDevice({ on: false, name: NAME });
      await expect.poll(alive).toEqual([theirs.pid]);
      expect(funnel()).toBe(3000);
      for (const { asked } of funnels())
        expect(asked).toMatch(/^funnel (status --json|--tcp=443 tcp:\/\/127\.0\.0\.1:\d+)$/);

      await home.setAnyDevice({ on: true, name: NAME });
      theirs.kill();
      await expect
        .poll(() => home.view().anyDevice, { timeout: 10_000 })
        .toEqual({ state: "open" });
    } finally {
      theirs.kill();
      await close();
      await expect.poll(funnel).toBeNull();
    }
  }, 30_000);

  it("replaces the only open link with one at the Tailscale name, and the old code opens nothing", async () => {
    const { command } = tailscaleApp();
    const home = door(command, scratchDir("browser-door-home-"));
    const first = await home.invite();
    await home.read();
    await home.fetchTailscaleCertificate();
    // The order Settings replaces a link in: the new link opens, then the old one stops.
    const second = await home.invite();
    home.pairing.stop(first.handle);
    await home.read();
    expect(home.tailscale()).toEqual({ state: "ready", name: NAME });
    expect(second.tailscale).toMatch(new RegExp(`^https://${NAME.replaceAll(".", "\\.")}:47624/`));

    const claim = (link: string | undefined) =>
      home.pairing.claim({
        code: new URL(link as string).hash.slice(1),
        publicKey: generateKeyPairSync("ec", { namedCurve: "prime256v1" })
          .publicKey.export({ format: "der", type: "spki" })
          .toString("base64url"),
        name: "Safari on an iPad",
      });
    expect(claim(first.here)).toEqual({ ok: false, refused: "unknown" });
    expect(claim(second.tailscale)).toMatchObject({ ok: true });
    await home.pairing.saved();
    home.close();
  });
});
