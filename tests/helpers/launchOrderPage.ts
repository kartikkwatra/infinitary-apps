import type { LaunchWords } from "./launchWords";

const SERIF = "Georgia, 'Noto Serif', serif";

/**
 * The seed shop's order page as tests/fixtures/app-store/launch/order-before.png and order-after.png show it, drawn
 * with another language's words. A right-to-left page keeps its text upright and mirrors every place.
 */
export function launchOrderPage(
  { map, page }: LaunchWords,
  state: "before" | "after",
  { price }: { price: (dollars: number) => string },
  rtl: boolean,
): string {
  const at = (x: number) => (rtl ? 1120 - x : x);
  const box = (x: number, y: number, w: number, h: number, rest: string) =>
    `<rect x="${rtl ? 1120 - x - w : x}" y="${y}" width="${w}" height="${h}" ${rest}/>`;
  const text = (x: number, y: number, size: number, words: string, rest = "") =>
    `<text x="${at(x)}" y="${y}" font-size="${size}" fill="#1d2a1f" ${rest}>${words}</text>`;
  const line = (y: number, color: string) =>
    `<path d="M${at(61)} ${y} H${at(582)}" stroke="${color}"/>`;
  const capital = (word: string) => word.charAt(0).toLocaleUpperCase() + word.slice(1);
  const stops = [map.placed, map.paid, map.shipped, map.delivered];
  const items = [
    [page.basil, 2, 7, "#7aa65c"],
    [page.chard, 1, 4.5, "#c4524b"],
    [page.sunflower, 1, 5.5, "#e2b13c"],
  ] as const;
  const [head, body, button] =
    state === "before"
      ? [page.help, page.helpText, page.contact]
      : [page.hoped, page.hopedText, page.returnIt];
  const gap = `<tspan dx="${rtl ? -24 : 24}"`;
  const bold = 'font-weight="700"';
  return [
    `<svg viewBox="0 0 1120 560" width="100%" role="img" style="direction:${rtl ? "rtl" : "ltr"}">`,
    '<rect width="1120" height="560" fill="#f5f2ea"/><rect width="1120" height="60" fill="#fffef9"/>',
    '<path d="M0 60.5 H1120" stroke="#dfdac0"/>',
    `<text x="${at(40)}" y="37" font-size="22" font-weight="700" font-family="${SERIF}" fill="#2d6a3b">Sprigwell <tspan fill="#c17f35">Seeds</tspan></text>`,
    text(
      241,
      35,
      15,
      `${page.shop}${gap}>${page.guides}</tspan>${gap} ${bold}>${page.yours}</tspan>`,
    ),
    box(40.5, 87.5, 562, 398, 'rx="10" fill="#fffef9" stroke="#dfdac0"'),
    box(629.5, 87.5, 450, 398, 'rx="10" fill="#fffef9" stroke="#dfdac0"'),
    text(61, 128, 25, page.title, `${bold} font-family="${SERIF}"`),
    text(61, 152, 14, page.summary, 'opacity="0.7"'),
    ...stops.map((stop, i) => {
      const x = 102 + i * 146.3;
      return [
        i ? `<path d="M${at(x - 131)} 184 H${at(x - 15)}" stroke="#2d6a3b" stroke-width="2"/>` : "",
        `<circle cx="${at(x)}" cy="182" r="7" fill="#2d6a3b"/>`,
        text(x, 208, 13, capital(stop), `${bold} text-anchor="middle"`),
      ].join("");
    }),
    line(231.5, "#ece8da"),
    ...items.map(([name, count, cost, color], i) => {
      const y = 242 + i * 65;
      return [
        box(61, y, 44, 44, `rx="8" fill="${color}"`),
        text(119, y + 18, 15, name),
        text(119, y + 37, 13, page.packets(count), 'opacity="0.7"'),
        text(582, y + 28, 15, price(cost), 'text-anchor="end"'),
        i < 2 ? line(y + 54.5, "#ece8da") : "",
      ].join("");
    }),
    line(432.5, "#cfc9b4"),
    text(61, 461, 15, page.total, bold),
    text(582, 461, 15, price(17), `${bold} text-anchor="end"`),
    text(650, 121, 17, head, `${bold} font-family="${SERIF}"`),
    text(650, 150, 14.5, body),
    state === "before"
      ? box(650.5, 165.5, 230, 45, 'rx="9" fill="#fffef9" stroke="#2d6a3b"')
      : box(650, 165, 230, 44, 'rx="9" fill="#2d6a3b"'),
    `<text x="${at(765)}" y="193" font-size="15" ${bold} text-anchor="middle" fill="${state === "before" ? "#2d6a3b" : "#ffffff"}">${button}</text>`,
    state === "after" ? text(650, 230, 13, page.label, 'opacity="0.7"') : "",
    "</svg>",
  ].join("");
}
