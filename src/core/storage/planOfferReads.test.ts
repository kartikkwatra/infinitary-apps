import type { PlanChain } from "@shared/planParts";
import type Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { statementsDuring } from "../../../tests/helpers/statementRuns";
import { TaskService } from "../tasks/taskService";

/**
 * The gate sweep's reminder of an unfiled plan and the ready query's hold on
 * a wait for a plan's parts read plans' required-action offers on the main
 * thread (docs/task-graph.md, "An approved plan's chain" and "A wait on a
 * later plan"). A diagnosis of the app's main-thread stalls found both
 * searching finished tasks by status: on a record of 11,432 finished tasks
 * each read took 30 to 42 MB of rows and stalled for up to a second when those
 * pages were out of memory. The record keeps no statistics, so the plan SQLite
 * picks decides which rows a read touches, and these tests read that plan.
 */

const GUARD = {
  id: "guard",
  title: "Add the sign-in guard",
  goal: "Refuse a sign-in the captain has not allowed.",
  needs: [],
};

function record() {
  const db = freshDatabase();
  const tasks = new TaskService({ db });
  const plan = (id: string, title: string, chain?: Partial<PlanChain>) => {
    tasks.create({
      id,
      title,
      prompt: "",
      repoId: null,
      startPolicy: "on-request",
      shape: { kind: "research", deliverable: "answer" },
    });
    tasks.delivery.recordPermissionRecords(id, {
      requiredActionOffer: {
        cardId: `card-${id}`,
        offerId: `offer-${id}`,
        actions: [],
        ...(chain ? { chain: { parts: [GUARD], stepNeeds: {}, ...chain } } : {}),
      },
    });
  };
  const finish = (id: string) =>
    tasks.close(id, { status: "done", reason: "answered", actor: "host" });
  return { db, tasks, plan, finish };
}

/** The plan SQLite made for each statement `read` ran that reads a required-action offer. */
function offerPlans(db: Database.Database, read: () => void): string[][] {
  return statementsDuring(db, read)
    .runs.filter((run) => run.method === "all")
    .filter(({ source }) => source.includes("required_action_offer_json"))
    .map(({ source, args }) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${source}`).all(...args) as { detail: string }[]).map(
        (step) => step.detail,
      ),
    );
}

describe("the reads of a plan's declared chain", () => {
  it("find an approved plan never filed through the unfiled-chain index, never by finished status", () => {
    const { db, tasks, plan, finish } = record();
    try {
      plan("unfiled", "Plan the Gemini sign-in", {});
      plan("filed", "Plan the release notes", {
        filed: { at: 1, tasks: { guard: "unfiled" }, changes: [], parts: [GUARD] },
      });
      plan("reminded", "Plan the phone pairing", { remindedAt: 1 });
      plan("drafting", "Plan the backup schedule", {});
      plan("steps-only", "Plan the Google request");
      for (const id of ["unfiled", "filed", "reminded", "steps-only"]) finish(id);

      let found: string[] = [];
      const plans = offerPlans(db, () => {
        found = tasks.listUnfiledPlans().map((row) => row.id);
      });
      expect(found).toEqual(["unfiled"]);
      expect(plans).toEqual([
        [
          "SEARCH p USING COVERING INDEX task_permissions_unfiled_chain (<expr>=?)",
          "SEARCH t USING INDEX sqlite_autoindex_tasks_1 (id=?)",
        ],
      ]);
    } finally {
      db.close();
    }
  });

  it("hold a wait on an answered plan with parts by seeking the waits' own rows", () => {
    const { db, tasks, plan, finish } = record();
    try {
      plan("unfiled", "Plan the Gemini sign-in", {});
      plan("steps-only", "Plan the Google request");
      tasks.create({ id: "fix", title: "Fix the sign-in page", prompt: "", repoId: null });
      const waiter = tasks.create({
        id: "announce",
        title: "Announce the Gemini sign-in",
        prompt: "",
        repoId: null,
        startPolicy: "when-ready",
      });
      for (const id of ["unfiled", "steps-only", "fix"]) {
        tasks.graph.link(id, waiter.id, "blocks", "firstmate");
        finish(id);
      }

      let held: string[] = [];
      const plans = offerPlans(db, () => {
        held = tasks.graph.awaitingPlanParts(waiter).map((row) => row.id);
      });
      expect(held).toEqual(["unfiled"]);
      expect(plans).toEqual([
        [
          "SEARCH p USING INDEX sqlite_autoindex_task_permissions_1 (task_id=?)",
          "LIST SUBQUERY 1",
          "SCAN json_each VIRTUAL TABLE INDEX 1:",
          "SEARCH t USING INDEX sqlite_autoindex_tasks_1 (id=?)",
        ],
      ]);
    } finally {
      db.close();
    }
  });
});
