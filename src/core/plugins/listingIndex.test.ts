import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listed, NOW } from "../../../tests/helpers/listedAdds";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { LISTINGS_REFRESH_MS, ListingIndex } from "./listingIndex";

// The approved registry plan: the index is read "once a day and on demand: a plain GET that carries
// no account, identifier or count, cached on disk, with unknown schema versions ignored".

const COMMIT = "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d";
const clock = listed("panel", "tokyo-clock", [["1.0.0", COMMIT]]);
const notes = listed("runbook", "standup-notes", [["1.0.0", COMMIT]]);

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

async function served(first: unknown) {
  const asked: IncomingMessage[] = [];
  const at = { answer: first as unknown, status: 200, now: NOW };
  const server = createServer((request, response) => {
    asked.push(request);
    response.writeHead(at.status).end(JSON.stringify(at.answer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => server.close());
  const file = join(scratchDir("infinitary-listing-index-"), "cache", "listings.json");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/registry/index.json`;
  const open = () => new ListingIndex({ file, url, now: () => at.now });
  return { asked, at, file, open };
}
const ids = (view: { listings: { id: string }[] }) => view.listings.map((one) => one.id);

describe("the public list", () => {
  it("is asked for once a day and whenever asked fresh, by a GET that says nothing of who asks", async () => {
    const { asked, at, open } = await served({ version: 1, listings: [clock] });
    const index = open();
    expect(await index.view(false)).toEqual({ state: "ready", readAt: NOW, listings: [clock] });
    at.now += LISTINGS_REFRESH_MS - 1;
    await index.refreshDaily();
    expect(asked).toHaveLength(1);
    at.now += 1;
    await index.refreshDaily();
    expect(asked).toHaveLength(2);
    await index.view(true);
    expect(asked).toHaveLength(3);
    for (const request of asked) {
      expect(request.method).toBe("GET");
      expect(request.url).toBe("/registry/index.json");
      const { host, ...headers } = request.headers;
      expect(host).toMatch(/^127\.0\.0\.1:\d+$/);
      expect(headers).toEqual({
        accept: "*/*",
        "accept-encoding": "gzip, deflate",
        "accept-language": "*",
        connection: "keep-alive",
        "sec-fetch-mode": "cors",
        "user-agent": "infinitary",
      });
    }
  });

  it("stays on disk for a start with no network, and through an answer it cannot use", async () => {
    const { asked, at, file, open } = await served({ version: 1, listings: [clock] });
    await open().view(false);
    at.status = 503;
    const next = open();
    expect(ids(await next.view(false))).toEqual(["tokyo-clock"]);
    expect(asked).toHaveLength(1);
    expect(await next.view(true)).toMatchObject({ state: "out-of-reach", readAt: NOW });
    at.status = 200;
    at.answer = { version: 2, listings: [notes] };
    const ignored = await next.view(true);
    expect(ignored.state).toBe("unreadable");
    expect(ids(ignored)).toEqual(["tokyo-clock"]);
    expect(JSON.parse(readFileSync(file, "utf8")).index.listings).toEqual([clock]);
  });

  it("starts over from a kept file it cannot read, or one from a clock since set back", async () => {
    const { asked, at, file, open } = await served({ version: 1, listings: [clock] });
    await open().view(false);
    writeFileSync(file, "{");
    expect(ids(await open().view(false))).toEqual(["tokyo-clock"]);
    expect(asked).toHaveLength(2);
    at.now -= LISTINGS_REFRESH_MS * 30;
    await open().refreshDaily();
    expect(asked).toHaveLength(3);
  });
});
