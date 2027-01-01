import { expect, type Page } from "@playwright/test";
import { distantLink } from "../helpers/slowLink";
import { joinAsView } from "./joinView";
import { launchApp } from "./launch";

/**
 * Two apps on this Mac, each with its own data, as two of the captain's Macs:
 * the second controls the first mate on the first through a link the journey
 * holds, cuts and slows (docs/view.md, primitives/predicted-changes.md).
 */

/** The name of the computer the first mate lives on, as the other window says it. */
export const HOME_NAME = "Mac mini";
const HOME = { INFINITARY_DEVICE_NAME: HOME_NAME };
const VIEW = { INFINITARY_DEVICE_NAME: "MacBook Pro" };

export type LinkSpeed = { roundTripMs: number; loss?: number };

export const inReach = (page: Page) =>
  expect(page.locator("[data-remote-control]")).toHaveAttribute("data-freshness", "live", {
    timeout: 30_000,
  });

/**
 * How often the window's link came back after a drop. A short drop leaves the
 * window reading "live" throughout, though a press made before the link is back
 * is refused.
 */
export const timesBack = (page: Page) =>
  page.evaluate(async () => {
    const mac = await window.infinitary.devices.thisMac();
    return mac.role === "view" ? (mac.linkBack ?? 0) : 0;
  });

/** The first mate's app over `userDataDir`, already seeded, and a second that controls it. */
export async function twoComputers(
  userDataDir: string,
  link: LinkSpeed = { roundTripMs: 0 },
  env: Record<string, string> = {},
) {
  const start = () => launchApp({ userDataDir, withMockProvider: true, env: { ...env, ...HOME } });
  const home = await start();
  let between: Awaited<ReturnType<typeof distantLink>> | undefined;
  try {
    const view = await joinAsView(home, VIEW, async (at) => {
      between = await distantLink(at, link);
      return between.at;
    });
    const through = between as unknown as Awaited<ReturnType<typeof distantLink>>;
    const two = {
      home,
      view,
      page: view.page,
      link: through,
      /** The first mate's computer goes, so no address of its answers, while `during` runs. */
      without: async (during: () => Promise<void>) => {
        await two.home.close();
        await during();
        two.home = await start();
      },
      close: async () => {
        through.release();
        await view.close();
        await through.close();
        await two.home.close();
      },
    };
    return two;
  } catch (error) {
    await between?.close();
    await home.close();
    throw error;
  }
}
