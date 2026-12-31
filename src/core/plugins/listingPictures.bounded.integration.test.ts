import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Listing } from "@shared/listings";
import { describe, expect, it, vi } from "vitest";
import { listed, NOW } from "../../../tests/helpers/listedAdds";
import { pngOf } from "../../../tests/helpers/pngs";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ListingPictures, PUBLIC_FILES_URL } from "./listingPictures";

// The approved plan for a picture of every shared panel: "a picture is drawn only when its bytes match
// the fingerprint recorded for the listed version", and the kept ones stay "within a size limit".
// A window draws only what `read` answers (tests/browser/community-pictures.test.tsx).

const NOW_LISTED = "b".repeat(40);
const BEFORE = "a".repeat(40);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const RIGHT = pngOf(640, 460, { shade: 1 });
const LIGHT = pngOf(640, 460, { shade: 2 });
const OLDER = pngOf(640, 460, { shade: 3 });
/** Everything a file or an answer may hold in place of the picture. */
const BYTES = {
  right: RIGHT,
  "one byte changed": Buffer.concat([
    RIGHT.subarray(0, 60),
    Buffer.from([(RIGHT[60] ?? 0) ^ 1]),
    RIGHT.subarray(61),
  ]),
  "cut short": RIGHT.subarray(0, -1),
  "one byte more": Buffer.concat([RIGHT, Buffer.from([0])]),
  "the other theme's": LIGHT,
  "the version before's": OLDER,
  empty: Buffer.alloc(0),
} as const;
const HELD = ["nothing", ...Object.keys(BYTES)] as (keyof typeof BYTES | "nothing")[];
const ANSWERS = [...HELD, "not found", "sent elsewhere"] as const;

const record = (path: string, bytes: Buffer) => ({
  path,
  sha256: sha(bytes),
  bytes: bytes.length,
  width: 640,
  height: 460,
});
const pictures = [record("preview-dark.png", RIGHT), record("preview-light.png", LIGHT)];
const RECORDS = {
  "this version": { id: "tokyo-clock", commit: NOW_LISTED, pictures },
  "the version before": { id: "tokyo-clock", commit: BEFORE, pictures },
  "taken down": { id: "tokyo-clock", commit: NOW_LISTED, pictures, takenDown: [sha(RIGHT)] },
  "another item": { id: "world-clock", commit: NOW_LISTED, pictures },
  "no pictures": { id: "tokyo-clock", commit: NOW_LISTED },
  "another file": {
    id: "tokyo-clock",
    commit: NOW_LISTED,
    pictures: [record("photo.png", RIGHT)],
  },
} as const;

const clock = listed("panel", "tokyo-clock", [
  ["1.0.0", BEFORE],
  ["1.1.0", NOW_LISTED],
]);
const LISTINGS: Record<string, Listing> = {
  listed: clock,
  "taken back": { ...clock, withdrawn: { reason: "author" } },
};

type Case = {
  listing: keyof typeof LISTINGS;
  recorded: keyof typeof RECORDS;
  kept: (typeof HELD)[number];
  answer: (typeof ANSWERS)[number];
};

function every(): Case[] {
  return Object.keys(LISTINGS).flatMap((listing) =>
    (Object.keys(RECORDS) as Case["recorded"][]).flatMap((recorded) =>
      HELD.flatMap((kept) => ANSWERS.map((answer) => ({ listing, recorded, kept, answer }))),
    ),
  );
}

async function home(dir: string, { recorded, answer }: Pick<Case, "recorded" | "answer">) {
  const asked: string[] = [];
  const reader = new ListingPictures({
    dir,
    detailsUrl: "https://registry.test/details.json",
    filesUrl: PUBLIC_FILES_URL,
    now: () => NOW,
    fetchImpl: async (address) => {
      const url = String(address);
      if (url === "https://registry.test/details.json")
        return Response.json({ version: 1, items: [RECORDS[recorded]] });
      asked.push(url);
      if (answer === "nothing" || answer === "sent elsewhere") throw new TypeError("fetch failed");
      if (answer === "not found") return new Response("404: Not Found", { status: 404 });
      return new Response(new Uint8Array(BYTES[answer]));
    },
  });
  await reader.refresh();
  return { reader, asked };
}

describe("a shared panel's picture", () => {
  it("is handed over only with the bytes recorded for the listed version, whatever is kept or answered", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = scratchDir("infinitary-listing-pictures-");
    const cases = every();
    // Every state of the list, the record, the kept file and the answer: 2 x 6 x 8 x 10.
    expect(cases).toHaveLength(960);
    let handed = 0;
    for (const [nth, one] of cases.entries()) {
      const dir = join(root, String(nth));
      mkdirSync(dir);
      const file = join(dir, `${sha(RIGHT)}.png`);
      if (one.kept !== "nothing") writeFileSync(file, BYTES[one.kept]);
      const { reader, asked } = await home(dir, one);
      const listing = LISTINGS[one.listing] as Listing;
      const read = await reader.read(listing, sha(RIGHT));
      const may = one.listing === "listed" && one.recorded === "this version";
      const has = one.kept === "right" || one.answer === "right";
      const said = JSON.stringify(one);
      expect(read === null ? null : sha(read), said).toBe(may && has ? sha(RIGHT) : null);
      // Nothing is asked of the author's repository for a picture that is not recorded, or already held.
      expect(asked, said).toEqual(
        may && one.kept !== "right"
          ? [
              `https://raw.githubusercontent.com/ana-r/desk/${NOW_LISTED}/tokyo-clock/preview-dark.png`,
            ]
          : [],
      );
      if (read) handed += 1;
    }
    expect(handed).toBe(17);
  });

  it.each(["cut short", "one byte changed", "one byte more"] as const)(
    "asks once for a picture that is not the one listed (%s), until the list is read again",
    async (answer) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const dir = scratchDir("infinitary-listing-pictures-");
      const { reader, asked } = await home(dir, {
        recorded: "this version",
        answer,
      });
      await reader.read(clock, sha(RIGHT));
      await reader.read(clock, sha(RIGHT));
      expect(asked).toHaveLength(1);
      await reader.refresh();
      await reader.read(clock, sha(RIGHT));
      expect(asked).toHaveLength(2);
      expect(existsSync(join(dir, `${sha(RIGHT)}.png`))).toBe(false);
    },
  );

  it("keeps the pictures used last, within its size", async () => {
    const dir = scratchDir("infinitary-listing-pictures-");
    const shots = [4, 5, 6].map((shade) => pngOf(640, 460, { shade }));
    const ids = ["clock-one", "clock-two", "clock-three"];
    const at = { now: NOW };
    const byUrl = new Map(ids.map((id, nth) => [id, shots[nth] as Buffer]));
    const reader = new ListingPictures({
      dir,
      detailsUrl: "https://registry.test/details.json",
      filesUrl: PUBLIC_FILES_URL,
      now: () => at.now,
      // Room for two of the three.
      keptBytes: shots.reduce((sum, { length }) => sum + length, 0) - 1,
      fetchImpl: async (address) => {
        const url = String(address);
        const id = url.split("/").at(-2) ?? "";
        const shot = byUrl.get(id);
        if (shot) return new Response(new Uint8Array(shot));
        return Response.json({
          version: 1,
          items: ids.map((one) => ({
            id: one,
            commit: NOW_LISTED,
            pictures: [record("preview-dark.png", byUrl.get(one) as Buffer)],
          })),
        });
      },
    });
    await reader.refresh();
    const read = async (nth: number) => {
      at.now += 60_000;
      const listing = listed("panel", ids[nth] as string, [["1.0.0", NOW_LISTED]]);
      expect(await reader.read(listing, sha(shots[nth] as Buffer))).toEqual(shots[nth]);
    };
    await read(0);
    await read(1);
    // Drawn again, so the second is now the one used longest ago.
    await read(0);
    await read(2);
    expect(
      readdirSync(dir)
        .filter((name) => name.endsWith(".png"))
        .sort(),
    ).toEqual([`${sha(shots[0] as Buffer)}.png`, `${sha(shots[2] as Buffer)}.png`].sort());
  });
});
