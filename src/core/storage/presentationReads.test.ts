import type { Card } from "@shared/cards";
import { expect, it } from "vitest";
import { statementsDuring } from "../../../tests/helpers/statementRuns";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { CardStore } from "./cardStore";
import { openInMemoryDatabase } from "./db";
import { INBOX_ATTEMPT_MAX, InboxStore } from "./inboxStore";

it("reuses unchanged presentation inputs and rereads each affected lane, card and relationship", () => {
  const db = openInMemoryDatabase();
  const now = () => 5000;
  const tasks = new TaskService({ db, now, strict: true });
  const inbox = new InboxStore(db, { now });
  const cards = new CardStore(db);
  const card: Card = {
    id: "question",
    taskId: "work",
    author: "crewmate",
    priority: 30,
    title: "What next?",
    meta: "crewmate",
    body: "Which version?",
    actions: [],
    status: "ready",
    createdAt: now(),
  };
  const read = (since: number) => ({
    waiting: cards.awaitingAuthor(card.id),
    delayed: cards.listPutOff().length,
    failures: inbox.holds.outage("work").failures,
    stuck: inbox.holds.stuck("work"),
    pending: inbox.deliverable("work", INBOX_ATTEMPT_MAX, since).map((row) => row.id),
    blockers: tasks.graph.linksTo("work").map((link) => link.fromId),
    children: tasks.graph.openChildren("work").map((child) => child.id),
    report: tasks.turns.newestReportWait("work")?.at,
  });
  const check = (since = 0) => {
    const fresh = read(since);
    const pass = () => tasks.readProjection(() => tasks.presentationReads(() => read(since)));
    const first = statementsDuring(db, pass);
    const repeat = statementsDuring(db, pass);
    expect(first.result).toEqual(fresh);
    expect(repeat.result).toEqual(fresh);
    return { fresh, first: first.runs.length, repeat: repeat.runs.length };
  };
  try {
    seedTask(tasks, { id: "work", title: "Work", status: "idle" });
    cards.upsert(card);
    const initial = check();
    expect(initial.repeat).toBeLessThan(initial.first);
    const id = inbox.enqueue("work", "Reply");
    expect(check(100_000).fresh.pending).toEqual([]);
    expect(check().fresh.pending).toEqual([id]);
    inbox.markDelivered([id]);
    inbox.holds.releaseAfterProviderFailure([id]);
    cards.upsert({ ...card, awaiting: "answer" });
    seedTask(tasks, { id: "child", parentId: "work", title: "Part", status: "queued" });
    seedTask(tasks, { id: "other", title: "Other", status: "queued" });
    tasks.graph.link("other", "work", "blocks", "host");
    tasks.turns.recordReport("work", { text: "Reviewing." });
    const changed = check();
    expect(changed.fresh).toMatchObject({
      waiting: true,
      failures: 1,
      blockers: ["other"],
      children: ["child"],
      report: now(),
    });
    expect(() =>
      db.transaction(() => {
        cards.resolve(card.id, "done");
        expect(tasks.presentationReads(() => cards.awaitingAuthor(card.id))).toBe(false);
        throw new Error("roll back");
      })(),
    ).toThrow("roll back");
    expect(check().fresh.waiting).toBe(true);
    cards.resolve(card.id, "done");
    cards.keepPutOff(card.id, {
      action: "later",
      at: now(),
      task: "work",
      until: { kind: "word" },
    });
    expect(check().fresh.delayed).toBe(1);
    cards.keepPutOff(card.id, undefined);
    inbox.holds.endOutage("work");
    tasks.graph.unlink("other", "work", "blocks", "host");
    tasks.close("child", { status: "dropped", reason: "cancelled", actor: "captain" });
    const cleared = check();
    expect(cleared.fresh).toMatchObject({
      waiting: false,
      delayed: 0,
      failures: 0,
      blockers: [],
      children: [],
    });
    console.info(JSON.stringify({ initial, changed, cleared }));
  } finally {
    db.close();
  }
});
