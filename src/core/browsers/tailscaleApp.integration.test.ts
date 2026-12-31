import { generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  disposableCertificate,
  MAC_APP_OPENED_BY_MACOS,
  TAILSCALE_NAME as NAME,
  shellStandIn,
  tailscaleStatus as status,
  tailscalePrefs,
} from "../../../tests/helpers/tailscaleAppStandIn";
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
        `[ "$1" = status ] && exec cat '${join(made, "status.json")}'`,
        `[ "$1" = cert ] && exec cat '${join(made, "cert.pem")}' '${join(made, "key.pem")}'`,
        "exit 1",
      ].join("\n"),
    );
    const asks = () => (existsSync(asked) ? readFileSync(asked, "utf8").trim().split("\n") : []);
    const certAsks = () => asks().filter((each) => each.startsWith("cert "));
    /** Tailscale's settings changed: what the app says from now on. */
    const says = (json: string) => writeFileSync(join(made, "status.json"), json);
    return { command, asks, certAsks, says };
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
    home.attachDoor({ reconcile: async () => {}, serves: () => holds, servesName: () => false });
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
