import type { AddedListing } from "@shared/addedItems";
import { sameLogin } from "@shared/listings";

/**
 * Which adds are counted (docs/sharing.md, "The add count"): the first add of
 * someone else's listed item, while Diagnostics lets a count leave. An update,
 * an item added by its address and the person's own item never are. The
 * installer asks once to word the card and once more when the add has
 * finished, so a switch turned off between the two is followed.
 */

/** The one way out for a count (`SharingService`). */
export type AddCounter = {
  countsAdds: () => boolean;
  countAdd: (id: string) => void;
};

/** An add as the installer knows it. */
export type CountableAdd = {
  listing: AddedListing | undefined;
  /** When a copy already here went in; none means this adds it. */
  installedAt: number | null | undefined;
};

export type CountedAdds = {
  /** Whether this add would be counted now. */
  counts: (add: CountableAdd) => boolean;
  /** The add its card said is counted has finished. */
  finished: (add: CountableAdd) => void;
};

export function addsCounted({
  counter,
  login,
}: {
  counter: AddCounter;
  /** The person's github.com sign-in, which says whose a listing is. */
  login: () => string | undefined;
}): CountedAdds {
  const counts = ({ listing, installedAt }: CountableAdd): boolean => {
    if (!listing || installedAt) return false;
    const me = login();
    return !(me && sameLogin(listing.author, me)) && counter.countsAdds();
  };
  return {
    counts,
    finished: (add) => {
      if (add.listing && counts(add)) counter.countAdd(add.listing.id);
    },
  };
}
