import { expect, test } from "vitest";
import { ServedDocuments } from "./servedDocuments";

// INF-21957, a bug in the page swap (docs/ui-plugins.md): a page mounted again
// after a stop stayed blank, its document ended before it could load.
test("a document served before an older commit's effect runs is not ended by it", () => {
  const ended: string[] = [];
  const served = new ServedDocuments((mountId) => ended.push(mountId));
  served.add("old");
  served.committed(["old"]);

  served.add("new");
  served.committed([]);
  expect(ended).toEqual(["old"]);

  served.committed(["new"]);
  served.committed([]);
  expect(ended).toEqual(["old", "new"]);
});
