/**
 * What a site stored inside other sites' pages, in the kept profile of an
 * installed Chrome or Edge (docs/task-browser.md, "Installed browser
 * engines"). Chrome keeps it apart for each site whose page it was in, and
 * `Storage.clearDataForOrigin` clears only what the site kept on its own
 * pages. Chrome clears the rest one such site at a time and never lists
 * them, so the caller says which sites' pages the profile showed.
 */

/** What Chrome keeps apart so. Its word `all` clears the same and takes far longer: 4.8 s against 0.2 s for a thousand keys. */
const KINDS = "local_storage,indexeddb,cache_storage,service_workers,file_systems,storage_buckets";

/**
 * Each site a page of `origins` may be of: Chrome names a site by the
 * registrable name of its host, with no port. Which part of a host that is
 * only a list of suffixes tells, so every part is named.
 */
function siteCandidates(origins: readonly string[]): string[] {
  const sites = new Set<string>();
  for (const origin of origins) {
    if (!URL.canParse(origin)) continue;
    const { protocol, hostname } = new URL(origin);
    const labels = hostname.split(".");
    for (const at of labels.keys()) sites.add(`${protocol}//${labels.slice(at).join(".")}`);
  }
  return [...sites];
}

/**
 * Clear what `origin` stored inside the pages of `shownIn`, and inside its
 * own pages within another site's frame. `send` reaches a page's session:
 * Chrome answers the browser's own with an internal error.
 */
export async function clearEmbeddedStorage(
  send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  origin: string,
  shownIn: readonly string[],
): Promise<void> {
  // The written form of Chrome's storage keys, which its command takes: `^0` before the page's site.
  const clear = (key: string): Promise<unknown> =>
    send("Storage.clearDataForStorageKey", {
      storageKey: `${new URL(origin).origin}/^${key}`,
      storageTypes: KINDS,
    });
  // Chrome refuses a key whose part of a host is no site's name, at no cost.
  await Promise.all(siteCandidates(shownIn).map((site) => clear(`0${site}`).catch(() => {})));
  // `^31` is the site's own page inside another's frame. Chrome always takes
  // this one, so its refusal says that none of the above were cleared either.
  await clear("31");
}
