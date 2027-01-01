import { formatNumber } from "@shared/i18n/format";
import { textDirection } from "@shared/i18n/languages";
import * as m from "@shared/i18n/messages.generated";
import { sentenceCase } from "@shared/sentenceCase";
import type { UsageWrapped } from "@shared/usageWrapped";
import {
  drawnDays,
  type WrappedColors,
  type WrappedLook,
  type WrappedNumber,
} from "@shared/wrappedPicture";
import {
  monthName,
  type WrappedFigure,
  wrappedStamp,
  wrappedTitle,
  wrappedWhen,
} from "./wrappedWords";

/**
 * Draws the Wrapped picture (docs/usage.md, "Wrapped"; the design skill's
 * `components/usage/Wrapped.prompt.md`) onto a 1080 x 1350 canvas: the
 * shape phone feeds show whole. The view shows this same canvas and saves
 * it as the PNG, so what a person sees is what they post. Every word is
 * measured and shrinks to fit its place, whatever the language.
 */

export const PICTURE_WIDTH = 1080;
export const PICTURE_HEIGHT = 1350;

/** A number's place on the picture, in picture pixels, which the view lays its control over. */
export type WrappedPlace = {
  place: number;
  number: WrappedNumber;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type WrappedScene = {
  look: WrappedLook;
  colors: WrappedColors;
  read: UsageWrapped;
  /** The numbers shown, in their places, lead first. */
  figures: readonly WrappedFigure[];
  /** The name the person typed, or empty for none. */
  name: string;
  /** Font stacks: the brand faces first, then this computer's faces for other scripts. */
  fonts: { ui: string; mono: string };
  /** The document's language, for upper-casing labels. */
  lang: string;
};

type Palette = {
  deep: string;
  glow: string;
  tile: string;
  line: string;
  fg: string;
  muted: string;
  accent: string;
  hot: string;
  cool: string;
  ink: string;
};

/** The three color sets of the approved preview: Deep space, Ember and Daylight. */
const PALETTES: Readonly<Record<WrappedColors, Palette>> = {
  space: {
    deep: "#05070d",
    glow: "#101c36",
    tile: "#0f1630",
    line: "rgba(150,180,255,0.26)",
    fg: "#e9eef8",
    muted: "#98a4bd",
    accent: "#7fdcff",
    hot: "#ffa257",
    cool: "#b99aff",
    ink: "#05070d",
  },
  ember: {
    deep: "#0d0705",
    glow: "#2a1609",
    tile: "#22140c",
    line: "rgba(255,190,140,0.28)",
    fg: "#fbefe6",
    muted: "#c7a892",
    accent: "#ffa257",
    hot: "#7fdcff",
    cool: "#ff8a70",
    ink: "#0d0705",
  },
  day: {
    deep: "#e4e9f3",
    glow: "#f7f9fc",
    tile: "#ffffff",
    line: "rgba(30,50,90,0.2)",
    fg: "#151b2b",
    muted: "#4d5a75",
    accent: "#0e8fd0",
    hot: "#d97a1f",
    cool: "#7254c9",
    ink: "#ffffff",
  },
};

/** The domain every picture names in its corner; a web address, never translated. */
const SITE = "getinfinitary.com";

type TextStyle = {
  size: number;
  /** The widest the words may draw; they shrink to fit. */
  fit?: number;
  weight?: number;
  color: string;
  mono?: boolean;
  align?: CanvasTextAlign;
};

class Painter {
  readonly p: Palette;
  readonly places: WrappedPlace[] = [];
  constructor(
    readonly c: CanvasRenderingContext2D,
    readonly scene: WrappedScene,
  ) {
    this.p = PALETTES[scene.colors];
  }

  private font(size: number, style: TextStyle): void {
    const family = style.mono ? this.scene.fonts.mono : this.scene.fonts.ui;
    this.c.font = `${style.weight ?? 500} ${size}px ${family}`;
    // Mono words are tracked open, display words a little tight, as in the preview.
    this.c.letterSpacing = `${(style.mono ? 0.06 : -0.02) * size}px`;
  }

  /** The size `words` take to fit `style.fit` at most, never above `style.size`. */
  fitted(words: string, style: TextStyle): number {
    this.font(style.size, style);
    const width = this.c.measureText(words).width;
    if (!style.fit || width <= style.fit) return style.size;
    return Math.max(1, Math.floor((style.size * style.fit) / width));
  }

  /** Draws `words` and answers how wide they drew. */
  text(words: string, x: number, y: number, style: TextStyle): number {
    const size = this.fitted(words, style);
    this.font(size, style);
    this.c.fillStyle = style.color;
    this.c.textAlign = style.align ?? "left";
    this.c.textBaseline = "alphabetic";
    this.c.fillText(words, x, y);
    return this.c.measureText(words).width;
  }

  /** A small label, in sentence case. */
  label(words: string, x: number, y: number, color: string, fit: number, align?: CanvasTextAlign) {
    return this.text(sentenceCase(words), x, y, { size: 34, fit, color, align });
  }

  /**
   * A figure's value with its unit drawn smaller after it, the two fitting
   * `fit` together, starting at `x` or centered on it; answers the width.
   * In a right-to-left language the unit sits on the value's left, so the
   * pair reads value first, as "35 days" does.
   */
  value(
    figure: WrappedFigure,
    x: number,
    y: number,
    fit: number,
    max: number,
    color: string,
    center = false,
  ): number {
    const style = { size: max, weight: 700, color };
    const unit = figure.unit ?? "";
    const measure = (size: number) => {
      this.font(size, style);
      const value = this.c.measureText(figure.value).width;
      const unitSize = Math.max(26, Math.round(size * 0.38));
      this.font(unitSize, { ...style, weight: 500 });
      const gap = unit ? size * 0.12 : 0;
      return {
        value,
        unitSize,
        gap,
        total: value + gap + (unit ? this.c.measureText(unit).width : 0),
      };
    };
    let size = max;
    let sized = measure(size);
    if (sized.total > fit) {
      size = Math.max(1, Math.floor((size * fit) / sized.total));
      sized = measure(size);
    }
    const left = center ? x - sized.total / 2 : x;
    const unitWidth = sized.total - sized.value - sized.gap;
    const rtl = unit !== "" && textDirection(this.scene.lang) === "rtl";
    this.text(figure.value, rtl ? left + unitWidth + sized.gap : left, y, { ...style, size });
    if (unit)
      this.text(unit, rtl ? left : left + sized.value + sized.gap, y, {
        size: sized.unitSize,
        weight: 500,
        color,
      });
    return sized.total;
  }

  box(x: number, y: number, w: number, h: number, fill: string, stroke?: string) {
    this.c.beginPath();
    this.c.roundRect(x, y, w, h, 36);
    this.c.fillStyle = fill;
    this.c.fill();
    if (stroke) {
      this.c.strokeStyle = stroke;
      this.c.lineWidth = 2;
      this.c.stroke();
    }
  }

  place(place: number, number: WrappedNumber, x: number, y: number, w: number, h: number) {
    this.places.push({ place, number, x, y, w, h });
  }

  /** Infinitary's mark: a hexagon of six points around a smaller turned one. */
  mark(cx: number, cy: number, r: number, color = this.p.accent) {
    const corners = (radius: number, turn: number) =>
      Array.from({ length: 6 }, (_, i) => {
        const a = (Math.PI / 3) * i + turn;
        return [cx + radius * Math.sin(a), cy - radius * Math.cos(a)] as const;
      });
    const polygon = (points: readonly (readonly [number, number])[], width: number, alpha = 1) => {
      this.c.beginPath();
      for (const [i, [px, py]] of points.entries()) {
        if (i === 0) this.c.moveTo(px, py);
        else this.c.lineTo(px, py);
      }
      this.c.closePath();
      this.c.globalAlpha = alpha;
      this.c.strokeStyle = color;
      this.c.lineWidth = width;
      this.c.lineJoin = "round";
      this.c.stroke();
      this.c.globalAlpha = 1;
    };
    const outer = corners(r, 0);
    polygon(outer, r * 0.13);
    this.c.fillStyle = color;
    for (const [px, py] of [...outer, [cx, cy] as const]) {
      this.c.beginPath();
      this.c.arc(px, py, r * 0.11, 0, Math.PI * 2);
      this.c.fill();
    }
    polygon(corners(r * 0.5, Math.PI / 6), r * 0.09, 0.75);
  }

  ground() {
    const glow = this.c.createRadialGradient(540, 459, 0, 540, 459, 1150);
    glow.addColorStop(0, this.p.glow);
    glow.addColorStop(1, this.p.deep);
    this.c.fillStyle = glow;
    this.c.fillRect(0, 0, PICTURE_WIDTH, PICTURE_HEIGHT);
    if (this.scene.colors === "day") return;
    // The same seventy stars on every dark picture.
    let seed = 11;
    const next = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    this.c.fillStyle = this.p.fg;
    for (let i = 0; i < 70; i++) {
      const x = next() * PICTURE_WIDTH;
      const y = next() * PICTURE_HEIGHT;
      const r = 1 + next() * 2;
      this.c.globalAlpha = 0.1 + next() * 0.22;
      this.c.beginPath();
      this.c.arc(x, y, r, 0, Math.PI * 2);
      this.c.fill();
    }
    this.c.globalAlpha = 1;
  }

  foot() {
    this.mark(84, 1288, 22, this.p.muted);
    this.text(SITE, 124, 1300, { size: 34, fit: 440, color: this.p.fg, mono: true });
    this.label(wrappedStamp(this.scene.read), 1020, 1300, this.p.muted, 420, "right");
  }

  /** A header of the mark, a title and the name on the right. */
  top(title: string) {
    this.mark(96, 104, 38);
    const name = this.scene.name;
    const nameWidth = name
      ? this.text(ownDirection(name), 1020, 118, {
          size: 34,
          fit: 360,
          color: this.p.muted,
          mono: true,
          align: "right",
        })
      : 0;
    this.text(title, 156, 120, { size: 46, fit: 864 - nameWidth - 40, color: this.p.fg });
  }

  /** Three numbers side by side, each a place of its own. */
  three(figures: readonly WrappedFigure[], first: number, y: number, colored: boolean) {
    const colors = [this.p.accent, this.p.hot, this.p.cool];
    figures.forEach((figure, i) => {
      const x = 60 + i * 320;
      this.value(figure, x, y, 290, 92, colored ? (colors[i] ?? this.p.fg) : this.p.fg);
      this.label(figure.label, x, y + 56, this.p.muted, 290);
      this.place(first + i, figure.number, x - 14, y - 96, 312, 170);
    });
  }
}

/**
 * A name the person typed, kept in its own direction: in Arabic an unisolated
 * `@crew` draws as `crew@`, the neutral `@` taking the line's direction.
 */
function ownDirection(name: string): string {
  return `\u2068${name}\u2069`;
}

/** Sums of `counts` in `buckets` runs of equal length, the last run shorter. */
function buckets(counts: readonly number[], count: number): number[] {
  const size = Math.max(1, Math.ceil(counts.length / count));
  const sums: number[] = [];
  for (let i = 0; i < counts.length; i += size)
    sums.push(counts.slice(i, i + size).reduce((sum, value) => sum + value, 0));
  return sums;
}

function tiles(paint: Painter) {
  const { p, scene } = paint;
  const [lead, side, ...rest] = scene.figures;
  const days = drawnDays(scene.read).map((day) => day.finished);
  paint.mark(122, 150, 62);
  paint.text(wrappedTitle(scene.read), 214, 158, { size: 92, fit: 806, weight: 600, color: p.fg });
  const brand = m.wrappedBrand();
  paint.text(
    scene.name ? m.wrappedNameAndBrand({ name: ownDirection(scene.name), brand }) : brand,
    216,
    216,
    {
      size: 34,
      fit: 804,
      color: p.muted,
      mono: true,
    },
  );
  if (lead) {
    paint.box(60, 270, 600, 320, p.accent);
    paint.label(lead.label, 100, 338, p.ink, 520);
    paint.value(lead, 96, 492, 520, 196, p.ink);
    const sums = buckets(days, Math.min(12, Math.max(1, Math.ceil(days.length / 7))));
    const most = Math.max(...sums, 1);
    const step = 520 / Math.max(sums.length, 1);
    sums.forEach((sum, i) => {
      const height = 8 + (sum / most) * 46;
      paint.c.globalAlpha = sum === most ? 1 : 0.28;
      paint.c.fillStyle = p.ink;
      paint.c.beginPath();
      paint.c.roundRect(100 + i * step, 562 - height, step * 0.77, height, 7);
      paint.c.fill();
    });
    paint.c.globalAlpha = 1;
    paint.place(0, lead.number, 50, 260, 620, 340);
  }
  if (side) {
    paint.box(680, 270, 340, 320, p.fg);
    paint.label(side.label, 714, 338, p.ink, 276);
    paint.value(side, 712, 470, 276, 124, p.ink);
    paint.text(side.note, 714, 534, { size: 36, fit: 276, color: p.ink });
    paint.place(1, side.number, 672, 260, 358, 340);
  }
  const looks: [string, string, string | undefined][] = [
    [p.cool, p.ink, undefined],
    [p.hot, p.ink, undefined],
    [p.tile, p.fg, p.line],
  ];
  rest.forEach((figure, i) => {
    const [fill, ink, stroke] = looks[i] ?? looks[2] ?? [p.tile, p.fg, p.line];
    const x = 60 + i * 326.7;
    paint.box(x, 610, 306.6, 240, fill, stroke);
    paint.label(figure.label, x + 30, 674, stroke ? p.muted : ink, 250);
    paint.value(figure, x + 28, 808, 250, 112, ink);
    paint.place(2 + i, figure.number, x - 8, 602, 322.6, 256);
  });
  models(paint);
  // With no model recorded, the day bars take the models' room so the picture keeps no empty band.
  dayGrid(paint, days, scene.read.models.length === 0 ? 300 : 110);
  paint.foot();
}

/** The models' shares as one bar with a legend, the top model named on the right. */
function models(paint: Painter) {
  const { p, scene } = paint;
  const list = scene.read.models;
  const top = list[0];
  if (!top) return;
  paint.label(m.wrappedLabelModels(), 60, 918, p.muted, 300);
  paint.text(top.name, 1020, 920, { size: 52, fit: 620, weight: 600, color: p.fg, align: "right" });
  // Four models by name, the rest as one share.
  const named = list.slice(0, 4).map((model) => ({ name: model.name, share: model.share }));
  const others = list.slice(4).reduce((sum, model) => sum + model.share, 0);
  if (others > 0) named.push({ name: m.wrappedOtherModels(), share: others });
  const colors = [p.accent, p.fg, p.cool, p.hot, p.muted];
  paint.c.save();
  paint.c.beginPath();
  paint.c.roundRect(60, 944, 960, 36, 18);
  paint.c.clip();
  let x = 60;
  named.forEach((model, i) => {
    const width = (960 * model.share) / 100;
    paint.c.fillStyle = colors[i] ?? p.muted;
    paint.c.fillRect(x, 944, Math.max(0, width - 4), 36);
    x += width;
  });
  paint.c.restore();
  const words = named.map((model) =>
    m.wrappedModelShare({ name: model.name, share: formatShare(model.share) }),
  );
  // Every part of the bar keeps its name: the legend shrinks until its last line clears
  // the day bars, which reach up to 1124. At 14 px even a line for each of the five fits.
  let size = 30;
  let legend = legendAt(paint, words, size);
  while (size > 14 && legend.some((entry) => entry.y > 1110)) {
    size -= 1;
    legend = legendAt(paint, words, size);
  }
  for (const [i, { entry, x: left, y }] of legend.entries()) {
    paint.c.fillStyle = colors[i] ?? p.muted;
    paint.c.beginPath();
    paint.c.roundRect(left, y - 0.8 * size, 0.8 * size, 0.8 * size, 0.2 * size);
    paint.c.fill();
    paint.text(entry, left + 1.2 * size, y, { size, fit: LEGEND_FIT, color: p.fg, mono: true });
  }
}

/** The widest one legend entry draws; a longer one shrinks alone. */
const LEGEND_FIT = 860;

/** Where each legend entry goes at `size`: its square's left edge and its baseline. */
function legendAt(paint: Painter, words: readonly string[], size: number) {
  let left = 60;
  let y = 1012 + 0.8 * size;
  return words.map((entry) => {
    // `fitted` leaves the font at the size asked, so a shrunk entry measures past its fit.
    paint.fitted(entry, { size, fit: LEGEND_FIT, color: paint.p.fg, mono: true });
    const width = 1.2 * size + Math.min(LEGEND_FIT, paint.c.measureText(entry).width);
    if (left + width > 1016) {
      left = 60;
      y += (46 * size) / 30;
    }
    const x = left;
    left += width + 0.8 * size;
    return { entry, x, y };
  });
}

function formatShare(share: number): string {
  return formatNumber(share / 100, { style: "percent" });
}

/** Every drawn day: a bar each for a short record, otherwise a week per column. */
function dayGrid(paint: Painter, days: readonly number[], tallest = 110) {
  const { p } = paint;
  const most = Math.max(...days, 1);
  const short = days.length < 100;
  const columns = Math.ceil(days.length / 7);
  const step = short ? 960 / Math.max(days.length, 1) : Math.min(18.4, 960 / Math.max(columns, 1));
  days.forEach((count, i) => {
    const level = count / most;
    paint.c.fillStyle = count === most && count > 0 ? p.hot : count > 0 ? p.accent : p.fg;
    paint.c.globalAlpha =
      count === most && count > 0
        ? 1
        : count > 0
          ? (short ? 0.4 : 0.3) + (short ? 0.6 : 0.7) * level
          : short
            ? 0.12
            : 0.1;
    paint.c.beginPath();
    if (short) {
      const height = 10 + level * tallest;
      paint.c.roundRect(
        60 + i * step,
        1244 - height,
        Math.max(1, step - Math.min(6, step * 0.3)),
        height,
        Math.min(5, step / 3),
      );
    } else {
      const size = step * 0.7;
      paint.c.roundRect(
        63 + Math.floor(i / 7) * step,
        1124 + (i % 7) * 18,
        size,
        Math.min(13, size),
        3,
      );
    }
    paint.c.fill();
  });
  paint.c.globalAlpha = 1;
}

function ring(paint: Painter) {
  const { p, scene } = paint;
  const [lead, ...rest] = scene.figures;
  const drawn = drawnDays(scene.read);
  const days = drawn.map((day) => day.finished);
  const most = Math.max(...days, 1);
  const cx = 540;
  const cy = 596;
  const r0 = 236;
  paint.top(wrappedTitle(scene.read));
  paint.c.lineCap = "round";
  paint.c.lineWidth = Math.min(16, 1240 / Math.max(days.length, 1));
  days.forEach((count, i) => {
    const a = (i / days.length) * 2 * Math.PI;
    const length = count ? 14 + (count / most) * 172 : 4;
    const s = Math.sin(a);
    const c = -Math.cos(a);
    paint.c.strokeStyle = count === most && count > 0 ? p.hot : p.accent;
    paint.c.globalAlpha =
      count === most && count > 0 ? 1 : count ? 0.3 + (0.7 * count) / most : 0.2;
    paint.c.beginPath();
    paint.c.moveTo(cx + s * r0, cy + c * r0);
    paint.c.lineTo(cx + s * (r0 + length), cy + c * (r0 + length));
    paint.c.stroke();
  });
  paint.c.globalAlpha = 1;
  const first = drawn[0];
  const middle = drawn[Math.floor(drawn.length / 2)];
  if (first) paint.label(monthName(first.date), cx, cy - r0 + 54, p.muted, 300, "center");
  if (middle && drawn.length >= 60 && monthName(middle.date) !== (first && monthName(first.date)))
    paint.label(monthName(middle.date), cx, cy + r0 - 28, p.muted, 300, "center");
  if (lead) {
    paint.value(lead, cx, cy + 44, 380, 170, p.fg, true);
    paint.text(lead.label, cx, cy + 100, { size: 40, fit: 380, color: p.muted, align: "center" });
    paint.place(0, lead.number, cx - 200, cy - 116, 400, 244);
  }
  paint.text(sentenceCase(m.wrappedOneLinePerDay()), cx, 1062, {
    size: 28,
    fit: 900,
    color: p.muted,
    align: "center",
  });
  paint.three(rest, 1, 1176, true);
  paint.foot();
}

function orbit(paint: Painter) {
  const { p, scene } = paint;
  const [lead, ...rest] = scene.figures;
  const cx = 540;
  const cy = 500;
  const tilt = (-14 * Math.PI) / 180;
  const rings: [number, number][] = [
    [470, 190],
    [370, 150],
    [270, 112],
  ];
  paint.top(m.wrappedOrbitTitle({ brand: m.wrappedBrand(), when: wrappedWhen(scene.read) }));
  paint.c.strokeStyle = p.line;
  paint.c.lineWidth = 2;
  for (const [rx, ry] of rings) {
    paint.c.beginPath();
    paint.c.ellipse(cx, cy, rx, ry, tilt, 0, Math.PI * 2);
    paint.c.stroke();
  }
  // One mark per crewmate at the busiest moment, at most forty so each stays a shape.
  const crew = Math.min(40, scene.read.peakCrew ?? 6);
  const marks: {
    x: number;
    y: number;
    size: number;
    color: string;
    sides: number;
    turn: number;
    front: boolean;
  }[] = [];
  for (let i = 0; i < crew; i++) {
    const [rx, ry] = rings[i % 3] ?? [470, 190];
    const a = i * 2.399 + (i % 3);
    const x = rx * Math.cos(a);
    const y = ry * Math.sin(a);
    marks.push({
      x: cx + x * Math.cos(tilt) - y * Math.sin(tilt),
      y: cy + x * Math.sin(tilt) + y * Math.cos(tilt),
      size: 26 + 8 * Math.sin(a),
      color: [p.accent, p.accent, p.hot, p.accent, p.muted][i % 5] ?? p.accent,
      sides: 3 + (i % 4),
      turn: i,
      front: Math.sin(a) >= 0,
    });
  }
  const drawMark = (mark: (typeof marks)[number]) => {
    paint.c.beginPath();
    for (let k = 0; k < mark.sides; k++) {
      const a = ((Math.PI * 2) / mark.sides) * k + mark.turn;
      const px = mark.x + mark.size * Math.sin(a);
      const py = mark.y - mark.size * Math.cos(a);
      if (k === 0) paint.c.moveTo(px, py);
      else paint.c.lineTo(px, py);
    }
    paint.c.closePath();
    paint.c.fillStyle = p.deep;
    paint.c.fill();
    paint.c.strokeStyle = mark.color;
    paint.c.lineWidth = 4;
    paint.c.lineJoin = "round";
    paint.c.stroke();
    paint.c.fillStyle = mark.color;
    paint.c.beginPath();
    paint.c.arc(mark.x, mark.y, 4, 0, Math.PI * 2);
    paint.c.fill();
  };
  marks.filter((mark) => !mark.front).forEach(drawMark);
  paint.c.globalAlpha = 0.12;
  paint.c.fillStyle = p.accent;
  paint.c.beginPath();
  paint.c.arc(cx, cy, 112, 0, Math.PI * 2);
  paint.c.fill();
  paint.c.globalAlpha = 1;
  paint.c.fillStyle = p.deep;
  paint.c.beginPath();
  paint.c.arc(cx, cy, 74, 0, Math.PI * 2);
  paint.c.fill();
  paint.mark(cx, cy, 60);
  marks.filter((mark) => mark.front).forEach(drawMark);
  if (lead) {
    const width = paint.value(lead, 52, 950, 420, 240, p.accent);
    const [one, two] =
      lead.number === "peak"
        ? [m.wrappedOrbitLineOne(), m.wrappedOrbitLineTwo()]
        : [lead.label, lead.note];
    const room = 1020 - (84 + width);
    paint.text(one, 84 + width, 872, { size: 62, fit: room, color: p.fg });
    paint.text(two, 84 + width, 946, { size: 62, fit: room, color: p.fg });
    // Peak crew always leads Crew orbit, so only a stand-in lead is a place to change.
    if (lead.number !== "peak") paint.place(0, lead.number, 36, 760, 1008, 220);
  }
  paint.c.strokeStyle = p.line;
  paint.c.lineWidth = 2;
  paint.c.beginPath();
  paint.c.moveTo(60, 1010);
  paint.c.lineTo(1020, 1010);
  paint.c.stroke();
  paint.three(rest, 1, 1120, false);
  paint.foot();
}

const LOOKS: Readonly<Record<WrappedLook, (paint: Painter) => void>> = { tiles, ring, orbit };

/** Draws `scene` on `canvas` at full size and answers where each number's place is. */
export function drawWrapped(canvas: HTMLCanvasElement, scene: WrappedScene): WrappedPlace[] {
  canvas.width = PICTURE_WIDTH;
  canvas.height = PICTURE_HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) return [];
  const paint = new Painter(context, scene);
  paint.ground();
  LOOKS[scene.look](paint);
  return paint.places;
}
