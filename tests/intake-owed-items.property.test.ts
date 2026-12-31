/**
 * What owed-items.mjs keeps true whatever a round holds (docs/outside-intake.md, "What a round
 * lists" and "The list"): over generated rounds, each owed item sits in exactly one batch and
 * nothing else does, and over every short history of an issue, a workflow comment left unread
 * changes nothing. Single cases are tests/intake-owed-items.test.ts's.
 */

import { describe, expect, it } from "vitest";
import type { SavedComment, SavedItem } from "../scripts/intake/owed-items.mjs";
import { BATCH_SIZE, botCommentsToRead, owedItems } from "../scripts/intake/owed-items.mjs";
import { comment, crew, item, PERMISSIONS } from "./helpers/savedReads";

describe("owed-items.mjs property (fixed seed): every owed item lands in exactly one batch, and nothing else", () => {
  // Rule, from docs/outside-intake.md, "What a round lists": on the day's first round, an open item
  // is listed exactly when it is not waiting on its author, not opened by an automation account or
  // (outside `from-app`) by an account that can write, not in flight, and it has no crew reply, its
  // newest outside act is newer than the crew's newest reply, or it is an accepted pull request; each
  // listed item sits in exactly one batch of at most 20, the no-reply ones before the rest.
  function mulberry32(seed: string) {
    let h = 2166136261;
    for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
    let a = h >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const SEED = "inf-11460-owed-items-v1";
  const ROUNDS = 400;

  it(`holds over ${ROUNDS} generated rounds (seed ${SEED})`, () => {
    const rand = mulberry32(SEED);
    const chance = (p: number) => rand() < p;
    const base = Date.parse("2026-11-20T00:00:00Z");
    const iso = (hours: number) => new Date(base + hours * 3_600_000).toISOString();
    const writers = ["maintainer-1", "maintainer-2"];
    let listedTotal = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const count = Math.floor(rand() * 70);
      const open: SavedItem[] = [];
      const comments: SavedComment[] = [];
      const pulls: { number: number; head: { sha: string } }[] = [];
      const pushes: { head_sha: string; created_at: string }[] = [];
      const inFlight: number[] = [];
      const expected = new Map<number, "fresh" | "follow">();
      for (let n = 1; n <= count; n++) {
        const created = Math.floor(rand() * 400);
        const byWriter = chance(0.1);
        const bot = !byWriter && chance(0.05);
        const labels = [chance(0.5) ? "bug" : "idea"];
        if (chance(0.1)) labels.push("waiting on author");
        if (chance(0.15)) labels.push("from-app");
        const pull = chance(0.3);
        if (pull && chance(0.3)) labels.push("accepted");
        const acts: { at: number; crew: boolean }[] = [];
        for (let c = Math.floor(rand() * 5); c > 0; c--) {
          const at = created + 1 + Math.floor(rand() * 100);
          const isCrew = chance(0.5);
          const who = isCrew
            ? writers[Math.floor(rand() * 2)]!
            : chance(0.2)
              ? "dependabot[bot]"
              : `reporter-${n}-${c}`;
          const botComment = who.endsWith("[bot]");
          comments.push(
            comment(n, iso(at), who, isCrew ? "MEMBER" : "NONE", botComment ? "Bot" : "User"),
          );
          if (!botComment) acts.push({ at, crew: isCrew });
        }
        const author = byWriter ? "maintainer-2" : bot ? "renovate[bot]" : `reporter-${n}`;
        open.push(
          item(n, iso(created), {
            author,
            association: byWriter ? "MEMBER" : "NONE",
            type: bot ? "Bot" : "User",
            labels,
            pull,
            comments: comments.filter((c) => c.issue_url!.endsWith(`/issues/${n}`)).length,
          }),
        );
        if (pull) {
          const sha = n.toString(16).padStart(40, "0");
          pulls.push({ number: n, head: { sha } });
          if (chance(0.4)) {
            const at = created + Math.floor(rand() * 100);
            pushes.push({ head_sha: sha, created_at: iso(at) });
            acts.push({ at, crew: false });
          }
        }
        const flying = chance(0.1);
        if (flying) inFlight.push(n);
        // The expected answer, worked out from the rule's words over what was generated.
        if (
          labels.includes("waiting on author") ||
          bot ||
          (byWriter && !labels.includes("from-app")) ||
          flying
        )
          continue;
        const crewTimes = acts.filter((a) => a.crew).map((a) => a.at);
        const outsideTimes = acts.filter((a) => !a.crew).map((a) => a.at);
        const newestCrew = crewTimes.length ? Math.max(...crewTimes) : null;
        const newestOutside = outsideTimes.length ? Math.max(...outsideTimes) : null;
        if (newestCrew === null) expected.set(n, "fresh");
        else if (
          (newestOutside !== null && newestOutside > newestCrew) ||
          (pull && labels.includes("accepted"))
        )
          expected.set(n, "follow");
      }
      const result = owedItems({
        since: null,
        open,
        comments,
        pulls,
        pushes,
        inFlight,
        permissions: { "maintainer-1": "admin", "maintainer-2": "write" },
      });
      const flat = result.batches.flat();
      expect(new Set(flat).size, `round ${round}: an item sits in two batches`).toBe(flat.length);
      expect(
        result.batches.every((b) => b.length > 0 && b.length <= BATCH_SIZE),
        `round ${round}: batch size`,
      ).toBe(true);
      expect(
        [...flat].sort((a, b) => a - b),
        `round ${round}: listed set`,
      ).toEqual([...expected.keys()].sort((a, b) => a - b));
      const firstFollow = flat.findIndex((n) => expected.get(n) === "follow");
      if (firstFollow >= 0)
        expect(
          flat.slice(firstFollow).every((n) => expected.get(n) === "follow"),
          `round ${round}: lane order`,
        ).toBe(true);
      listedTotal += flat.length;
    }
    // The generator reaches the interesting cases: many rounds list several batches.
    expect(listedTotal).toBeGreaterThan(ROUNDS * 10);
  });
});

describe("owed-items.mjs property (every case): a workflow comment left unread never changes the list", () => {
  // Rule, from docs/outside-intake.md, "The list": the comments `botCommentsToRead` leaves out are
  // those whose first line cannot change what the round lists. So for every issue of up to three
  // comments by its reporter, the crew or the workflow account, under each author and label the
  // rules name, the listing with every reply of that account known equals the one with only the
  // asked ones known.
  const NOW = Date.parse("2026-12-26T21:00:00Z");
  const iso = (hour: number) => new Date(NOW + (hour - 100) * 3_600_000).toISOString();
  const KINDS = ["reporter", "crew", "reply", "note"] as const;
  const histories = [0, 1, 2, 3].flatMap((length) =>
    Array.from({ length: KINDS.length ** length }, (_, code) =>
      Array.from({ length }, (_, i) => KINDS[Math.floor(code / KINDS.length ** i) % KINDS.length]!),
    ),
  );
  const LABELS = [
    [],
    ["accepted"],
    ["waiting on author"],
    ["needs reproduce"],
    ["needs maintainer"],
    ["pr-welcome"],
    ["listing report"],
    ["from-app"],
  ];
  const AUTHORS = [
    { author: "reporter-9" },
    { author: "maintainer-1", association: "OWNER" },
    { author: "github-actions[bot]", type: "Bot" },
  ];

  it("holds for every history, label, author, window and GitHub setting", () => {
    let cases = 0;
    let unread = 0;
    let asked = 0;
    for (const history of histories)
      for (const labels of LABELS)
        for (const who of AUTHORS)
          for (const since of [null, iso(15)])
            for (const sends of [true, false])
              for (const news of [[], [{ number: 9, at: iso(25) }]]) {
                const open = [item(9, iso(0), { ...who, labels, comments: history.length })];
                const known = history.map((kind, i) => {
                  const at = iso(10 * (i + 1));
                  if (kind === "reporter") return comment(9, at, "reporter-9");
                  if (kind === "crew") return crew(9, at);
                  const bot = comment(9, at, "github-actions[bot]", "NONE", "Bot");
                  return { ...bot, id: i + 1, ...(kind === "reply" ? { crewReply: true } : {}) };
                }) as SavedComment[];
                const comments = known.filter((c) => since === null || c.created_at >= since);
                const ask = new Set(
                  botCommentsToRead({ open, comments, permissions: PERMISSIONS }),
                );
                const listed = (seen: SavedComment[]) =>
                  owedItems({
                    since,
                    open,
                    comments: seen,
                    permissions: PERMISSIONS,
                    local: { now: NOW, sends, news },
                  });
                const partly = comments.map(({ crewReply, ...c }) =>
                  crewReply && ask.has(c.id!) ? { ...c, crewReply } : c,
                );
                expect(
                  listed(partly),
                  JSON.stringify({ history, labels, who, since, sends, news }),
                ).toEqual(listed(comments));
                asked += ask.size;
                unread += comments.filter((c) => c.id && !ask.has(c.id)).length;
                cases++;
              }
    expect(cases).toBe(histories.length * LABELS.length * AUTHORS.length * 8);
    expect(Math.min(asked, unread)).toBeGreaterThan(1000);
  });
});
