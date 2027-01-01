import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { listed, NOW } from "../../../tests/helpers/listedAdds";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ListingFacts } from "./listingFacts";

// INF-19745's approved plan: adds and contents are "read from GitHub beside the list", "a missing
// file" shows the lists without them, below ten "the count says Fewer than 10 adds", and a runbook's
// contents are of the version the list names. The two files' shapes are the registry's own
// (scripts/registry).

const COMMIT = "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d";
const notes = listed("runbook", "standup-notes", [["1.0.0", COMMIT]]);
const clock = listed("panel", "tokyo-clock", [["1.0.0", COMMIT]]);
const ADDS = {
  version: 1,
  through: "2026-12-25",
  items: [{ id: "standup-notes", total: 1200, month: 140 }],
};
const DETAILS = {
  version: 1,
  items: [{ id: "standup-notes", commit: COMMIT, skills: 3, cardParts: 1, panels: 0 }],
};

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

async function registry() {
  const files: Record<string, unknown> = { "adds.json": ADDS, "details.json": DETAILS };
  const asked: string[] = [];
  const at = { now: NOW };
  const server = createServer((request, response) => {
    const { host: _host, ...headers } = request.headers;
    asked.push(`${request.method} ${request.url} ${headers["user-agent"]}`);
    const file = files[request.url?.replace("/registry/", "") ?? ""];
    if (file === undefined) response.writeHead(404).end();
    else response.end(typeof file === "string" ? file : JSON.stringify(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => server.close());
  const listUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/registry/index.json`;
  const dir = scratchDir("infinitary-listing-facts-");
  const open = () => new ListingFacts({ dir, listUrl, now: () => at.now });
  return { files, asked, at, open };
}

describe("what the registry says beside its list", () => {
  it("is read from the two files beside the list, once a day or when asked now, and kept through a start with no answer", async () => {
    const { files, asked, at, open } = await registry();
    const facts = open();
    expect((await facts.held()).of(notes)).toEqual({});
    await facts.refresh("daily");
    await facts.refresh("daily");
    expect(asked.sort()).toEqual([
      "GET /registry/adds.json infinitary",
      "GET /registry/details.json infinitary",
    ]);
    const said = {
      adds: { total: 1200, month: 140 },
      holds: { skills: 3, cardParts: 1, panels: 0 },
    };
    expect((await facts.held()).of(notes)).toEqual(said);
    await facts.refresh("now");
    expect(asked).toHaveLength(4);
    delete files["adds.json"];
    delete files["details.json"];
    at.now += 24 * 60 * 60 * 1000;
    const later = open();
    await later.refresh("daily");
    expect(asked).toHaveLength(6);
    expect((await later.held()).of(notes)).toEqual(said);
  });

  it("says nothing of adds when their file never came, and nothing of contents from another commit", async () => {
    const { files, open } = await registry();
    delete files["adds.json"];
    const facts = open();
    await facts.refresh("now");
    const held = await facts.held();
    expect(held.adds).toBeNull();
    expect(held.of(notes)).toEqual({ holds: { skills: 3, cardParts: 1, panels: 0 } });
    const newer = listed("runbook", "standup-notes", [
      ["1.0.0", COMMIT],
      ["1.1.0", "b".repeat(40)],
    ]);
    expect(held.of(newer)).toEqual({});
  });

  it("reads an item the totals leave out as under ten, and a line it cannot read hides no other", async () => {
    const { files, open } = await registry();
    files["adds.json"] = {
      ...ADDS,
      items: [{ id: "tokyo-clock", total: "many", month: 0 }, null, ...ADDS.items],
    };
    files["details.json"] = "<html>";
    const facts = open();
    await facts.refresh("now");
    const held = await facts.held();
    expect(held.of(clock)).toEqual({ adds: { total: 0, month: 0 } });
    expect(held.of(notes)).toEqual({ adds: { total: 1200, month: 140 } });
    files["adds.json"] = { version: 2, items: [] };
    await facts.refresh("now");
    expect((await facts.held()).of(notes)).toEqual({ adds: { total: 1200, month: 140 } });
  });
});
