import type { MineItem } from "@shared/listingShare";
import { mineItemSchema } from "@shared/listingShare";
import { type CopiesView, copiesViewSchema, linkedItemSchema } from "@shared/sharedCopies";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// The approved plan ("the lines and buttons work ... in every window whichever computer it is on")
// and its review: a window reads these answers strictly, so a field newer than it empties its Mine.

const item: MineItem = {
  kind: "panel",
  id: "tokyo-clock",
  name: "Tokyo",
  stands: "shared",
  version: "1.0.0",
  adds: { total: 40, month: 10 },
  listing: "octo-clock",
  open: "share",
  bringing: true,
};
const copies: CopiesView = { items: [item], unmatched: [] };
const { adds, listing: _listing, bringing: _bringing, ...first } = item;
const { bringing: _alsoBringing, ...linked } = item;

/** Each answer as a view from before a change reads it: the same shape, strict, without what came later. */
const firstMine = z.array(
  z.strictObject(mineItemSchema.omit({ adds: true, listing: true, bringing: true }).shape),
);
const countedMine = z.array(
  z.strictObject(mineItemSchema.omit({ listing: true, bringing: true }).shape),
);
const linkedMine = z.array(z.strictObject(mineItemSchema.omit({ bringing: true }).shape));
const linkedCopies = z.strictObject({
  ...copiesViewSchema.shape,
  items: z.array(z.strictObject(linkedItemSchema.omit({ bringing: true }).shape)),
});

it("answers an older view Mine without the fields it cannot read, and a current one with them", async () => {
  const at = await home({
    dispatch: (async (channel: string) =>
      channel === "inf:settings:listings:mine" ? [item] : copies) as unknown as CoreDispatch,
  });
  const grant = await at.join();
  const beforeAdds = await connectClient(grant, { changes: [] });
  const beforeLinks = await connectClient(grant, { changes: ["community-adds"] });
  const beforeBringing = await connectClient(grant, {
    changes: ["community-adds", "linked-copies"],
  });
  const current = await connectClient(grant, {
    changes: ["community-adds", "linked-copies", "bring-shared-changes"],
  });
  // The phone apps read the answer loosely and list none of these changes (tests/phone-settings-pages.test.ts).
  const phone = await connectClient(grant, { changes: [], system: { system: "ios" } });
  try {
    expect(await phone.invoke("inf:settings:listings:mine", [])).toEqual([item]);
    expect(firstMine.parse(await beforeAdds.invoke("inf:settings:listings:mine", []))).toEqual([
      first,
    ]);
    expect(countedMine.parse(await beforeLinks.invoke("inf:settings:listings:mine", []))).toEqual([
      { ...first, adds },
    ]);
    expect(linkedMine.parse(await beforeBringing.invoke("inf:settings:listings:mine", []))).toEqual(
      [linked],
    );
    expect(
      linkedCopies.parse(await beforeBringing.invoke("inf:settings:listings:copies", [true])),
    ).toEqual({ items: [linked], unmatched: [] });
    expect(await current.invoke("inf:settings:listings:mine", [])).toEqual([item]);
    expect(await current.invoke("inf:settings:listings:copies", [true])).toEqual(copies);
  } finally {
    for (const client of [beforeAdds, beforeLinks, beforeBringing, current, phone])
      await client.close();
  }
});
