import {
  LISTED_ORDERS,
  type ListedAddAnswer,
  type ListedAsk,
  type ListedFound,
  type ListedLook,
  type ListedPictureAnswer,
  type ListedPictureAsk,
  type ListedRow,
  type Listing,
  type ListingsView,
  sameLogin,
} from "@shared/listings";
import type { ManagedPolicy } from "@shared/managedPolicy";
import { type ItemLink, ownListing } from "../listings/madeItems";
import type { ShareHost } from "../listings/shareCommand";
import { gitSourceOf, judgeSource, limitsSources } from "./installSources";
import type { ListedFacts, ListingFacts } from "./listingFacts";
import type { ListingIndex } from "./listingIndex";
import type { ListingNotes } from "./listingNotes";
import type { ListingPictures } from "./listingPictures";
import { listedHistory, listedRow, moreBy, searchListed } from "./listingSearch";
import type { PluginInstaller } from "./pluginInstaller";
import type { PluginRecords } from "./pluginRecords";

/**
 * Settings, Community's lists as the home answers them
 * (docs/personal-panels.md, "In Community"): the public list with what this
 * home knows of each listing, a look at one and its Add. The installer owns
 * every fetch and add, so a press here and asking the first mate are one path.
 */
export type CommunityLists = {
  /** The whole list, as windows and phones from before `find` read it. */
  view: (fresh: boolean) => Promise<ListingsView>;
  /** A page of what a question finds, each row with how it stands here. */
  find: (ask: ListedAsk) => Promise<ListedFound>;
  /** The listings as last read, asking for nothing, or null when none ever were. */
  held: () => Promise<readonly Listing[] | null>;
  look: (id: string) => Promise<ListedLook>;
  /** A listed panel's picture, or null for one its listing does not record or whose bytes do not match. */
  picture: (ask: ListedPictureAsk) => Promise<ListedPictureAnswer>;
  add: (id: string) => Promise<ListedAddAnswer>;
  /** What the registry says of its items beside the list, as last read. */
  facts: () => Promise<ListedFacts>;
};

export function communityLists({
  listings,
  facts,
  pictures,
  notes,
  installer,
  records,
  made,
  policy,
}: {
  listings: Pick<ListingIndex, "view" | "keptView" | "held">;
  facts: Pick<ListingFacts, "refresh" | "held">;
  pictures: Pick<ListingPictures, "refresh" | "recorded" | "read">;
  notes: Pick<ListingNotes, "changes">;
  installer: Pick<PluginInstaller, "addListed" | "lookListed" | "holdsListed">;
  records: Pick<PluginRecords, "view">;
  /** The captain's own items and github.com sign-in, which say whose a listing is. */
  made: Pick<ShareHost, "items" | "login"> & { links: () => readonly ItemLink[] };
  policy?: () => ManagedPolicy;
}): CommunityLists {
  /** The address as listed: an add also judges where the person's git settings send it. */
  const blocks = (): ((listing: Listing) => boolean) => {
    const limits = policy?.();
    if (!limits || !limitsSources(limits)) return () => false;
    return (one) => !judgeSource(limits, [gitSourceOf(one.repository)]).allowed;
  };
  const rowsOf = async (
    listings: readonly Listing[],
    { of }: ListedFacts,
  ): Promise<ListedRow[]> => {
    const blocked = blocks();
    const login = made.login();
    // Their folders are read from disk, so only for a row that could be one of them.
    const links = made.links();
    const mayOwn = listings.some(
      (one) =>
        (login !== undefined && sameLogin(one.author, login)) ||
        links.some(({ listing }) => listing === one.id),
    );
    const items = mayOwn ? await made.items() : [];
    const recorded = await pictures.recorded();
    return listings.map((listing) => {
      const shots = blocked(listing) ? [] : recorded(listing);
      const added = installer.holdsListed(listing);
      const update = added ? records.view(listing.id)?.update : undefined;
      return {
        ...listedRow(listing),
        ...of(listing),
        ...(added ? { added: true } : {}),
        ...(update === undefined ? {} : { update }),
        ...(shots.length > 0
          ? {
              pictures: shots.map(({ theme, sha256, width, height }) => ({
                theme,
                sha256,
                width,
                height,
              })),
            }
          : {}),
        ...(blocked(listing) ? { blocked: true } : {}),
        ...(items.some((item) => ownListing([listing], item, login, links)) ? { mine: true } : {}),
      };
    });
  };
  return {
    async view(fresh) {
      const view = await listings.view(fresh);
      const ids = (rows: ListingsView["listings"]) => rows.map((one) => one.id);
      return {
        ...view,
        added: ids(view.listings.filter((one) => installer.holdsListed(one))),
        blocked: ids(view.listings.filter(blocks())),
      };
    },
    async find({ read, ...ask }) {
      const [{ state, readAt, listings: all }] = await Promise.all([
        read === undefined ? listings.keptView() : listings.view(read === "newest"),
        read === undefined ? undefined : facts.refresh(read === "newest" ? "now" : "daily"),
        // A window opening Find, which draws them; the first mate's daily read shows none.
        read === "newest" ? pictures.refresh() : undefined,
      ]);
      const known = await facts.held();
      const { listings: page, ...found } = searchListed(all, ask, known.adds);
      return {
        ...{ state, readAt, ...found },
        orders: LISTED_ORDERS.filter((order) => order !== "added" || known.adds !== null),
        rows: await rowsOf(page, known),
      };
    },
    held: () => listings.held(),
    async look(id) {
      const look = await installer.lookListed(id);
      // Read after the look, which asked for the list again.
      const all = (await listings.held()) ?? [];
      const listing = all.find((one) => one.id === id);
      if (!listing) return look;
      const [[row, ...more], changes] = await Promise.all([
        facts.held().then((known) => rowsOf([listing, ...moreBy(all, listing)], known)),
        // A place the organization does not allow is never reached, to look or to add.
        blocks()(listing) ? undefined : notes.changes(listing),
      ]);
      return row ? { ...look, about: { row, more, ...listedHistory(listing, changes) } } : look;
    },
    async picture({ id, sha256 }) {
      const listing = (await listings.held())?.find((one) => one.id === id);
      // A place the organization does not allow is never reached, to look or to add.
      if (!listing || blocks()(listing)) return { png: null };
      return { png: (await pictures.read(listing, sha256))?.toString("base64") ?? null };
    },
    add: (id) => installer.addListed(id),
    facts: () => facts.held(),
  };
}
