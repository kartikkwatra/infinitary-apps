import type { LaunchWords } from "./launchWords";

/** The names tests/fixtures/app-store/launch/map-data.json uses, by the word that says each in another language. */
const NAMES: Record<keyof LaunchWords["map"], string> = {
  backOffice: "Back office",
  orders: "orders",
  api: "api",
  payments: "card payments",
  carrier: "carrier",
  order: "an order",
  purchase: "One shopper's purchase",
  placed: "placed",
  paid: "paid",
  shipped: "shipped",
  delivered: "delivered",
  returnAsked: "return asked",
  refunded: "refunded",
  chargeClears: "the charge clears",
  labelPrinted: "a label is printed",
  carrierScans: "the carrier scans it",
  shopperAsks: "the shopper asks within 30 days",
  parcelBack: "the parcel comes back",
  pullRequest: "This pull request",
};

/** The returns card's map in `words`: every value that is one of the names, wherever the map points at it. */
export function launchMap(data: string, words: LaunchWords["map"]): string {
  const said = new Map(
    (Object.keys(NAMES) as (keyof typeof NAMES)[]).map((key) => [NAMES[key], words[key]]),
  );
  const found = new Set<string>();
  const map = JSON.stringify(
    JSON.parse(data, (_key, value: unknown) => {
      if (typeof value !== "string" || !said.has(value)) return value;
      found.add(value);
      return said.get(value);
    }),
  );
  const lost = [...said.keys()].filter((name) => !found.has(name));
  if (lost.length) throw new Error(`The launch map no longer says: ${lost.join(", ")}`);
  return map;
}
