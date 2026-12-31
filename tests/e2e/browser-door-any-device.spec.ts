import { createHash, X509Certificate } from "node:crypto";
import { type Browser, chromium, expect, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { chromiumTempEnv } from "../helpers/browserChromiumTemp";
import { claimedPort } from "../helpers/claimedPort";
import { collectorTlsFixture } from "../helpers/collectorTlsFixture";
import { scratchDir } from "../helpers/scratchDirs";
import { writeTailscaleStandIn } from "../helpers/tailscaleStandIn";
import { openDevices } from "./deviceFixtures";
import { launchApp } from "./launch";
import { pressKey } from "./windowKeys";

/**
 * The switch that lets any device open the web address (docs/browser-door.md,
 * "Any device"), from the captain's pick of an address private at first with
 * one: before it, a device outside the person's Tailscale network reaches
 * nothing; with it on, a stranger there gets the page and no further, and a
 * browser with the one-use code gets the window; off again, both are cut.
 * Settings is driven by keys (docs/keyboard.md).
 */

const NAME = "infinitary-studio.tail1234.ts.net";

test("any device opens the address only while the switch is on, and only a one-use code gets a browser in", async () => {
  const helper = scratchDir("infinitary-any-device-helper-");
  const tls = collectorTlsFixture(helper, NAME);
  const anyDevicePort = await claimedPort();
  const launched = await launchApp({
    userDataDir: scratchDir("infinitary-any-device-"),
    withMockProvider: true,
    env: {
      INFINITARY_BROWSER_DOOR_PORT: String(await claimedPort()),
      INFINITARY_TAILSCALE_BIN: writeTailscaleStandIn(helper, {
        dnsName: NAME,
        certDomains: [NAME],
        certificate: { cert: tls.serverCert, key: tls.serverKey },
        listenMap: { "443": `127.0.0.1:${await claimedPort()}` },
        // Port 443 of the same name as the rest of the internet reaches it, heard here.
        funnelMap: { "443": `127.0.0.1:${anyDevicePort}` },
      }),
    },
  });
  let browser: Browser | undefined;
  try {
    const { page } = launched;
    await page.evaluate(() => window.infinitary.devices.rename("this", "Studio"));
    await page.evaluate(() => window.infinitary.devices.setTailscale(true));
    await openDevices(page);
    const add = page.locator('[data-device-add="browser"]');
    await add.scrollIntoViewIfNeeded();
    await pressKey(add, "Enter");
    const agree = page.locator('[data-browser-panel="agree"]');
    await pressKey(agree.getByRole("button", { name: m.devicesBrowserGetAddress() }), "Enter");
    const panel = page.locator('[data-browser-panel="address"]');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    const anyDevice = panel.getByRole("switch", { name: m.devicesBrowserAnyDevice() });
    await expect(anyDevice).toHaveAttribute("aria-checked", "false");
    await expect(panel).toContainText(m.devicesBrowserAnyDeviceSay());

    // A device outside the person's network: a Chromium whose network carries the name to that way in.
    const key = new X509Certificate(tls.serverCert).publicKey.export({
      type: "spki",
      format: "der",
    });
    browser = await chromium.launch({
      // On Linux Chromium reads the run's dead `all_proxy`; this one name goes past it.
      env: { ...chromiumTempEnv(), NO_PROXY: NAME, no_proxy: NAME },
      args: [
        `--host-resolver-rules=MAP ${NAME}:443 127.0.0.1:${anyDevicePort}`,
        `--ignore-certificate-errors-spki-list=${createHash("sha256").update(key).digest("base64")}`,
      ],
    });
    const stranger = await (await browser.newContext()).newPage();
    await expect(stranger.goto(`https://${NAME}/`)).rejects.toThrow("ERR_CONNECTION_REFUSED");

    await pressKey(anyDevice, "Space");
    await expect(page.locator('[data-any-device="open"]')).toBeVisible({ timeout: 20_000 });
    const internet = page.locator('[data-device-way="internet"]');
    await expect(internet).toContainText(`https://${NAME}`);
    await stranger.goto(`https://${NAME}/`);
    await expect(stranger.getByText(m.devicesBrowserPageNotPaired())).toBeVisible();

    const link = (await panel.locator("[data-browser-link]").textContent()) ?? "";
    const paired = await (await browser.newContext()).newPage();
    await paired.goto(link);
    const row = page.locator("[data-browser-row]");
    await expect(row).toContainText(m.devicesBrowserConnected(), { timeout: 30_000 });
    // The code is spent: the stranger who read it over a shoulder gets no further than before.
    await stranger.goto(link);
    await expect(stranger.getByText(m.devicesBrowserPageUsed())).toBeVisible();
    await expect(row).toHaveCount(1);

    // The panel ended with its link; the switch stands in the list, where it closes the way in.
    const kept = page.locator("[data-browsers-list]").getByRole("switch");
    await pressKey(kept, "Space");
    await expect(page.locator("[data-any-device]")).toHaveCount(0);
    await expect(row).not.toContainText(m.devicesBrowserConnected());
    await expect(internet).toContainText(m.settingsDevicesWaysInternetLine());
    await expect(stranger.goto(`https://${NAME}/`)).rejects.toThrow("ERR_CONNECTION_REFUSED");
  } finally {
    await browser?.close();
    await launched.close();
  }
});
