/**
 * The names signed-in sites go by (docs/task-browser.md, "Signed-in sites"),
 * held apart from the list so the window reads a name as the core does.
 */

import { isLoopbackHost } from "./loopback";

/** How the store and a task's allowance key a site. */
export function signInSite(site: string): string {
  return site.trim().toLowerCase();
}

/** A name without the brackets an IPv6 address carries in a URL. */
export function bareSiteName(name: string): string {
  const lower = name.toLowerCase().replace(/^\./, "");
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

/** The name a site is served under (`aurora.example` for `aurora.example:8443`). */
export function siteHostname(site: string): string {
  try {
    return bareSiteName(new URL(`http://${site}`).hostname);
  } catch {
    return bareSiteName(site.replace(/:\d+$/, ""));
  }
}

/** A site's port as written (empty for a scheme's own), and whether the site is a page on this computer. */
export function portOf(site: string): { port: string; local: boolean } {
  const url = URL.parse(`http://${site}`);
  // `siteHostname` drops the brackets `isLoopbackHost` knows an IPv6 address by.
  return { port: url?.port ?? "", local: isLoopbackHost(url?.hostname ?? site) };
}

/**
 * The one rule on ports every match of a kept sign-in reads (docs/task-browser.md,
 * "Signed-in sites"): a local page is its own site at each port, since each port
 * is a program of its own; a public name is one site at every port.
 */
export function portsAgree(a: string, b: string): boolean {
  const one = portOf(a);
  const two = portOf(b);
  return one.port === two.port || !(one.local || two.local);
}

/**
 * Whether a name Return control's question showed covers the page at
 * `page`: the page's own site, or a name strictly above its host that
 * carries no port, as a cookie's domain never does, or on a local page the
 * page's own, so another port of the same host is never covered by the site
 * the question named.
 */
export function namesPage(shown: string, page: string): boolean {
  const name = signInSite(shown);
  const site = signInSite(page);
  if (name === site) return true;
  const shownAt = portOf(name);
  if (shownAt.local ? !portsAgree(name, site) : /:\d+$/.test(name)) return false;
  return siteHostname(site).endsWith(`.${siteHostname(name)}`);
}
