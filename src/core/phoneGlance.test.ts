import { createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import { workingCountsOf } from "@shared/nowPanel";
import {
  type PhonePushGlance,
  phonePushCardSchema,
  phonePushRelayRequestSchema,
  phonePushWithdrawalSchema,
} from "@shared/phonePush";
import type { TaskBoard } from "@shared/tasks";
import { describe, expect, it } from "vitest";
import { phoneFile } from "../../tests/helpers/phoneFiles";
import { NOTICE_BODY_LIMIT } from "./notifications";
import { GLANCE_TITLE_CUT, glanceOf } from "./phoneGlance";
import { APPLE_PAYLOAD_LIMIT, PhonePushes } from "./phonePush";

/**
 * What each sealed push tells the phone's Home Screen widget (INF-7404's
 * approved plan, piece 3; docs/phone-push.md, "What the widget is told").
 * The board and cards are the desktop's recorded project-filter reading
 * (PhoneProjectFocus.generated.json), whose counts that fixture's own
 * generator owns, and the push the phone's tests open is sealed from them
 * (PhonePush.json, `glanced`), so both sides read the same facts.
 */

const FIXTURES = "ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures";

type Focus = {
  board: Pick<TaskBoard, "tasks" | "projects">;
  pills: { waiting: number; working: number };
  cards: Card[];
};

function focus(): Focus {
  return JSON.parse(phoneFile(`${FIXTURES}/PhoneProjectFocus.generated.json`));
}

function openText(key: string, sealed: string): unknown {
  const bytes = Buffer.from(sealed, "base64url");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(key, "base64url"),
    bytes.subarray(0, 12),
  );
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  return JSON.parse(
    Buffer.concat([
      decipher.update(bytes.subarray(12, bytes.length - 16)),
      decipher.final(),
    ]).toString("utf8"),
  );
}

const AT = 1_793_984_400_000;

describe("glanceOf", () => {
  it("reads the Filter's totals and Home's open cards from the recorded board, as the push the phone's tests open says", () => {
    const home = focus();
    const glance = glanceOf(home.board, home.cards, AT);
    expect(glance.waiting).toBe(home.pills.waiting);
    expect(glance.working).toBe(home.pills.working);
    // The push sealed for the phone's own tests, which read it against the record the app writes.
    const pushes = JSON.parse(
      readFileSync(join(__dirname, "../..", FIXTURES, "PhonePush.json"), "utf8"),
    );
    const sealed = phonePushCardSchema.parse(openText(pushes.key, pushes.glanced.sealed));
    expect(sealed.glance).toEqual(glance);
    const withdrawal = phonePushWithdrawalSchema.parse(
      openText(pushes.key, pushes.glancedWithdrawal.sealed),
    );
    expect(withdrawal.glance).toEqual({ ...glance, at: AT + 60_000 });
  });

  it("leaves out cards put aside, ended or waiting on their author's answer, and counts only the rest as open", () => {
    const home = focus();
    const changed: Record<string, Partial<Card>> = {
      "card-1": { minimized: true },
      "card-5": { ended: { by: "crewmate", line: "Its crewmate ended this card: done.", at: AT } },
      "card-fm": { awaiting: "answer" },
    };
    const cards = home.cards.map((card) => ({ ...card, ...changed[card.id] }));
    const glance = glanceOf(home.board, cards, AT);
    expect(glance.cards.map((card) => card.id)).toEqual(["card-6", "card-7", "card-8", "card-99"]);
    expect(glance.open).toBe(4);
    // A card sent back to its author's answer is back on the stage.
    const back = cards.map((card) => (card.id === "card-fm" ? { ...card, sentBackAt: AT } : card));
    expect(glanceOf(home.board, back, AT).cards[0]?.id).toBe("card-fm");
  });

  it("lists the most recently written working task first, the board's order breaking a tie", () => {
    const home = focus();
    const tasks = home.board.tasks.map((task) =>
      task.id === "t-7" ? { ...task, updatedAt: AT } : task,
    );
    const glance = glanceOf({ ...home.board, tasks }, home.cards, AT);
    expect(glance.tasks.map((task) => task.id)).toEqual(["t-7", "t-2", "t-4"]);
  });

  // INF-9261, the captain's "Split by color: ember counts crew working now, cyan the rest": a crewmate waiting for its
  // checks (t-13) or with nothing continuing (t-3) is idle, so it never takes a working row or counts as working,
  // however recently it was written.
  it("gives an idle crewmate, a checks wait included, no working row and no working count", () => {
    const home = focus();
    const written: Record<string, number> = { "t-13": AT, "t-3": AT - 10_000 };
    const tasks = home.board.tasks.map((task) =>
      written[task.id] === undefined ? task : { ...task, updatedAt: written[task.id] as number },
    );
    const glance = glanceOf({ ...home.board, tasks }, home.cards, AT);
    expect(glance.tasks.map((task) => task.id)).toEqual(["t-2", "t-4", "t-7"]);
    expect(glance.working).toBe(6);
  });

  // Issue #1174, the maintainers' change request: the widget's working total is the header's, with a task waiting for
  // a time on the board (t-2, which was working and listed).
  it("counts a task waiting for a time as the header does, and gives it no working row", () => {
    const home = focus();
    const workPosture = { state: "active" as const, reason: "timed-wait" as const };
    const tasks = home.board.tasks.map((task) =>
      task.id === "t-2" ? { ...task, updatedAt: AT, workPosture } : task,
    );
    const glance = glanceOf({ ...home.board, tasks }, home.cards, AT);
    expect(glance.working).toBe(5);
    expect(glance.working).toBe(workingCountsOf(tasks).working);
    expect(glance.tasks.map((task) => task.id)).not.toContain("t-2");
  });

  // INF-7418's review of the combined version: a task resting at Working's end, waiting on others (t-11) or put off by
  // you (t-12), is not working in the count, so it never takes a working row, however recently it was written.
  it("gives a task resting at Working's end no working row, however recently it was written", () => {
    const home = focus();
    const written: Record<string, number> = { "t-11": AT, "t-12": AT - 10_000 };
    const tasks = home.board.tasks.map((task) =>
      written[task.id] === undefined ? task : { ...task, updatedAt: written[task.id] as number },
    );
    const glance = glanceOf({ ...home.board, tasks }, home.cards, AT);
    expect(glance.tasks.map((task) => task.id)).toEqual(["t-2", "t-4", "t-7"]);
    expect(glance.working).toBe(home.pills.working);
  });

  it("says what each card asks, and cuts a long title", () => {
    const home = focus();
    const merge = { kind: "merge" as const, after: "close" as const };
    const cards = [
      { ...home.cards[0], actions: [{ id: "merge", label: "Merge", effect: merge }] },
      {
        ...home.cards[1],
        actions: [
          { id: "red", label: "Red" },
          { id: "green", label: "Green" },
        ],
      },
      {
        ...home.cards[2],
        title: "Which of the three venues should hold the launch week? ".repeat(4),
      },
    ] as Card[];
    const glance = glanceOf(home.board, cards, AT);
    expect(glance.cards.map((card) => card.ask)).toEqual(["merge", "decision", "note"]);
    expect(glance.cards[2]?.title).toHaveLength(GLANCE_TITLE_CUT);
  });
});

const NOTICE = {
  kind: "card" as const,
  cardId: "card-launch-week",
  title: "Plan the launch week",
  body: "Three dates fit; pick one.",
};

/** A glance at its fullest, every title a three-byte character at its cut. */
function widest(): PhonePushGlance {
  const title = "界".repeat(GLANCE_TITLE_CUT);
  return {
    at: AT,
    waiting: 12,
    working: 9,
    open: 15,
    cards: [1, 2, 3, 4].map((n) => ({
      id: `card-${"a".repeat(36)}-${n}`,
      task: `task-${"b".repeat(36)}-${n}`,
      key: `HARBOUR-${1000 + n}`,
      title,
      ask: "decision" as const,
      project: "界".repeat(40),
    })),
    tasks: [1, 2, 3].map((n) => ({
      id: `task-${"c".repeat(36)}-${n}`,
      key: `HARBOUR-${2000 + n}`,
      title,
    })),
  };
}

function sender(glance: () => PhonePushGlance) {
  const phone = {
    token: "5f3c8e1a9b2d4c6e8f0a1b3c5d7e9f1a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e",
    environment: "production" as const,
    grant: `1797811200.${randomBytes(32).toString("base64url")}`,
    key: randomBytes(32).toString("base64url"),
    withdrawals: true as const,
  };
  const posts: { url: string; body: string }[] = [];
  const pushes = new PhonePushes({
    targets: () => [{ deviceId: "phone-1", registration: phone }],
    forget: () => {},
    relay: "https://relay.test/v1/push",
    glance,
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      posts.push({ url: String(url), body: String(init?.body) });
      return new Response(null, { status: 204 });
    }) as typeof fetch,
    onProblem: (text) => {
      throw new Error(text);
    },
  });
  const sealed = (to: string) =>
    posts
      .filter((post) => post.url.endsWith(to))
      .map((post) => phonePushRelayRequestSchema.parse(JSON.parse(post.body)).sealed);
  return { phone, pushes, sealed };
}

describe("the widget's facts in each push", () => {
  it("rides each card push whole, and names fewer rows to keep the largest notice inside Apple's payload", async () => {
    const home = focus();
    let facts = glanceOf(home.board, home.cards, AT);
    const s = sender(() => facts);
    s.pushes.send(NOTICE);
    facts = widest();
    // The largest notice, as the push test sends it: every unit a three-byte character, and a long card id.
    s.pushes.send({
      kind: "card",
      cardId: `card-${"a".repeat(123)}`,
      title: "界".repeat(400),
      body: "界".repeat(NOTICE_BODY_LIMIT),
    });
    await s.pushes.settled();
    const [small, largest] = s.sealed("/v1/push");
    expect(phonePushCardSchema.parse(openText(s.phone.key, small ?? "")).glance).toEqual(
      glanceOf(home.board, home.cards, AT),
    );
    const opened = phonePushCardSchema.parse(openText(s.phone.key, largest ?? ""));
    // Apple takes 4 KB for the whole payload, which the relay builds around the sealed text.
    const apple = JSON.stringify({
      aps: { alert: { body: "A card is ready" }, sound: "default", "mutable-content": 1 },
      sealed: largest,
    });
    expect(Buffer.byteLength(apple)).toBeLessThanOrEqual(APPLE_PAYLOAD_LIMIT);
    expect(opened.body).toBe("界".repeat(NOTICE_BODY_LIMIT));
    // The counts stay; working tasks go before cards.
    expect(opened.glance).toMatchObject({ at: AT, waiting: 12, working: 9, open: 15, tasks: [] });
    expect(opened.glance?.cards.length).toBeLessThan(widest().cards.length);
  });

  it("rides each withdrawal as it is when the withdrawal goes, after every push still to go", async () => {
    let facts: PhonePushGlance = { ...widest(), waiting: 3 };
    const s = sender(() => facts);
    const ids = Array.from(
      { length: 40 },
      (_, at) => `card-${at.toString(16).padStart(8, "0")}-launch`,
    );
    for (const cardId of ids) s.pushes.send({ ...NOTICE, cardId });
    await s.pushes.settled();
    const stage = (seen: boolean) =>
      ids.map(
        (id): Card => ({
          id,
          author: "crewmate",
          priority: 15,
          title: "Plan the launch week",
          meta: "crewmate",
          body: "Three dates fit; pick one.",
          actions: [],
          status: "ready",
          createdAt: 1_000_000,
          currentUpdateSeen: seen,
        }),
      );
    s.pushes.observe(stage(false));
    // The facts change before the cards are seen, so the withdrawal must read them as it goes, not as they were at the push.
    facts = { ...facts, waiting: 2 };
    s.pushes.observe(stage(true));
    await s.pushes.settled();
    const [sealed] = s.sealed("/v1/withdraw");
    const withdrawal = phonePushWithdrawalSchema.parse(openText(s.phone.key, sealed ?? ""));
    expect(withdrawal.cards.map((card) => card.cardId).sort()).toEqual([...ids].sort());
    expect(withdrawal.glance?.waiting).toBe(2);
    const apple = JSON.stringify({ aps: { "content-available": 1 }, sealed });
    expect(Buffer.byteLength(apple)).toBeLessThanOrEqual(APPLE_PAYLOAD_LIMIT);
    // Forty pushes still to go leave room for the counts and some rows, never at their cost.
    expect(withdrawal.glance?.open).toBe(15);
    expect(withdrawal.glance?.tasks.length).toBeLessThan(widest().tasks.length);
  });
});
