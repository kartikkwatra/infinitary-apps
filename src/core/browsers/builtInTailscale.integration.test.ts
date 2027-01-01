import { writeFileSync } from "node:fs";
import { request } from "node:https";
import { connect } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { type CollectorTls, collectorTlsFixture } from "../../../tests/helpers/collectorTlsFixture";
import { writeDoorBuild } from "../../../tests/helpers/doorBuild";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type StandInTailscaleConfig,
  writeTailscaleStandIn,
} from "../../../tests/helpers/tailscaleStandIn";
import { type BrowserDoor, startBrowserDoor } from "../connection/browserDoor";
import { TailscaleService } from "../tailscale/tailscaleService";
import { builtInCertificate } from "./builtInTailscale";
import { HomeBrowserDoor } from "./homeBrowserDoor";

/**
 * The browser door at the built-in Tailscale device, from the approved plan
 * for opening the first mate in a browser: with the device on, a link carries
 * its own name with no port, once the captain has been told the name goes
 * into public certificate logs, and the door answers there with the device's
 * certificate; with the device off, no link names it. The real service, door
 * and pairing over the helper's stand-in program.
 */

const NAME = "infinitary-studio.tail4f2a9c.ts.net";

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

/**
 * The home's own wiring of the three (`src/main/homeConnection.ts`), with the
 * stand-in program as the device; `before` is an earlier one, whose folder it keeps.
 */
async function opened(
  network: Partial<StandInTailscaleConfig> = {},
  before?: { dir: string; tls: CollectorTls },
) {
  const root = scratchDir("built-in-door-");
  const files = await writeDoorBuild(root);
  const tls = before?.tls ?? collectorTlsFixture(root, NAME);
  const devicePort = await claimedPort();
  const anyDevicePort = await claimedPort();
  const dir = before?.dir ?? join(root, "browsers");
  let enabled = false;
  const device = new TailscaleService({
    userDataDir: join(root, "userdata"),
    binaryPath: writeTailscaleStandIn(join(root, "helper"), {
      dnsName: NAME,
      certDomains: [NAME],
      certificate: { cert: tls.serverCert, key: tls.serverKey },
      listenMap: { "443": `127.0.0.1:${devicePort}` },
      funnelMap: { "443": `127.0.0.1:${anyDevicePort}` },
      ...network,
    }),
    listenPort: 47_623,
    computerName: () => "Studio",
    readEnabled: () => enabled,
    writeEnabled: (on) => {
      enabled = on;
    },
  });
  closing.push(() => device.close(true));
  const home = new HomeBrowserDoor({
    dir,
    computer: "harbour",
    tailscaleCommand: Promise.resolve(null),
    allows: () => true,
    emit: () => {},
    port: await claimedPort(),
    onProblem: () => {},
  });
  closing.push(() => home.close());
  home.attachBuiltIn(device);
  const door: BrowserDoor = startBrowserDoor({
    browsers: home.pairing,
    files: () => files,
    accept: (_request, socket) => socket.destroy(),
    allows: () => home.allows(),
    tailscale: () => home.doorTailscale(),
    tailnet: () => home.doorTailnet(),
    anyDevice: () => home.doorAnyDevice(),
    tailnetRetryMs: 100,
    onServed: () => home.noteServed(),
    facts: () => ({ protocolVersion: "1.0.0", appVersion: "0.8.23" }),
    port: home.port,
    onProblem: () => {},
  });
  closing.push(() => door.close());
  closing.push(home.subscribe(() => void door.reconcile()));
  home.attachDoor(door);
  /** A page asked for at the device's port 443, its certificate checked for the name as a browser does. */
  const page = (port = devicePort) =>
    new Promise<number>((done, fail) => {
      const asked = request(
        {
          host: "127.0.0.1",
          port,
          servername: NAME,
          ca: tls.ca,
          headers: { host: NAME },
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
  /** The same page asked for by a device outside the person's own network. */
  const anyDevicePage = () => page(anyDevicePort);
  return { home, device, page, anyDevicePage, anyDevicePort, dir, tls };
}

describe.skipIf(process.platform === "win32")("the door at the built-in Tailscale device", () => {
  it("links at the device's own name, with no port, once its certificate was asked for", async () => {
    const { home, device, page } = await opened();
    expect(home.tailscale()).toEqual({ state: "none" });
    await device.setEnabled(true);
    // The name would land in public certificate logs, so nothing is fetched before the press.
    await expect.poll(() => home.tailscale()).toEqual({ state: "ask", name: NAME });
    expect((await home.invite()).tailscale).toBeUndefined();

    const view = await home.fetchTailscaleCertificate();
    expect(view.tailscale).toEqual({ state: "ready", name: NAME });
    expect((await home.invite()).tailscale).toMatch(
      /^https:\/\/infinitary-studio\.tail4f2a9c\.ts\.net\/pair#[A-Za-z0-9_-]{43}$/,
    );
    expect(await page()).toBe(200);

    // Off: no link names it, and nothing answers there.
    await device.setEnabled(false);
    await expect.poll(() => home.tailscale()).toEqual({ state: "none" });
    expect((await home.invite()).tailscale).toBeUndefined();
    await expect(page()).rejects.toThrow();

    // On again: the kept certificate serves without asking.
    await device.setEnabled(true);
    await expect.poll(() => home.tailscale()).toEqual({ state: "ready", name: NAME });
    expect(await page()).toBe(200);
  });

  // The person's ask to be just given an address (docs/browser-door.md, "The steps to an address").
  it("names Tailscale's page that allows an address, and hears once it is allowed", async () => {
    const allow = "https://login.tailscale.com/f/serve?node=nQ8vJ2kL4mCNTRL";
    const allowed = join(scratchDir("built-in-allowed-"), "allowed");
    const { home, device } = await opened({
      httpsEnabled: false,
      permissionPage: allow,
      httpsTriggerFile: allowed,
    });
    await device.setEnabled(true);
    await expect.poll(() => home.tailscale()).toEqual({ state: "no-certificates" });
    expect(await home.tailscalePermissionPage()).toBe(allow);
    writeFileSync(allowed, "");
    await expect.poll(() => home.tailscale()).toEqual({ state: "ask", name: NAME });
  });

  // From the captain's pick of a private address with a switch for any device: off at first, on
  // only by their press, and off again closes it to everyone already in through it.
  it("lets any device open the address only while the switch is on", async () => {
    const { home, device, page, anyDevicePage, anyDevicePort } = await opened();
    await device.setEnabled(true);
    await expect.poll(() => home.tailscale()).toEqual({ state: "ask", name: NAME });
    expect(home.view().anyDevice).toBeUndefined();
    await home.invite();
    await home.fetchTailscaleCertificate();
    expect(home.view().anyDevice).toEqual({ state: "off" });
    expect(await page()).toBe(200);
    await expect(anyDevicePage()).rejects.toThrow();

    // A press for a name this computer no longer has opens nothing.
    const stale = await home.setAnyDevice({ on: true, name: "old-name.tail4f2a9c.ts.net" });
    expect(stale.anyDevice).toEqual({ state: "off" });

    await home.setAnyDevice({ on: true, name: NAME });
    await expect.poll(() => home.view().anyDevice).toEqual({ state: "open" });
    expect(await anyDevicePage()).toBe(200);
    expect(await page()).toBe(200);
    const stranger = connect(anyDevicePort, "127.0.0.1");
    const cut = new Promise<void>((done) => stranger.once("close", () => done()));
    stranger.on("error", () => {});
    await new Promise<void>((done) => stranger.once("connect", () => done()));

    expect((await home.setAnyDevice({ on: false, name: NAME })).anyDevice).toEqual({
      state: "off",
    });
    await cut;
    await expect(anyDevicePage()).rejects.toThrow();
    expect(await page()).toBe(200);
  });

  it("closes to any device with nothing left to open it for, and keeps the switch across a restart", async () => {
    const first = await opened();
    await first.device.setEnabled(true);
    await expect.poll(() => first.home.tailscale()).toEqual({ state: "ask", name: NAME });
    const { handle } = await first.home.invite();
    await first.home.fetchTailscaleCertificate();
    await first.home.setAnyDevice({ on: true, name: NAME });
    await expect.poll(() => first.home.view().anyDevice).toEqual({ state: "open" });
    // No browser paired and no link open: nobody has a reason to reach the page.
    first.home.pairing.stop(handle);
    await expect.poll(() => first.home.view().anyDevice).toEqual({ state: "waiting" });
    await expect.poll(() => first.anyDevicePage().catch(() => "closed")).toBe("closed");

    const again = await opened({}, first);
    await again.device.setEnabled(true);
    await expect.poll(() => again.home.view().anyDevice).toEqual({ state: "waiting" });
    await again.home.invite();
    await expect.poll(() => again.home.view().anyDevice).toEqual({ state: "open" });
    expect(await again.anyDevicePage()).toBe(200);

    // Another name on the same computer was never switched on.
    const other = "infinitary-studio-1.tail4f2a9c.ts.net";
    const renamed = await opened({ dnsName: other, certDomains: [other] }, first);
    await renamed.device.setEnabled(true);
    await expect.poll(() => renamed.home.tailscale()).toEqual({ state: "ask", name: other });
    expect(renamed.home.view().anyDevice).toBeUndefined();
    expect(renamed.home.doorAnyDevice()).toBeNull();
  });

  it("names Tailscale's page that lets any device in, and opens once it is allowed", async () => {
    const allow = "https://login.tailscale.com/f/funnel?node=nQ8vJ2kL4mCNTRL";
    const allowed = join(scratchDir("any-device-allowed-"), "allowed");
    const { home, device, anyDevicePage } = await opened({
      funnelAllowedFile: allowed,
      funnelPage: allow,
    });
    await device.setEnabled(true);
    await expect.poll(() => home.tailscale()).toEqual({ state: "ask", name: NAME });
    await home.invite();
    await home.fetchTailscaleCertificate();
    await home.setAnyDevice({ on: true, name: NAME });
    await expect.poll(() => home.view().anyDevice).toEqual({ state: "allow" });
    expect(await home.tailscalePermissionPage()).toBe(allow);
    writeFileSync(allowed, "");
    await expect.poll(() => home.view().anyDevice).toEqual({ state: "open" });
    expect(await anyDevicePage()).toBe(200);
  });
});

describe("the built-in device's certificate", () => {
  // Let's Encrypt can take longer over a first certificate than the helper's 30-second answer.
  it("asks again after an attempt that ran out of time, and stops at a refusal", async () => {
    let clock = 0;
    const slow = {
      getCertificate: async (domain = "") => {
        clock += 30_000;
        if (clock === 30_000) throw new Error("context deadline exceeded");
        return { domain, certPem: "the certificate", keyPem: "the key" };
      },
    };
    expect(await builtInCertificate(slow, NAME, () => clock)).toEqual({
      cert: "the certificate",
      key: "the key",
    });

    let asked = 0;
    const refused = {
      getCertificate: async () => {
        asked += 1;
        throw new Error("your Tailscale account does not support getting TLS certs");
      },
    };
    await expect(builtInCertificate(refused, NAME, () => clock)).rejects.toThrow("TLS certs");
    expect(asked).toBe(1);
  });
});
