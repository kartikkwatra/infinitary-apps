import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { previewRefusal } from "../../../scripts/registry/inside.mjs";
import { pngSize } from "../../../scripts/registry/pictures.mjs";
import { previewPng } from "./previewPng";

// The approved plan for a picture of every shared panel: "640 pixels wide, at most 300 KB each, cut at
// the bottom when very tall", "saved without a color profile", as the registry's own check reads them.

/** A drawing as a panel's is: flat fills and hairlines, with `busy` rows of picture noise under them. */
function drawing(height: number, busy = 0) {
  const width = 640;
  const rgba = new Uint8Array(width * height * 4);
  let seed = 7;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const noisy = y >= height - busy;
      // Xorshift, whose bytes no compressor shortens.
      if (noisy) for (const by of [13, -17, 5]) seed ^= by > 0 ? seed << by : seed >>> -by;
      const shade = noisy ? seed & 0xffffff : y % 40 === 0 ? 0x2b3648 : 0x0b0f17;
      rgba.set([(shade >> 16) & 255, (shade >> 8) & 255, shade & 255, 255], at);
    }
  return { width, height, rgba };
}

const parts = (png: Buffer) => {
  const found: { kind: string; data: Buffer }[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    found.push({
      kind: png.toString("latin1", at + 4, at + 8),
      data: png.subarray(at + 8, at + 8 + length),
    });
    at += 12 + length;
  }
  return found;
};

/** The color of each asked pixel, read back from the file as any viewer does. */
function colorsAt(png: Buffer, points: [x: number, y: number][]) {
  const all = parts(png);
  const header = all[0]?.data as Buffer;
  const width = header.readUInt32BE(0);
  const each = header[9] === 3 ? 1 : 3;
  const palette = all.find(({ kind }) => kind === "PLTE")?.data;
  const packed = Buffer.concat(all.filter(({ kind }) => kind === "IDAT").map(({ data }) => data));
  const rows = inflateSync(packed);
  const stride = width * each;
  const plain = Buffer.alloc(rows.length);
  for (let y = 0; y * (stride + 1) < rows.length; y++) {
    const filter = rows[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const left = x >= each ? (plain[at - each] as number) : 0;
      const up = y > 0 ? (plain[at - stride] as number) : 0;
      const corner = x >= each && y > 0 ? (plain[at - stride - each] as number) : 0;
      const guess = left + up - corner;
      const [a, b, c] = [
        Math.abs(guess - left),
        Math.abs(guess - up),
        Math.abs(guess - corner),
      ] as const;
      const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
      const add = [0, left, up, (left + up) >> 1, paeth][filter as number] as number;
      plain[at] = ((rows[y * (stride + 1) + 1 + x] as number) + add) & 255;
    }
  }
  return points.map(([x, y]) => {
    const at = y * stride + x * each;
    const from = palette ? palette.subarray((plain[at] as number) * 3) : plain.subarray(at);
    return [...from.subarray(0, 3)];
  });
}

describe("a panel preview's file", () => {
  it("holds the drawing's own colors and nothing but the drawing", async () => {
    const png = await previewPng(drawing(460));
    expect(previewRefusal(png)).toBeFalsy();
    expect(pngSize(png)).toMatchObject({ width: 640, height: 460 });
    expect(new Set(parts(png).map(({ kind }) => kind))).toEqual(new Set(["IHDR", "IDAT", "IEND"]));
    expect(
      colorsAt(png, [
        [0, 0],
        [639, 40],
        [320, 41],
      ]),
    ).toEqual([
      [0x2b, 0x36, 0x48],
      [0x2b, 0x36, 0x48],
      [0x0b, 0x0f, 0x17],
    ]);
  });

  it("stays whole and within the most bytes with fewer colors, when every color would not fit", async () => {
    // About 384 KB as drawn, 128 KB with one byte to a pixel.
    const png = await previewPng(drawing(460, 200));
    expect(previewRefusal(png)).toBeFalsy();
    expect(pngSize(png)).toMatchObject({ width: 640, height: 460 });
    expect(png.length).toBeLessThanOrEqual(300_000);
    expect(parts(png).map(({ kind }) => kind)).toContain("PLTE");
  });

  it("is cut at the bottom when no way of writing it whole fits", async () => {
    const tall = drawing(2000, 1500);
    const png = await previewPng(tall);
    expect(previewRefusal(png)).toBeFalsy();
    const size = pngSize(png) as { width: number; height: number };
    expect(size.width).toBe(640);
    expect(size.height).toBeGreaterThan(500);
    expect(size.height).toBeLessThan(2000);
    expect(png.length).toBeLessThanOrEqual(300_000);
  });
});
