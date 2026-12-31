import * as m from "@shared/i18n/messages.generated";
import type { ListedAdds } from "@shared/listings";

/** How many times a shared item was added; the source says nothing exact below ten. */
export const addsWords = ({ total }: ListedAdds): string =>
  total === 0 ? m.communityAddsFew() : m.communityAddCount({ count: total });
