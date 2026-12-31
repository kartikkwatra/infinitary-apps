/**
 * Review carefully on a pull request's merge card (INF-562, INF-11293), under
 * the captain's words on INF-21965, "why this card is not carefully reviewed,
 * but also not providing an option for me to start one?": below Careful, a
 * card that asks the captain to merge offers it, whatever left the merge to
 * them, and a card whose merge the app takes offers nothing. Bounded check on
 * a real CrewSupervisor and change delivery (tests/helpers/crewHarnessGit.ts):
 * every combination of the settings, cares, asks_first declarations, merge
 * answers and readings of another direction listed below.
 */

import type { Rigor } from "@shared/rigor";
import type { TaskPolicyEdits } from "@shared/taskPolicies";
import { describe, expect, it, vi } from "vitest";
import {
  completionBody,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { approved, gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { wordsRead } from "../../../tests/helpers/mergeReadings";
import type { ComputerCopiesSide } from "../computers/copies";
import { nativeServing } from "../decisions/decisionModel";
import type { EventScreenModels } from "../decisions/eventScreen";
import { MERGE_DECISION_DEADLINE_MS, type MergeDirection } from "../decisions/mergeQuestion";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { DecisionStore } from "../storage/decisionStore";
import type { SettleLease } from "./settleLocks";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts.md): 150 merge cards in one task, five
// times the slowest setting's fastest run on the Linux check machine (2.8 s), rounded up.
vi.setConfig({ testTimeout: 15_000 });
fakeCrewTimersEachTest();

/** The direction a task set at its start merges under, and the one an answer names. */
const FIXES: MergeDirection = {
  id: "d-meter-fixes",
  text: "In meter, a pull request that only repairs a held batch merges on its own once all its checks pass.",
  revision: 1,
  origin: "captain-turn",
  heard: { from: "turn" },
  scope: "meter",
};
const OTHER = "In meter, ask me before merging any change to the docs.";
/** Recorded while a card waits, so the app reads it for the first time then. */
const NEW = { id: "d-meter-new", text: "In meter, tell me what each merge changed." };

const SETTINGS = ["asks first", "project merges", "set at start"] as const;
const CARES = ["quick", "standard", "reviewed"] as const satisfies readonly Rigor[];
const ANSWERS = ["none", "unsure", "failed", `ask:d:${FIXES.id}`, `merge:d:${FIXES.id}`] as const;
const OTHER_WORDS = ["asks", "bans-some", "bans-all", "unsure", "failed"] as const;

type Offer = {
  asksFirst?: boolean;
  answer?: (typeof ANSWERS)[number];
  /** What the other direction's words say about merging. */
  other?: (typeof OTHER_WORDS)[number];
  /** NEW is recorded just before, and read only once `hear` is called, after the offer ran out of time. */
  unread?: boolean;
  /** Another settle holds the task, so a merge the app takes stays its standing approval. */
  held?: boolean;
};

/** One task that shows merge card after merge card for its pull request, under one setting. */
async function meterTask(setting: (typeof SETTINGS)[number]) {
  let now: Offer | undefined;
  let shown = 0;
  let hear = () => {};
  const heard = new Promise<void>((resolve) => {
    hear = resolve;
  });
  let knowledge: KnowledgeService | undefined;
  const directions = (): MergeDirection[] => [
    FIXES,
    // An id of its own for each reading, since a direction's reading is kept by its words.
    ...(now?.other
      ? [{ ...FIXES, id: `d-meter-${now.other}`, text: `${OTHER} (${now.other})` }]
      : []),
    ...(knowledge?.directions.standing({ kind: "firstmate", origin: "agent", canCreate: false }) ??
      []),
  ];
  const decide: EventScreenModels["decide"] = async (_caller, state, questions) => {
    const direction = String(state.facts.direction ?? "");
    if (direction.includes(NEW.id)) await heard;
    const said = wordsRead(
      questions,
      direction.includes(FIXES.id)
        ? "permits"
        : direction.includes(NEW.id)
          ? "nothing"
          : now?.other,
    );
    if (said) return said;
    const { versions } = nativeServing(questions, "meter-decision-model");
    const failed = now?.answer === "failed";
    return Object.fromEntries(
      Object.keys(questions).map((id) => [
        id,
        id === "merge"
          ? {
              value: failed ? "unsure" : (now?.answer ?? "none"),
              outcome: failed ? ("failed" as const) : ("answered" as const),
              version: versions.merge ?? "",
            }
          : { value: "none", outcome: "answered" as const, version: versions[id] ?? "" },
      ]),
    );
  };
  const h = await approved({
    mergeDecision: (db) => ({
      models: { allowsUse: () => now !== undefined, switchMark: () => 0, decide },
      ledger: new DecisionStore(db),
      words: () => "Repair the held batch",
      directions,
      everyDirection: directions,
    }),
    knowledge: (registry) => {
      knowledge = new KnowledgeService({
        projects: { get: (id) => registry.get(id), list: () => registry.list() },
      });
      return knowledge;
    },
    copiesOf: () =>
      ({
        fileStats: async () => [{ path: "src/meter/batch.ts", status: "M", added: 6, deleted: 2 }],
      }) as unknown as ComputerCopiesSide,
  });
  const edit = (policies: TaskPolicyEdits) =>
    h.tasks.updateFields(h.taskId, { policies }, "firstmate");
  if (setting === "project merges")
    h.repos.configure(h.tasks.get(h.taskId)?.repoId ?? "", { autonomy: true });
  let up = h.card.id;
  let settling: SettleLease | undefined;
  /** The card's buttons, and whether the app holds an approval of its own to merge it. */
  const read = () => {
    const approval = h.authorization();
    return {
      buttons:
        h
          .cards()
          .find((entry) => entry.id === up)
          ?.actions.map((action) => action.id) ?? [],
      appMerges: approval?.status === "standing" && approval.issuer !== "captain",
    };
  };
  const show = async (care: Rigor, { held = true, ...offer }: Offer = {}) => {
    // Ends the approval the app took on the card before, which would refuse this one.
    edit({ autonomy: false });
    settling?.release();
    edit({
      rigor: care,
      ...(setting === "set at start"
        ? {
            autonomy: true,
            autonomyDirection: { id: FIXES.id, revision: FIXES.revision, item: "1" },
          }
        : { autonomy: null }),
    });
    now = offer;
    shown += 1;
    // An open merge card for the same pull request would supersede the app's approval of the next.
    h.supervisor.closeCard(up, { kind: "crewmate", taskId: h.taskId }, "replaced");
    await h.supervisor.steer.steerCrewmate(h.taskId, "show the merge card again");
    if (offer.unread) {
      knowledge?.directions.change({
        op: "add",
        ...NEW,
        scope: h.tasks.get(h.taskId)?.repoId ?? "",
        reason: "The captain said so.",
        heard: { from: "turn" },
      });
      await tick();
    }
    settling = held ? h.supervisor.settling.locks.claim(h.taskId, "merge-pr") : undefined;
    const title = `Ready to merge the batch fix, card ${shown}`;
    const emitted = h.specs[0]?.onCard?.({
      requiredActions: [],
      title,
      body: completionBody(
        `<p>The batch fix is ready, card ${shown}.</p><p data-inf-no-picture>No screen changes.</p>`,
      ),
      actions: [
        {
          id: "merge",
          default: true,
          effect: {
            kind: "merge",
            after: "close",
            ...(offer.asksFirst ? { asksFirst: `d:${FIXES.id}` } : {}),
          },
        },
      ],
    });
    if (offer.unread) await vi.advanceTimersByTimeAsync(MERGE_DECISION_DEADLINE_MS);
    await emitted;
    h.crewmate.finishPrompt();
    for (let i = 0; i < 5; i++) await tick();
    up = h.cards().find((entry) => entry.title === title)?.id ?? "";
    return read();
  };
  const press = (id: string) => h.supervisor.cardActions.act(up, id);
  return { h, show, read, press, hear };
}

/** What a merge card that asks the captain carries below Careful, and at Careful. */
const ASKS = ["discard", "review-carefully", "merge"];
const ASKS_CAREFUL = ["discard", "merge"];

describe("Review carefully on a pull request's merge card", () => {
  it.each(SETTINGS)(
    "is on every card below Careful that asks the captain, and on none the app merges, where the setting is: %s",
    async (setting) => {
      const { h, show } = await meterTask(setting);
      const seen = { asks: 0, appMerges: 0 };
      for (const care of CARES)
        for (const asksFirst of [false, true])
          for (const answer of ANSWERS)
            for (const other of OTHER_WORDS) {
              const { buttons, appMerges } = await show(care, { asksFirst, answer, other });
              seen[appMerges ? "appMerges" : "asks"] += 1;
              expect(
                buttons,
                `${care}, asks first ${asksFirst}, answer ${answer}, other direction ${other}`,
              ).toEqual(appMerges ? [] : care === "reviewed" ? ASKS_CAREFUL : ASKS);
            }
      // Without both ends met, the rule above was checked on one of them only.
      expect(seen.asks).toBeGreaterThan(0);
      expect(seen.appMerges).toBeGreaterThan(0);
      await h.supervisor.disposeAll();
    },
  );

  it("goes with the other buttons once the app merges a card that waited on a direction's first read", async () => {
    const { h, show, read, hear } = await meterTask("project merges");
    expect(await show("standard", { unread: true })).toEqual({ buttons: ASKS, appMerges: false });
    hear();
    await vi.waitFor(() => expect(read()).toEqual({ buttons: [], appMerges: true }));
    await h.supervisor.disposeAll();
  });

  it("keeps the app from merging once pressed while that read is still out", async () => {
    const { h, show, press, hear } = await meterTask("project merges");
    await show("standard", { unread: true, held: false });
    press("review-carefully");
    hear();
    for (let i = 0; i < 20; i++) await tick();
    expect(h.tasks.policiesOf(h.tasks.get(h.taskId))?.rigor.value).toBe("reviewed");
    expect(h.forge.merges).toEqual([]);
    await h.supervisor.disposeAll();
  });

  // A plain Git host keeps no approval, so the app's merge is sent at once and may come back refused.
  it("comes back with the other buttons when the app's own merge is refused", async () => {
    const mergePullRequest = vi.fn(async () => ({
      ok: false,
      text: "Cannot merge: the branch cannot be merged.",
    }));
    const crewmate = fakeCrewmate();
    const { supervisor, tasks, repos, specs, cards } = setup(crewmate, { mergePullRequest });
    const { repo } = await repos.setup({
      kind: "adopt",
      path: gitRepo("meter").dir,
      name: "meter",
    });
    repos.configure(repo.id, { delivery: "direct-pr", autonomy: true, rigor: "quick" });
    const { taskId } = await supervisor.intake.commission({
      title: "Repair the held batch",
      intent: intentOf("repair the held batch"),
      repoId: repo.id,
    });
    await tick();
    crewmate.finishPrompt();
    await tick();
    await specs[0]?.onCard?.({
      requiredActions: [],
      title: "Ready to merge the batch fix",
      body: completionBody("<p>The batch fix passes its checks.</p>"),
      actions: [{ id: "merge", default: true, effect: { kind: "merge", after: "close" } }],
    });
    await vi.waitFor(() => expect(mergePullRequest).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(
        cards()
          .find((card) => card.taskId === taskId)
          ?.actions.map((action) => action.id),
      ).toEqual(ASKS),
    );
    expect(tasks.get(taskId)?.status).not.toBe("done");
    await supervisor.disposeAll();
  });
});
