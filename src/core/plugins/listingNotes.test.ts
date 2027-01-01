import { expect, it, vi } from "vitest";
import { listed } from "../../../tests/helpers/listedAdds";
import { ListingNotes } from "./listingNotes";

// INF-21958's approved plan: "The note goes in CHANGES.md beside the files, shown on the item's page
// and on the Update row". The file is an author's, so nothing about it may stop the page or the row.

const clock = listed("panel", "tokyo-clock", [
  ["1.0.0", "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d"],
]);

it("reads as no note whatever GitHub answers, and asks again only when it could not answer", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const answers: (Response | Error)[] = [
    new TypeError("fetch failed"),
    new Response("", { status: 503 }),
    new Response("x".repeat(256 * 1024 + 1)),
    new Response("## 1.0.0\n\nThe first.\n"),
  ];
  let asked = 0;
  const notes = new ListingNotes({
    filesUrl: "https://files.test/",
    fetchImpl: async () => {
      const answer = answers[asked++];
      if (!answer || answer instanceof Error) throw answer ?? new Error("asked once too often");
      return answer;
    },
  });
  for (let at = 0; at < 3; at++) expect(await notes.changes(clock)).toBeUndefined();
  expect(await notes.changes(clock)).toBe("## 1.0.0\n\nThe first.\n");
  expect(await notes.changes(clock)).toBe("## 1.0.0\n\nThe first.\n");
  expect(asked).toBe(4);
  expect(warned).toHaveBeenCalledTimes(3);
});
