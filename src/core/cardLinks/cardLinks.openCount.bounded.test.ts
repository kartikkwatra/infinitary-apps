import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CARD_LINK_ALLOWANCE,
  CARD_LINK_FIRST_WEEK,
  type CardLinkAllowance,
  type ShareChoices,
  type ShareLook,
} from "@shared/cardLinks";
import { type Card, cardSchema } from "@shared/cards";
import { base64url, newShareKey } from "@shared/share/sealing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ShareStandIn } from "../../../tests/share-page/standIn";
import { loadOrCreateHomeIdentity } from "../devices/identity";
import { type AppDatabase, openInMemoryDatabase } from "../storage/db";
import { CardLinkStore } from "./cardLinkStore";
import { CardLinks } from "./cardLinks";
import { ShareServiceClient } from "./shareService";

/**
 * INF-17263, from the captain's ask "can we grandfather my own first mate instance in, to have unlimited card shares?"
 * and docs/card-links.md, "The allowance". The rule: the app holds no count of open links exactly while the newest
 * answer about a new link said there is none and the first week is over; a number, an answer without the field or a
 * refusal for too many open links puts its own count back; any other refusal, an unreachable service or a restart
 * changes nothing. Bounded check: every sequence of up to three of the nine events below and one more Create link, from
 * each start, on the real `CardLinks` and `CardLinkStore` against the service's stand-in over HTTP. After every event
 * the allowance shown, the answer to the press and whether anything was sent must be what the rule says.
 */

/** What the service answers a Create link that reaches it. */
type Answer =
  | "no-count"
  | "a-count"
  | "no-field"
  | "too-many-open"
  | "too-many-an-hour"
  | "no-answer";
type Event = Answer | "end-a-link" | "restart" | "week-ends";
const ANSWERS: readonly Answer[] = [
  "no-count",
  "a-count",
  "no-field",
  "too-many-open",
  "too-many-an-hour",
  "no-answer",
];
const EVENTS: readonly Event[] = [...ANSWERS, "end-a-link", "restart", "week-ends"];
const LONGEST = 3;

const HOUR = 3_600_000;
/** Where a first mate stands before the events: its open links, its first link's age and what the service last said. */
const STARTS = {
  "the first week's last hour, one link under its number": {
    open: CARD_LINK_FIRST_WEEK.links - 1,
    firstLinkAge: CARD_LINK_FIRST_WEEK.lengthMs - HOUR,
    lifted: false,
  },
  "after the week, one link under the number": {
    open: CARD_LINK_ALLOWANCE.links - 1,
    firstLinkAge: 20 * 24 * HOUR,
    lifted: false,
  },
  "after the week, at the number with the count lifted": {
    open: CARD_LINK_ALLOWANCE.links,
    firstLinkAge: 20 * 24 * HOUR,
    lifted: true,
  },
} as const;
type Start = (typeof STARTS)[keyof typeof STARTS];

const CARD: Card = cardSchema.parse({
  id: "card-webkit-packets",
  status: "ready",
  author: "crewmate",
  priority: 10,
  title: "WebKit lets a shared card's script send packets out",
  meta: "crewmate",
  body: readFileSync(
    join(import.meta.dirname, "../../../tests/share-page/cards/decision.html"),
    "utf8",
  ),
  actions: [
    { id: "warning", label: "Keep the warning page" },
    { id: "allow", label: "Allow scripts in Safari" },
  ],
  createdAt: Date.parse("2026-12-10T18:00:00Z"),
  taskId: "9e2a781e",
});
const CHOICES: ShareChoices = { show: [], hide: [], leaveOut: [], days: 7 };
const LOOK: ShareLook = { style: "body { margin: 0; color: var(--fg-1); }", language: "en" };

const standIn = new ShareStandIn();
let server: Server;
let address: string;
let keys: string;
let db: AppDatabase;

beforeAll(async () => {
  server = createServer((request, response) => {
    if (!standIn.handle(request, response)) response.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  keys = mkdtempSync(join(tmpdir(), "inf-share-count-"));
  db = openInMemoryDatabase();
});

afterAll(async () => {
  db.close();
  rmSync(keys, { recursive: true, force: true });
  await new Promise((done) => server.close(done));
});

function* sequences(length: number): Generator<Event[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const head of sequences(length - 1)) for (const event of EVENTS) yield [...head, event];
}

/** The rule itself, kept beside the app: what each event leaves, and what a press must get. */
class Rule {
  open: number;
  lifted: boolean;
  weekOver: boolean;

  constructor(start: Start) {
    this.open = start.open;
    this.lifted = start.lifted;
    this.weekOver = start.firstLinkAge >= CARD_LINK_FIRST_WEEK.lengthMs;
  }

  allowance(): Omit<CardLinkAllowance, "grows"> {
    const { links, days } = this.weekOver ? CARD_LINK_ALLOWANCE : CARD_LINK_FIRST_WEEK;
    return { inUse: this.open, links, days, ...(this.uncounted() ? { unlimited: true } : {}) };
  }

  private uncounted(): boolean {
    return this.weekOver && this.lifted;
  }

  press(answer: Answer): { result: string; sent: number } {
    if (!this.uncounted() && this.open >= this.allowance().links)
      return { result: "open-links", sent: 0 };
    if (answer === "too-many-open") {
      this.lifted = false;
      return { result: "open-links", sent: 1 };
    }
    if (answer === "too-many-an-hour") return { result: "too-many", sent: 1 };
    if (answer === "no-answer") return { result: "unreachable", sent: 1 };
    this.open += 1;
    this.lifted = answer === "no-count";
    return { result: "made", sent: 1 };
  }
}

/** Runs one sequence and counts the presses made past the app's own number, and the ones the app itself refused at it. */
async function check(
  start: Start,
  events: readonly Event[],
  where: string,
): Promise<{ past: number; held: number }> {
  db.exec("DELETE FROM card_links; DELETE FROM card_link_fingerprint;");
  let clock = Date.now();
  let answer: Answer = "no-count";
  let sent = 0;
  let past = 0;
  let held = 0;
  const store = new CardLinkStore(db);
  store.keepFingerprint(base64url(newShareKey()));
  store.firstLinkMade(clock - start.firstLinkAge);
  // Left unset otherwise, as a fingerprint kept before the column is after its migration.
  if (start.lifted) store.countLifted(true);
  for (let index = 0; index < start.open; index++)
    store.add({
      id: `open${String(index).padStart(18, "0")}`,
      cardId: `earlier-${index}`,
      owner: "owner",
      linkKey: base64url(newShareKey()),
      title: `Earlier card ${index + 1}`,
      choices: { ...CHOICES, days: 7 },
      sharedDigest: "digest",
      createdAt: clock - HOUR,
      updatedAt: clock - HOUR,
      expiresAt: clock + 6 * 24 * HOUR,
      version: 1,
      showDecision: false,
      decided: null,
      decidePending: false,
    });
  const refusal = (error: string) =>
    new Response(JSON.stringify({ error }), {
      status: 429,
      headers: { "Content-Type": "application/json" },
    });
  const fetcher: typeof fetch = async (input, init) => {
    if (init?.method !== "POST" || !String(input).endsWith("/v1/links")) return fetch(input, init);
    sent += 1;
    if (answer === "no-answer") throw new TypeError("fetch failed");
    if (answer === "too-many-open") return refusal("open-links");
    if (answer === "too-many-an-hour") return refusal("links-per-hour");
    standIn.openLinks =
      answer === "no-count" ? null : answer === "a-count" ? CARD_LINK_ALLOWANCE.links : undefined;
    return fetch(input, init);
  };
  // Each press shares a card of its own, since a card's second press answers with the link it has.
  const appStarted = () =>
    new CardLinks({
      store: new CardLinkStore(db),
      client: new ShareServiceClient(address, fetcher),
      channel: "alpha",
      card: (id) => (id.startsWith("card-") ? { ...CARD, id } : undefined),
      answeredWith: () => undefined,
      consentOn: () => false,
      disabled: () => false,
      homeKey: () => loadOrCreateHomeIdentity(keys).key,
      computerNames: () => ["Studio Mac"],
      readFile: () => undefined,
      now: () => clock,
      emit: () => {},
    });
  let links = appStarted();
  const rule = new Rule(start);
  let presses = 0;
  // The last press is one the service would take, so only the app's own count can refuse it.
  for (const event of [...events, "no-count" as const]) {
    if (event === "restart") links = appStarted();
    else if (event === "week-ends") {
      clock += HOUR;
      rule.weekOver = true;
    } else if (event === "end-a-link") {
      const newest = store.open(clock)[0];
      // The first week's start has two links, which three ends run out of.
      if (newest) {
        expect(await links.end(newest.id), where).toMatchObject({ ok: true });
        rule.open -= 1;
      }
    } else {
      answer = event;
      const before = sent;
      const cardId = `card-${presses++}`;
      const preview = links.preview(cardId, CHOICES, LOOK);
      if (!preview.ok) throw new Error(`${where}: preview refused: ${preview.refusal}`);
      const atNumber = rule.open >= rule.allowance().links;
      const made = await links.create(cardId, CHOICES, { ...LOOK, seen: preview.preview.digest });
      const expected = rule.press(event);
      expect({ result: made.ok ? "made" : made.refusal, sent: sent - before }, where).toEqual(
        expected,
      );
      if (atNumber && expected.result === "made") past += 1;
      if (expected.sent === 0) held += 1;
    }
    const { grows: _grows, ...shown } = links.view().allowance;
    expect(shown, `${where}, after ${event}`).toEqual(rule.allowance());
  }
  return { past, held };
}

describe("the app's own count of open links", () => {
  it.each(Object.entries(STARTS))(
    "is held or lifted as the service's newest answer about a new link says, from %s",
    async (name, start) => {
      let checked = 0;
      let past = 0;
      let held = 0;
      for (let length = 0; length <= LONGEST; length++)
        for (const events of sequences(length)) {
          const seen = await check(start, events, `${name}: ${events.join(" → ")}`);
          past += seen.past;
          held += seen.held;
          checked += 1;
        }
      // 1 + 9 + 9² + 9³ sequences, counted so a narrowed loop fails; every start saw the app refuse at its number, and
      // only the starts after the first week come near enough to ten links to pass it.
      expect(checked).toBe(1 + 9 + 81 + 729);
      expect(held).toBeGreaterThan(0);
      expect(past > 0).toBe(start.firstLinkAge >= CARD_LINK_FIRST_WEEK.lengthMs);
    },
    240_000,
  );
});
