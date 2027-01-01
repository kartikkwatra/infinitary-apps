import type { MineItem } from "@shared/listingShare";
import type { ListedAdds, Listing } from "@shared/listings";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { type ItemLink, madeItems } from "./madeItems";
import { BRING_MARKER, shareMarker, TAKE_BACK_MARKER } from "./shareFromApp";

/**
 * Settings, Community's Mine (the approved plan for tabs there): "a listing
 * counts as the person's only when its kind, id and author match their item
 * and their github.com sign-in".
 */

const CLOCK = { kind: "panel" as const, id: "tokyo-clock", name: "Tokyo", folder: "/panels/clock" };

const listing = (change: Partial<Listing> = {}): Listing => ({
  id: CLOCK.id,
  kind: CLOCK.kind,
  name: "Tokyo clock",
  description: "The time in Tokyo, beside your own.",
  author: "octo-cat",
  repository: "https://github.com/octo-cat/tokyo-clock",
  repositoryId: 123_456_789,
  license: "MIT",
  versions: [
    { version: "1.0.0", commit: "a".repeat(40), listedOn: "2026-12-20" },
    { version: "1.1.0", commit: "b".repeat(40), listedOn: "2026-12-24" },
  ],
  ...change,
});

function world() {
  const tasks = new TaskService({ db: freshDatabase() });
  const read = async (
    listings: Listing[] | null,
    login: string | undefined = "octo-cat",
    adds?: ListedAdds,
    links: ItemLink[] = [],
  ) => {
    const [made] = await madeItems({
      items: async () => [CLOCK],
      login: () => login,
      held: async () => listings,
      facts: async () => ({ adds: null, of: () => (adds ? { adds } : {}) }),
      tasks,
      links: () => links,
    });
    return made as MineItem;
  };
  return { tasks, read };
}

describe("What the person made, as it stands in the public list", () => {
  it("counts a listing as theirs only when its kind, id and author all match, in every case", async () => {
    const { read, tasks } = world();
    const logins = [undefined, "octo-cat", "OCTO-Cat", "sam-r", "octo"];
    const kinds = ["panel", "runbook"] as const;
    const ids = ["tokyo-clock", "tokyo-clock-2", "clock"];
    const authors = ["octo-cat", "Octo-Cat", "sam-r", "octo", "octo-cat2"];
    const withdrawals = [undefined, "author", "harmful", "gone"] as const;
    const cases = kinds.flatMap((kind) =>
      ids.flatMap((id) =>
        authors.flatMap((author) => withdrawals.map((reason) => ({ kind, id, author, reason }))),
      ),
    );
    // Each sign-in's own spellings, typed here so the check never lowers case as the code does.
    const spelled: Record<string, string[]> = {
      "octo-cat": ["octo-cat", "Octo-Cat"],
      "OCTO-Cat": ["octo-cat", "Octo-Cat"],
      "sam-r": ["sam-r"],
      octo: ["octo"],
    };
    const other = listing({ id: "added-clock", author: "octo-cat" });
    let theirs = 0;
    for (const login of logins)
      for (const { kind, id, author, reason } of cases) {
        const one = listing({
          kind,
          id,
          author,
          ...(reason ? { withdrawn: { reason } } : {}),
        });
        const own =
          kind === "panel" &&
          id === "tokyo-clock" &&
          login !== undefined &&
          spelled[login]?.includes(author) === true;
        if (own) theirs += 1;
        // Before and after a listing that is never the item's, since the list keeps no order for it.
        for (const listings of [
          [one, other],
          [other, one],
        ]) {
          const { version, stands } = await madeItems({
            items: async () => [CLOCK],
            login: () => login,
            held: async () => listings,
            facts: async () => ({ adds: null, of: () => ({}) }),
            tasks,
            links: () => [],
          }).then(([made]) => made as MineItem);
          const said = JSON.stringify({ login, kind, id, author, reason });
          expect(version, said).toBe(own ? "1.1.0" : undefined);
          const withdrawn = { author: "taken-back", harmful: "harmful", gone: "gone" } as const;
          const unknown = login === undefined && kind === "panel" && id === "tokyo-clock";
          expect(stands, said).toBe(
            own ? (reason ? withdrawn[reason] : "shared") : unknown ? "signed-out" : "unshared",
          );
        }
      }
    // Two spellings for either spelling of the first sign-in, one for each other, in four standings.
    expect(theirs).toBe(24);
    expect((await read(null)).stands).toBe("unread");
  });

  it("finds theirs beside another person's listing of the same id", async () => {
    const { read } = world();
    const theirs = listing({
      versions: [{ version: "3", commit: "c".repeat(40), listedOn: "2026-12-25" }],
    });
    const elses = listing({ author: "sam-r" });
    expect(await read([elses, theirs])).toMatchObject({ stands: "shared", version: "3" });
    expect(await read([elses])).toEqual({
      kind: "panel",
      id: "tokyo-clock",
      name: "Tokyo",
      stands: "unshared",
    });
  });

  // INF-19745's approved plan: "In Mine, each shared item shows its adds."
  it("shows the adds of a shared one alone", async () => {
    const { read } = world();
    const adds = { total: 1200, month: 140 };
    expect(await read([listing()], "octo-cat", adds)).toMatchObject({ stands: "shared", adds });
    const back = listing({ withdrawn: { reason: "author" } });
    expect(await read([back], "octo-cat", adds)).not.toHaveProperty("adds");
    expect(await read([listing()])).not.toHaveProperty("adds");
  });

  // The approved plan for linked copies: "leaves ownListing the one owner; it reads the record first, then the name".
  it("follows the item's saved link before its name, signed in or not", async () => {
    const { read } = world();
    const link: ItemLink = {
      listing: "octo-clock",
      kind: "panel",
      item: CLOCK.id,
      repositoryId: 123_456_789,
      author: "octo-cat",
    };
    const linked = listing({ id: "octo-clock" });
    const named = listing({ repositoryId: 5 });
    for (const login of ["octo-cat", undefined])
      expect(await read([named, linked], login, undefined, [link])).toMatchObject({
        stands: "shared",
        listing: "octo-clock",
      });
    // GitHub's number says whose it is, whatever the account is called now.
    const renamed = listing({ id: "octo-clock", author: "octo" });
    expect((await read([renamed], "octo", undefined, [link])).listing).toBe("octo-clock");
    const elses = listing({ id: "octo-clock", author: "sam-r", repositoryId: 6 });
    expect((await read([elses], "octo-cat", undefined, [link])).stands).toBe("unshared");
    // A listing linked to another item, or to none of them, is not this one's by name.
    for (const item of ["other-clock", null])
      expect(
        (await read([listing()], "octo-cat", undefined, [{ ...link, listing: CLOCK.id, item }]))
          .stands,
      ).toBe("unshared");
  });

  it("says what the item's open share task was asked for, until it closes", async () => {
    const { tasks, read } = world();
    seedTask(tasks, { id: "sharing", title: "Share Tokyo", status: "running" });
    tasks.replaceMarkers("sharing", [shareMarker(CLOCK)], "host");
    expect(await read([])).toMatchObject({ stands: "unshared", open: "share" });
    tasks.replaceMarkers("sharing", [shareMarker(CLOCK), TAKE_BACK_MARKER], "host");
    expect(await read([listing()])).toMatchObject({ stands: "shared", open: "take-back" });
    tasks.replaceMarkers("sharing", [shareMarker(CLOCK), BRING_MARKER], "host");
    // An app from before Bring it in knows only the two older words, so the new one stands beside them.
    expect(await read([listing()])).toMatchObject({ open: "share", bringing: true });
    tasks.close("sharing", { status: "dropped", reason: "discarded", actor: "captain" });
    expect(await read([listing()])).not.toHaveProperty("open");
    // Another item's share is not this one's.
    seedTask(tasks, { id: "other", title: "Share notes", status: "running" });
    tasks.replaceMarkers("other", [shareMarker({ kind: "runbook", id: CLOCK.id })], "host");
    expect(await read([listing()])).not.toHaveProperty("open");
  });
});
