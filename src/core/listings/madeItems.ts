import type { MineItem, ShareItem } from "@shared/listingShare";
import { type Listing, sameLogin } from "@shared/listings";
import { newestListed } from "@shared/newestListed";
import type { ListedFacts } from "../plugins/listingFacts";
import type { TaskService } from "../tasks/taskService";
import type { ShareHost } from "./shareCommand";
import type { SharedCopyLink } from "./sharedCopyStore";
import { BRING_MARKER, shareMarker, TAKE_BACK_MARKER } from "./shareFromApp";

/**
 * Settings, Community's Mine as the home answers it (docs/listing-share.md,
 * "Mine"): each panel and runbook the person made, with how it stands in the
 * public list. This is the one owner of which listing is theirs.
 */

/** What says which listing an item was shared as (`sharedCopyStore.ts`); a null item is none of theirs here. */
export type ItemLink = Pick<
  SharedCopyLink,
  "listing" | "kind" | "item" | "repositoryId" | "author"
>;

const sameItem = (listing: Listing, item: ShareItem): boolean =>
  listing.kind === item.kind && listing.id === item.id;

/** A link names one repository's listing; another author's under the same id is not it. */
const linkNames = (link: ItemLink, listing: Listing): boolean =>
  listing.id === link.listing &&
  listing.kind === link.kind &&
  (link.repositoryId === null
    ? sameLogin(listing.author, link.author)
    : listing.repositoryId === link.repositoryId);

/**
 * The listing that is the person's own `item`: the one its link names, signed
 * in or not. Without a link, the one that carries the item's kind and id, by
 * `login`, their github.com sign-in, unless a link says it is another's.
 */
export function ownListing(
  listings: readonly Listing[],
  item: ShareItem,
  login: string | undefined,
  links: readonly ItemLink[],
): Listing | undefined {
  const link = links.find((one) => one.kind === item.kind && one.item === item.id);
  if (link) return listings.find((one) => linkNames(link, one));
  if (!login) return undefined;
  return listings.find(
    (one) =>
      sameItem(one, item) &&
      sameLogin(one.author, login) &&
      !links.some((other) => linkNames(other, one)),
  );
}

const WITHDRAWN = { author: "taken-back", harmful: "harmful", gone: "gone" } as const;

function standing(
  listings: readonly Listing[] | null,
  item: ShareItem,
  login: string | undefined,
  links: readonly ItemLink[],
  { of }: ListedFacts,
): Pick<MineItem, "stands" | "version" | "adds" | "listing"> {
  if (!listings) return { stands: "unread" };
  const own = ownListing(listings, item, login, links);
  if (own) {
    const { adds } = own.withdrawn ? {} : of(own);
    return {
      stands: own.withdrawn ? WITHDRAWN[own.withdrawn.reason] : "shared",
      version: newestListed(own).version,
      listing: own.id,
      ...(adds ? { adds } : {}),
    };
  }
  // With nobody signed in, a listing under the item's id may be theirs or another person's.
  const unsure = !login && listings.some((one) => sameItem(one, item));
  return { stands: unsure ? "signed-out" : "unshared" };
}

/** The item's open share task as its row tells it, or nothing while none of the `live` ones is its. */
function openShare(
  tasks: Pick<TaskService, "markersFinding" | "markersOf">,
  live: readonly string[],
  item: ShareItem,
): Pick<MineItem, "open" | "bringing"> {
  const [task] = tasks.markersFinding(live, { marker: shareMarker(item) }).keys();
  if (task === undefined) return {};
  const asked = tasks.markersOf(task);
  return {
    open: asked.includes(TAKE_BACK_MARKER) ? "take-back" : "share",
    ...(asked.includes(BRING_MARKER) ? { bringing: true } : {}),
  };
}

/** What the item's open share task was asked for, or undefined while none of the `live` ones is its. */
export function openShareOf(...asked: Parameters<typeof openShare>): MineItem["open"] {
  return openShare(...asked).open;
}

export async function madeItems(parts: {
  items: ShareHost["items"];
  login: ShareHost["login"];
  held: () => Promise<readonly Listing[] | null>;
  facts: () => Promise<ListedFacts>;
  tasks: Pick<TaskService, "listLive" | "markersFinding" | "markersOf">;
  links: () => readonly ItemLink[];
}): Promise<MineItem[]> {
  const { tasks } = parts;
  const [items, listings, facts] = await Promise.all([parts.items(), parts.held(), parts.facts()]);
  const login = parts.login();
  const links = parts.links();
  const live = tasks.listLive().map((task) => task.id);
  return items.map(({ kind, id, name }) => {
    const item = { kind, id };
    return {
      ...item,
      name,
      ...standing(listings, item, login, links, facts),
      ...openShare(tasks, live, item),
    };
  });
}
