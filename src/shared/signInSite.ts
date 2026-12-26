/**
 * The names signed-in sites go by (docs/task-browser.md, "Signed-in sites"),
 * held apart from the list so the window reads a name as the core does.
 */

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

/**
 * Whether a name Return control's question showed covers the page at
 * `page`: the page's own site, or a name strictly above its host that
 * carries no port, as a cookie's domain never does, so another port of the
 * same host is never covered by the site the question named.
 */
export function namesPage(shown: string, page: string): boolean {
  const name = signInSite(shown);
  const site = signInSite(page);
  return (
    name === site || (!/:\d+$/.test(name) && siteHostname(site).endsWith(`.${siteHostname(name)}`))
  );
}
