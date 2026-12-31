import { createDecipheriv, randomBytes } from "node:crypto";
import type { BrowserPushSubscription } from "@shared/browserPush";
import type { Card } from "@shared/cards";
import { type PhonePushLetter, phonePushRelayRequestSchema } from "@shared/phonePush";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserPushes } from "./browsers/browserPushes";
import { newVapidKeys, pushTopic } from "./browsers/webPush";
import { sealLetter } from "./phoneLetters";
import { cardNotifiers } from "./phonePush";
import { SomeoneHere } from "./someoneHere";

/**
 * The rule (INF-20630, from docs/phone-push.md, "When the computer sends"): once a card's newest
 * version was read, no phone and no paired browser is sent a notification for it, in whatever order
 * its stack is broadcast, it is read and revised, people leave and come back, and a post its service
 * refused is tried again. A card back from its critique is news again until it is read once more
 * (docs/delivery-rigor.md, "Critiquing a plan"). Every order of the events below runs through the
 * real notifier, hold, presence reading and both senders. The stack and its read marks
 * (`cardEvidence.quiet.test.ts` checks the record's own), what the two services answer and the wait
 * before a later try are the test's own.
 */

const EVENTS = ["broadcast", "broadcast", "read", "left", "answer", "later"] as const;
const MORE = ["came back", "revised", "critiqued"] as const;
type Event = (typeof EVENTS)[number] | (typeof MORE)[number];
/** The two kinds of answer that leave a browser's push waiting for a later try. */
const ANSWERS = [429, "unreached"] as const;

const RELAY = "https://relay.test/v1/push";
const READ = "harbour-choice";
const UNREAD = "tide-table";
const PHONE_KEY = randomBytes(32).toString("base64url");
const BROWSER: BrowserPushSubscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/harbour",
  // A browser's public key, as one hands it (RFC 8291, appendix A).
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const VAPID = newVapidKeys();
const TOPICS = new Map([READ, UNREAD].map((id) => [pushTopic(BROWSER.auth, id), id]));

const registration = (grant: string) => ({
  token: "5f3c8e1a9b2d4c6e8f0a1b3c5d7e9f1a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e",
  environment: "production" as const,
  grant: `1797811200.${grant.repeat(43)}`,
});
const RENEWED = registration("B");
const RENEWAL: PhonePushLetter = { v: 1, kind: "renew", ...RENEWED, at: 1_797_811_200 };
const LETTER = JSON.stringify({ sealed: sealLetter(PHONE_KEY, RENEWAL) });

const card = (id: string): Card => ({
  id,
  author: "firstmate",
  priority: 15,
  title: "Choose the harbour for Friday",
  meta: "firstmate",
  body: "<p>The east harbour has room.</p>",
  actions: [],
  status: "ready",
  createdAt: 1_000_000,
  currentUpdateSeen: false,
});

/** Every different order of `items`, two of which may be the same. */
function orders<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return [[]];
  return [...new Set(items)].flatMap((item) => {
    const at = items.indexOf(item);
    return orders([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]);
  });
}

/** The card a post to the relay is about, as the phone opens it. */
function cardOfPhonePost(body: string): string {
  const bytes = Buffer.from(
    phonePushRelayRequestSchema.parse(JSON.parse(body)).sealed,
    "base64url",
  );
  const key = Buffer.from(PHONE_KEY, "base64url");
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(
    `${cipher.update(bytes.subarray(12, -16), undefined, "utf8")}${cipher.final("utf8")}`,
  ).cardId;
}

describe("a card that was read", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("notifies no phone or paired browser, in every order of what can come between", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let fetching: typeof fetch = fetch;
    vi.stubGlobal("fetch", ((url, init) => fetching(url, init)) as typeof fetch);
    const afterRead: string[] = [];
    const unsent: string[] = [];
    const returnUnsent: string[] = [];
    const whileUnread = { phone: 0, browser: 0 };
    const afterReturn = { phone: 0, browser: 0 };
    let tried = 0;

    for (const answer of ANSWERS)
      for (const order of MORE.flatMap((more) => orders<Event>([...EVENTS, more]))) {
        tried += 1;
        const name = `${answer}: ${order.join(", ")}`;
        let read = false;
        // To whom the card was posted since it came back from its critique, while it was never read after.
        let sinceReturn: Set<string> | undefined;
        let stack = [card(READ), card(UNREAD)];
        const got = { phone: new Set<string>(), browser: new Set<string>() };
        let waiting: (() => void)[] = [];
        let laters: { run: () => void; ms: number }[] = [];
        let clock = 1_797_811_200_000;
        // The phone's grant has expired: the relay refuses its first pushes, and a letter renews it.
        let phone: ReturnType<typeof registration> | null = registration("A");

        const posted = (to: keyof typeof got, id: string | undefined) => {
          if (!id) throw new Error("a post names no card of this test");
          got[to].add(id);
          if (id !== READ) return;
          if (sinceReturn) {
            sinceReturn.add(to);
            afterReturn[to] += 1;
          }
          if (read) afterRead.push(`${to}, ${name}`);
          else whileUnread[to] += 1;
        };
        fetching = ((url: string, init: RequestInit) => {
          if (url === RELAY) posted("phone", cardOfPhonePost(String(init.body)));
          else if (url === BROWSER.endpoint)
            posted("browser", TOPICS.get((init.headers as Record<string, string>).Topic ?? ""));
          const renewed = phone === RENEWED;
          return new Promise<Response>((done, fail) =>
            waiting.push(() => {
              if (url === RELAY) done(new Response(null, { status: renewed ? 204 : 403 }));
              else if (url !== BROWSER.endpoint) done(new Response(LETTER, { status: 200 }));
              else if (answer === "unreached") fail(new TypeError("fetch failed"));
              else done(new Response(null, { status: answer }));
            }),
          );
        }) as typeof fetch;

        const someoneHere = new SomeoneHere();
        someoneHere.own(true);
        const browsers = new BrowserPushes({
          records: {
            targets: () => [{ browserId: "browser-1", subscription: BROWSER }],
            subscriptionOf: () => BROWSER,
            vapidKeys: () => VAPID,
            forget: () => {},
          },
          allowed: () => true,
          now: () => clock,
          later: (run, ms) => laters.push({ run, ms }),
          onProblem: () => {},
        });
        const notifier = cardNotifiers({
          notifications: { supported: () => false, focused: () => false, show: () => {} },
          someoneHere,
          switchedOn: () => true,
          phones: {
            pushTargets: () =>
              phone ? [{ deviceId: "phone-1", registration: { ...phone, key: PHONE_KEY } }] : [],
            forgetPush: () => {
              phone = null;
            },
            letterBoxes: () => [{ deviceId: "phone-1", key: PHONE_KEY }],
            noteLetterRead: () => {},
            takeLetter: () => {
              phone = RENEWED;
              return "renewed";
            },
          },
          relay: RELAY,
          browsers: {
            any: () => browsers.any(),
            send: (notice, unread) => {
              // The phone is sent the same notice first: while its refused grant is renewed it has no address, and is owed none.
              if (notice.cardId === READ && !phone) sinceReturn?.add("phone");
              browsers.send(notice, unread);
            },
          },
          stack: () => stack,
          every: () => () => {},
        });
        notifier.observe([]);

        const change = (to: Partial<Card>) => {
          stack = stack.map((each) => (each.id === READ ? { ...each, ...to } : each));
        };
        const events: Record<Event, () => void> = {
          broadcast: () => notifier.observe(stack),
          read: () => {
            read = true;
            sinceReturn = undefined;
            change({ currentUpdateSeen: true });
          },
          revised: () => {
            read = false;
            change({ currentUpdateSeen: false });
          },
          // Read, sent to its critique and back unread.
          critiqued: () => {
            change({ currentUpdateSeen: true, awaiting: "close-out" });
            notifier.observe(stack);
            read = false;
            sinceReturn = new Set();
            change({ awaiting: undefined, currentUpdateSeen: false });
          },
          left: () => someoneHere.own(false),
          "came back": () => someoneHere.own(true),
          answer: () => {
            const due = waiting;
            waiting = [];
            for (const run of due) run();
          },
          later: () => {
            const due = laters;
            laters = [];
            clock += Math.max(0, ...due.map(({ ms }) => ms));
            for (const { run } of due) run();
          },
        };
        // What still waits after the last event comes too, once the stack was broadcast with nobody there.
        const rest: Event[] = ["broadcast", "left", "answer", "later", "answer", "later", "answer"];
        for (const event of [...order, ...rest]) {
          events[event]();
          // Lets an answer reach its sender before the next event.
          await new Promise((done) => setImmediate(done));
        }
        browsers.close();
        notifier.stop();
        if (!got.phone.has(UNREAD) || !got.browser.has(UNREAD)) unsent.push(name);
        if (sinceReturn && sinceReturn.size < 2)
          returnUnsent.push(`${[...sinceReturn].join() || "neither"}, ${name}`);
      }

    expect(afterRead).toEqual([]);
    // The card nobody read reaches both in every order, and the other one does too before it is read:
    // posting nothing afterwards is the read's doing.
    expect(unsent).toEqual([]);
    expect(returnUnsent).toEqual([]);
    expect(whileUnread.phone).toBeGreaterThan(1_000);
    expect(whileUnread.browser).toBeGreaterThan(1_000);
    expect(afterReturn.phone).toBeGreaterThan(1_000);
    expect(afterReturn.browser).toBeGreaterThan(1_000);
    // Seven events, two of them alike, in three sets with two answers each.
    expect(tried).toBe((5_040 / 2) * 3 * 2);
  }, 120_000);
});
