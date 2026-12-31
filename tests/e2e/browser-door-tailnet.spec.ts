import { createHash, X509Certificate } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium, expect, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { chromiumTempEnv } from "../helpers/browserChromiumTemp";
import { claimedPort } from "../helpers/claimedPort";
import { collectorTlsFixture } from "../helpers/collectorTlsFixture";
import { scratchDir } from "../helpers/scratchDirs";
import { writeTailscaleStandIn } from "../helpers/tailscaleStandIn";
import { openDevices } from "./deviceFixtures";
import { launchApp } from "./launch";
import { recordOpened } from "./openedPages";
import { readSavedData } from "./savedData";
import { shownCard, shownEntry } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * The browser door at the built-in Tailscale device (docs/browser-door.md),
 * from the approved plan for opening the first mate in a browser and the
 * person's ask to be just given an address: with no Tailscale here, Control
 * from a web browser says that anyone can find the device's name beside its
 * one press, Sign in to Tailscale, opens Tailscale's own pages to sign in and
 * to allow secure addresses, counts nothing down on the way, and then gives a
 * link with its code at `https://infinitary-<computer>.<network>.ts.net` with
 * no port; a browser on another Tailscale device opens it, pairs and answers a
 * card, and its row names that device. Settings is driven by keys (docs/keyboard.md).
 */

const NAME = "infinitary-studio.tail1234.ts.net";
const SIGN_IN = "https://login.tailscale.com/a/standin-auth";
const ALLOW = "https://login.tailscale.com/f/serve?node=nStandIn";
const CARD = "Pick the berth for Monday";

test("signing in to Tailscale leads to an address a browser on another Tailscale device pairs at and answers a card", async () => {
  const userDataDir = scratchDir("infinitary-browser-door-tailnet-");
  const db = openDatabase(userDataDir);
  new CardStore(db).upsert({
    id: "monday-berth",
    title: CARD,
    author: "firstmate",
    meta: "firstmate",
    priority: 50,
    body: "<p>Berth 4 is free all day; berth 7 frees up at noon.</p>",
    status: "ready",
    createdAt: Date.now(),
    actions: [
      { id: "four", label: "Take berth 4", default: true },
      { id: "seven", label: "Wait for berth 7" },
    ],
  });
  db.close();
  const helper = scratchDir("infinitary-tailnet-helper-");
  const tls = collectorTlsFixture(helper, NAME);
  const devicePort = await claimedPort();
  const signedIn = join(helper, "signed-in");
  const started = join(helper, "started");
  const allowed = join(helper, "addresses-allowed");
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: {
      INFINITARY_BROWSER_DOOR_PORT: String(await claimedPort()),
      INFINITARY_TAILSCALE_BIN: writeTailscaleStandIn(helper, {
        initialState: "NeedsLogin",
        authUrl: SIGN_IN,
        signInTriggerFile: signedIn,
        startedTriggerFile: started,
        // A network that never allowed secure addresses, as a new one does not.
        httpsEnabled: false,
        permissionPage: ALLOW,
        httpsTriggerFile: allowed,
        dnsName: NAME,
        certDomains: [NAME],
        certificate: { cert: tls.serverCert, key: tls.serverKey },
        // The device's port 443 on the Tailscale network, heard here.
        listenMap: { "443": `127.0.0.1:${devicePort}` },
        caller: {
          nodeName: "alex-ipad",
          dnsName: "alex-ipad.tail1234.ts.net",
          loginName: "alex@example.com",
          tailscaleIP: "100.64.0.99",
        },
      }),
    },
  });
  let browser: Browser | undefined;
  try {
    const { page } = launched;
    const opened = await recordOpened(launched.app);
    // The name this computer shows, which its Tailscale device takes.
    await page.evaluate(() => window.infinitary.devices.rename("this", "Studio"));
    await openDevices(page);

    const add = page.locator('[data-device-add="browser"]');
    await add.scrollIntoViewIfNeeded();
    await pressKey(add, "Enter");
    const panel = page.locator("[data-browser-panel]");
    const at = (step: string) => page.locator(`[data-browser-panel="${step}"]`);
    // Neither a clock nor Stop it, which come only with an address.
    const nothingStarted = async () => {
      await expect(panel.locator("[data-web-address-left], [data-browser-link]")).toHaveCount(0);
      await expect(panel.getByRole("button", { name: m.settingsDevicesStopIt() })).toHaveCount(0);
    };
    await expect(at("sign-in").locator("[data-browser-public-name]")).toHaveText(
      m.devicesBrowserPublicStart({ name: "infinitary-studio" }),
    );
    await nothingStarted();
    const signIn = panel.getByRole("button", { name: m.settingsDevicesTailscaleSignIn() });
    await expect(signIn).toBeFocused();
    await pressKey(signIn, "Enter");
    await expect(at("signing-in")).toBeVisible({ timeout: 20_000 });
    await expect.poll(opened).toEqual([SIGN_IN]);
    await nothingStarted();

    // Signed in, Tailscale starts before it runs: the panel no longer waits for a page.
    writeFileSync(signedIn, "");
    await expect(at("making")).toBeVisible({ timeout: 20_000 });
    await nothingStarted();
    writeFileSync(started, "");
    await expect(at("allow")).toBeVisible({ timeout: 20_000 });
    await nothingStarted();
    await pressKey(panel.getByRole("button", { name: m.devicesBrowserOpenTailscale() }), "Enter");
    await expect.poll(opened).toEqual([SIGN_IN, ALLOW]);

    // The rest needs no press: the name is the one the person was told as they signed in.
    writeFileSync(allowed, "");
    await expect(at("address")).toBeVisible({ timeout: 30_000 });
    await expect(panel.locator("[data-phone-code]")).toBeVisible();
    const link = panel.locator("[data-browser-link]");
    await expect(link).toHaveText(
      /^https:\/\/infinitary-studio\.tail1234\.ts\.net\/pair#[A-Za-z0-9_-]{43}$/,
    );

    // The other device: a Chromium whose network carries the name to the device's port, as
    // Tailscale does, and which trusts this one certificate as browsers trust Let's Encrypt's.
    const key = new X509Certificate(tls.serverCert).publicKey.export({
      type: "spki",
      format: "der",
    });
    browser = await chromium.launch({
      // On Linux Chromium reads the run's dead `all_proxy`; this one name goes past it.
      env: { ...chromiumTempEnv(), NO_PROXY: NAME, no_proxy: NAME },
      args: [
        `--host-resolver-rules=MAP ${NAME}:443 127.0.0.1:${devicePort}`,
        `--ignore-certificate-errors-spki-list=${createHash("sha256").update(key).digest("base64")}`,
      ],
    });
    const tab = await browser.newPage();
    await tab.goto((await link.textContent()) ?? "");
    await expect(shownCard(tab, CARD)).toBeVisible({ timeout: 30_000 });
    expect(new URL(tab.url()).origin).toBe(`https://${NAME}`);
    const row = page.locator("[data-browser-row]");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(m.devicesBrowserConnectedTailscale({ name: "alex-ipad" }));

    await shownEntry(tab).getByRole("button", { name: "Take berth 4", exact: true }).click();
    await expect
      .poll(() =>
        readSavedData(userDataDir, (saved) =>
          saved.prepare("SELECT chosen_action FROM cards WHERE id = ?").get("monday-berth"),
        ),
      )
      .toEqual({ chosen_action: "four" });
  } finally {
    await browser?.close();
    await launched.close();
  }
});
