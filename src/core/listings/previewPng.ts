import { promisify } from "node:util";
import { crc32, deflate } from "node:zlib";
import { PREVIEW_BYTES_CAP } from "../../../scripts/registry/inside.mjs";

/**
 * Writes a panel's preview (docs/listing-share.md, "A panel's pictures") from its pixels alone: a PNG
 * holding its size, its colors and its rows, and no other part. The app writes the file itself because
 * a system's own encoder may add a color profile, which can carry text such as a screen's name, and the
 * registry refuses one.
 */

/** Opaque pixels, four bytes each: red, green, blue, and one that is ignored. */
export type PreviewPixels = { width: number; height: number; rgba: Uint8Array };

const SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
/** Off the main thread: a noisy drawing takes a second or more to pack. */
const pack = promisify<Uint8Array, { level: number }, Buffer>(deflate);
const TRUECOLOR = 2;
const INDEXED = 3;

function chunk(kind: string, data: Uint8Array): Buffer {
  const whole = Buffer.alloc(data.byteLength + 12);
  whole.writeUInt32BE(data.byteLength, 0);
  whole.write(kind, 4, "latin1");
  whole.set(data, 8);
  whole.writeUInt32BE(crc32(whole.subarray(4, 8 + data.byteLength)), 8 + data.byteLength);
  return whole;
}

async function png(
  width: number,
  height: number,
  type: number,
  rows: Uint8Array,
  palette?: Buffer,
): Promise<Buffer> {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = type;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    ...(palette ? [chunk("PLTE", palette)] : []),
    chunk("IDAT", await pack(rows, { level: 9 })),
    chunk("IEND", new Uint8Array()),
  ]);
}

function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const toLeft = Math.abs(guess - left);
  const toUp = Math.abs(guess - up);
  const toCorner = Math.abs(guess - corner);
  if (toLeft <= toUp && toLeft <= toCorner) return left;
  return toUp <= toCorner ? up : corner;
}

/** Each row under whichever of the format's five filters leaves the smallest differences. */
function filtered(raw: Uint8Array, stride: number, height: number, step: number): Buffer {
  const out = Buffer.alloc((stride + 1) * height);
  const tries = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
  for (let y = 0; y < height; y += 1) {
    const at = y * stride;
    const sums = [0, 0, 0, 0, 0];
    for (let x = 0; x < stride; x += 1) {
      const value = raw[at + x] as number;
      const left = x >= step ? (raw[at + x - step] as number) : 0;
      const up = y > 0 ? (raw[at + x - stride] as number) : 0;
      const corner = x >= step && y > 0 ? (raw[at + x - stride - step] as number) : 0;
      const guesses = [0, left, up, (left + up) >> 1, paeth(left, up, corner)];
      for (let kind = 0; kind < 5; kind += 1) {
        const byte = (value - (guesses[kind] as number)) & 255;
        (tries[kind] as Uint8Array)[x] = byte;
        sums[kind] = (sums[kind] as number) + (byte < 128 ? byte : 256 - byte);
      }
    }
    const best = sums.indexOf(Math.min(...sums));
    out[y * (stride + 1)] = best;
    out.set(tries[best] as Uint8Array, y * (stride + 1) + 1);
  }
  return out;
}

function truecolor({ width, height, rgba }: PreviewPixels): Promise<Buffer> {
  const raw = new Uint8Array(width * height * 3);
  for (let from = 0, to = 0; to < raw.length; from += 4, to += 3) {
    raw[to] = rgba[from] as number;
    raw[to + 1] = rgba[from + 1] as number;
    raw[to + 2] = rgba[from + 2] as number;
  }
  return png(width, height, TRUECOLOR, filtered(raw, width * 3, height, 3));
}

/** Colors that differ only in their last three bits a channel, counted together: at most 32,768 of them. */
type Shade = { count: number; red: number; green: number; blue: number };
type Channel = "red" | "green" | "blue";
type Box = { shades: Shade[]; count: number };

const mean = (shade: Shade, channel: Channel) => shade[channel] / shade.count;
const pixelsOf = (shades: readonly Shade[]) => shades.reduce((sum, { count }) => sum + count, 0);

/** The channel a box's colors spread widest over, and how far. */
function widest({ shades }: Box): { channel: Channel; spread: number } {
  let widestYet: { channel: Channel; spread: number } = { channel: "red", spread: -1 };
  for (const channel of ["red", "green", "blue"] as const) {
    let low = 255;
    let high = 0;
    for (const shade of shades) {
      const value = mean(shade, channel);
      if (value < low) low = value;
      if (value > high) high = value;
    }
    if (high - low > widestYet.spread) widestYet = { channel, spread: high - low };
  }
  return widestYet;
}

/** Median cut: at most 256 boxes of colors, each drawn as the average of its pixels. */
function boxesOf(shades: Shade[]): Shade[][] {
  const boxes = [{ shades, count: pixelsOf(shades) }].map((box) => ({ ...box, ...widest(box) }));
  while (boxes.length < 256) {
    let pick = -1;
    let most = 0;
    boxes.forEach((box, index) => {
      const weight = box.shades.length < 2 ? 0 : box.spread * Math.sqrt(box.count);
      if (weight > most) {
        most = weight;
        pick = index;
      }
    });
    const box = boxes[pick];
    if (!box) break;
    const sorted = box.shades.sort((a, b) => mean(a, box.channel) - mean(b, box.channel));
    let cut = 0;
    for (let seen = 0; cut < sorted.length - 1 && seen * 2 < box.count; cut += 1)
      seen += (sorted[cut] as Shade).count;
    const halves = [sorted.slice(0, cut), sorted.slice(cut)].map((half) => {
      const made = { shades: half, count: pixelsOf(half) };
      return { ...made, ...widest(made) };
    });
    boxes.splice(pick, 1, ...halves);
  }
  return boxes.map((box) => box.shades);
}

/** The picture's rows as places in a palette of 256 colors, which any part from the top shares. */
function indexed({ width, height, rgba }: PreviewPixels): { rows: Uint8Array; palette: Buffer } {
  const shadeAt = (at: number) =>
    (((rgba[at] as number) >> 3) << 10) |
    (((rgba[at + 1] as number) >> 3) << 5) |
    ((rgba[at + 2] as number) >> 3);
  const shades = new Map<number, Shade>();
  for (let at = 0; at < width * height * 4; at += 4) {
    const key = shadeAt(at);
    let shade = shades.get(key);
    if (!shade) {
      shade = { count: 0, red: 0, green: 0, blue: 0 };
      shades.set(key, shade);
    }
    shade.count += 1;
    shade.red += rgba[at] as number;
    shade.green += rgba[at + 1] as number;
    shade.blue += rgba[at + 2] as number;
  }
  const boxes = boxesOf([...shades.values()]);
  const palette = Buffer.alloc(boxes.length * 3);
  const places = new Map<Shade, number>();
  boxes.forEach((box, index) => {
    const pixels = pixelsOf(box);
    (["red", "green", "blue"] as const).forEach((channel, part) => {
      palette[index * 3 + part] = Math.round(
        box.reduce((sum, shade) => sum + shade[channel], 0) / pixels,
      );
    });
    for (const shade of box) places.set(shade, index);
  });
  const placeOf = new Uint8Array(1 << 15);
  for (const [key, shade] of shades) placeOf[key] = places.get(shade) as number;
  const rows = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1)
      rows[y * (width + 1) + 1 + x] = placeOf[shadeAt((y * width + x) * 4)] as number;
  return { rows, palette };
}

/**
 * The picture within the registry's most bytes: every color kept when that fits, else 256 of them, else
 * the tallest part from the top that fits with 256.
 */
export async function previewPng(pixels: PreviewPixels, cap = PREVIEW_BYTES_CAP): Promise<Buffer> {
  const { width, height } = pixels;
  if (pixels.rgba.length < width * height * 4) throw new Error("a preview's pixels are cut short");
  const full = await truecolor(pixels);
  if (full.length <= cap) return full;
  const { rows, palette } = indexed(pixels);
  const topOf = (tall: number) =>
    png(width, tall, INDEXED, rows.subarray(0, (width + 1) * tall), palette);
  let fits: Buffer | undefined;
  let low = 1;
  let high = height;
  let next = height;
  while (low <= high) {
    const cut = await topOf(next);
    if (cut.length <= cap) {
      fits = cut;
      low = next + 1;
    } else high = next - 1;
    next = (low + high) >> 1;
  }
  if (!fits) throw new Error("a preview is too large to save");
  return fits;
}
