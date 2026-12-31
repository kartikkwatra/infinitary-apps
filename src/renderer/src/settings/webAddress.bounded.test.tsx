import type { BrowserTailscale } from "@shared/browsers";
import * as m from "@shared/i18n/messages.generated";
import type { TailscaleStatus } from "@shared/tailscale";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WebAddressPanel } from "./WebAddressPanel";
import {
  type WebAddressFacts,
  type WebAddressPresses,
  webAddressDoes,
  webAddressStep,
} from "./webAddress";

/**
 * Three rules of Control from a web browser (docs/browser-door.md, "The steps to
 * an address"):
 *
 * - from the person's report of a panel that counted down with nothing to use:
 *   the time left and Stop it show exactly while an address a browser can open
 *   shows;
 * - from the approved plan for opening the first mate in a browser: a name goes
 *   into public lists only after a press beside a line that says so and names it;
 * - from the same report, read by the careful review for each step: the panel
 *   speaks of Tailscale's sign-in page only after the person pressed Sign in to
 *   Tailscale, and only while Tailscale still waits for them there.
 *
 * A bounded check: every combination of what the first mate's computer can
 * answer and what the person can have pressed, over the values below, through
 * the steps and the panel Settings draws.
 */

const DEVICE = "infinitary-studio";
const NETWORK = "tail4f2a9c.ts.net";
const CODE = "q3v8Jm0xV2kT9eYbW4nR7aLp1sDf6gHc5zXu0iOyEw8";
const NOW = Date.parse("2026-12-29T20:00:00Z");

/** Each name Tailscale can give, and whether it is the device name the person was told. */
const NAMES: readonly { first: string; told: boolean }[] = [
  { first: DEVICE, told: true },
  // Another device on the network has the name already, so Tailscale adds a number.
  { first: `${DEVICE}-1`, told: true },
  { first: `${DEVICE}-12`, told: true },
  { first: `${DEVICE}-macbook`, told: false },
  { first: `${DEVICE}-mac-2`, told: false },
  { first: `${DEVICE}2`, told: false },
  { first: "infinitary", told: false },
  { first: "sams-mac-mini", told: false },
];
const fullName = (first: string) => `${first}.${NETWORK}`;

const READINGS: readonly BrowserTailscale[] = [
  { state: "none" },
  { state: "no-certificates" },
  ...NAMES.flatMap(({ first }) =>
    (["ask", "fetching", "ready", "failed"] as const).map((state) => ({
      state,
      name: fullName(first),
    })),
  ),
];

const DEVICES: readonly WebAddressFacts["device"][] = [
  null,
  ...[true, false].flatMap((enabled) =>
    [true, false].flatMap((available) =>
      (["off", "starting", "needs-login", "running", "error"] as const).flatMap((state) =>
        [undefined, "https://login.tailscale.com/a/1b2c3d4e5f60"].flatMap((authUrl) =>
          [undefined, "no route to host"].map(
            (error): Pick<TailscaleStatus, "enabled" | "available" | "state"> => ({
              enabled,
              available,
              state,
              ...(authUrl && { authUrl }),
              ...(error && { error }),
            }),
          ),
        ),
      ),
    ),
  ),
];

const here = `http://localhost:47624/pair#${CODE}`;
/** What a link carries: nothing, this computer alone, an address at a name, or one at a name of before. */
const linksFor = (reading: BrowserTailscale) => {
  const now = "name" in reading ? reading.name : fullName(DEVICE);
  return [
    {},
    { here },
    { here, tailscale: `https://${now}/pair#${CODE}` },
    { tailscale: `https://${now}:47624/pair#${CODE}` },
    { here, tailscale: `https://harbour.${NETWORK}/pair#${CODE}` },
  ];
};

/** Presses the panel can hold: each comes with the name shown beside it. */
const PRESSES: readonly WebAddressPresses[] = [
  { signIn: "no", agreed: null },
  // The device's name was still unread, so the line could not say it.
  { signIn: "asked", agreed: null },
  { signIn: "opened", agreed: null },
  { signIn: "asked", agreed: DEVICE },
  { signIn: "opened", agreed: DEVICE },
];

function* cases(): Generator<{ facts: WebAddressFacts; presses: WebAddressPresses }> {
  for (const tailscale of READINGS)
    for (const device of DEVICES)
      for (const link of linksFor(tailscale))
        for (const left of [10 * 60_000, 1, 0, -1_000])
          for (const held of [false, true])
            for (const presses of PRESSES)
              yield {
                facts: {
                  tailscale,
                  device,
                  invite: { ...link, expiresAt: NOW + left },
                  heldAt: held && "name" in tailscale ? tailscale.name : null,
                  now: NOW,
                },
                presses,
              };
}

const COUNT = (2 + 8 * 4) * (1 + 2 * 2 * 5 * 2 * 2) * 5 * 4 * 2 * 5;

const drawn = (facts: WebAddressFacts, presses: WebAddressPresses, device: string | null) =>
  renderToStaticMarkup(
    <WebAddressPanel
      step={webAddressStep(facts, presses)}
      now={facts.now}
      device={device}
      here={{ link: facts.invite.here ?? null }}
      account={undefined}
      firewall={undefined}
      pageOpened={false}
      renewing={false}
      anyDevice={null}
      onGo={() => {}}
      onOpenHere={() => {}}
      onAgain={() => {}}
      onStop={() => {}}
      onLeave={() => null}
    />,
  );

describe("Control from a web browser's steps", () => {
  it("counts down and offers Stop it exactly while an address a browser can open shows", () => {
    // The panel draws its step and the time alone, so each step is drawn once and every case is
    // held to its own drawing.
    const panels = new Map<string, { address: string | null; clock: boolean; stop: boolean }>();
    let checked = 0;
    let addresses = 0;
    for (const { facts, presses } of cases()) {
      const step = JSON.stringify([webAddressStep(facts, presses), facts.invite.here]);
      let panel = panels.get(step);
      if (!panel) {
        const html = drawn(facts, presses, DEVICE);
        panel = {
          address: /data-browser-link="">([^<]+)</.exec(html)?.[1] ?? null,
          clock: html.includes("data-web-address-left"),
          stop: html.includes(`>${m.settingsDevicesStopIt()}<`),
        };
        // The code shows the address, never without it.
        expect(html.includes("data-phone-code"), step).toBe(panel.address !== null);
        panels.set(step, panel);
      }
      const { tailscale, invite } = facts;
      // A browser opens it: the name Tailscale serves now, on a link with time left.
      const opens =
        tailscale.state === "ready" &&
        invite.tailscale !== undefined &&
        invite.tailscale.startsWith(`https://${tailscale.name}`) &&
        invite.expiresAt > NOW;
      if (opens) addresses += 1;
      if (
        panel.address !== (opens ? invite.tailscale : null) ||
        panel.clock !== opens ||
        panel.stop !== opens
      )
        expect.fail(`${JSON.stringify({ facts, presses })} drew ${JSON.stringify(panel)}`);
      checked += 1;
    }
    expect(checked).toBe(COUNT);
    // Eight ready names, two links that name each, two ends still ahead, the rest as they come.
    expect(addresses).toBe(8 * 81 * 2 * 2 * 2 * 5);
  });

  it("speaks of the sign-in page only once pressed and while Tailscale waits for it", () => {
    const panels = new Map<string, "coming" | "opened" | null>();
    const said = { coming: 0, opened: 0 };
    let checked = 0;
    for (const { facts, presses } of cases()) {
      const step = JSON.stringify([webAddressStep(facts, presses), facts.invite.here]);
      let panel = panels.get(step);
      if (panel === undefined) {
        const html = drawn(facts, presses, DEVICE);
        const says = (line: string) => html.includes(line.replaceAll("'", "&#x27;"));
        panel = says(m.devicesBrowserStepOpening())
          ? "coming"
          : says(m.devicesBrowserStepSigningIn())
            ? "opened"
            : null;
        panels.set(step, panel);
      }
      const { device, tailscale } = facts;
      const waits =
        tailscale.state === "none" && device?.enabled === true && device.state === "needs-login";
      // Without its address, a page that could not be asked for is not on its way.
      const comes = device?.authUrl !== undefined || device?.error === undefined;
      const expected =
        waits && presses.signIn === "asked" && comes
          ? "coming"
          : waits && presses.signIn === "opened" && device?.authUrl
            ? "opened"
            : null;
      if (panel !== expected)
        expect.fail(`${JSON.stringify({ facts, presses })} spoke of a page ${panel}`);
      if (panel) said[panel] += 1;
      checked += 1;
    }
    expect(checked).toBe(COUNT);
    // Here or not, over each link, end and held name; two presses each: three of the four answers
    // with a page or no error, and the two with a page.
    const each = 2 * 5 * 4 * 2 * 2;
    expect(said).toEqual({ coming: 3 * each, opened: 2 * each });
  });

  it("puts a name in public lists only after a press beside a line that names it", () => {
    let checked = 0;
    let asked = 0;
    for (const { facts, presses } of cases()) {
      const does = webAddressDoes(facts, presses);
      const { tailscale } = facts;
      const told = NAMES.some(
        (name) => name.told && tailscale.state === "ask" && tailscale.name === fullName(name.first),
      );
      const wants = told && presses.agreed === DEVICE ? tailscale : null;
      const certificateFor = does && "certificateFor" in does ? does.certificateFor : null;
      if (certificateFor !== (wants && "name" in wants ? wants.name : null))
        expect.fail(`${JSON.stringify({ facts, presses })} asked for ${certificateFor}`);
      if (certificateFor) asked += 1;
      checked += 1;
    }
    expect(checked).toBe(COUNT);
    // Three names the person was told, with the two presses that told them.
    expect(asked).toBe(3 * 81 * 5 * 4 * 2 * 2);

    // The two presses that can lead there, each drawn with the name and the line beside it.
    const link = { here, expiresAt: NOW + 10 * 60_000 };
    const at = { device: null, invite: link, heldAt: null, now: NOW };
    const nobody: WebAddressPresses = { signIn: "no", agreed: null };
    const signIn = drawn({ ...at, tailscale: { state: "none" } }, nobody, DEVICE);
    expect(signIn).toContain(m.settingsDevicesTailscaleSignIn());
    expect(signIn).toContain(
      m.devicesBrowserPublicStart({ name: DEVICE }).replaceAll("'", "&#x27;"),
    );
    for (const { first } of NAMES) {
      const agree = drawn(
        { ...at, tailscale: { state: "ask", name: fullName(first) } },
        nobody,
        null,
      );
      expect(agree).toContain(m.devicesBrowserGetAddress());
      expect(agree).toContain(m.devicesBrowserStepAgree({ name: fullName(first) }));
      expect(agree).toContain(m.devicesBrowserPublicName());
    }
  });
});
