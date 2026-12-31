/**
 * Formal verification (bounded check). The rule, from an outside report of a
 * task that closed and lost the action its card still offered, and the
 * captain's pick on its plan ("The card stays, marked ended, until you close
 * it"):
 * "When a task closes, a card stays marked ended exactly when it asked the
 * captain something, they had seen it and had it in front of them, and the
 * close neither answered it nor was their own Drop task. A merge asks nothing
 * once the work merged, and the app's own cards never stay. The line says how
 * the task ended, one Close takes the card down, and the first mate's
 * sentence puts no second card up."
 * And the captain's later pick ("Keep any crew card that holds something
 * unsent"): "Any crew card stays marked ended, wherever it stood, while it
 * holds words the captain typed and never sent, but after their own Drop
 * task; one that asked nothing says only that its task closed, and one kept
 * for its words alone never stands in for the closing note." Words a Not until
 * choice carried to the author are sent (INF-19801's approved plan: "Picks
 * already sent with a reply ... do not count").
 *
 * Every reason a task closes with, under each way it closes, for each kind of
 * card, each way the captain had met it, with and without words typed on it,
 * runs on the real close
 * (`closeAndPurge`, `retireTaskCards`, `placeOutcome`), card stack and task
 * record. `STAYS` and `LINE` are typed from the rule.
 */
import type { Card, CardAction } from "@shared/cards";
import { PUT_OFF_BY_REPLY_ACTION_ID } from "@shared/endedCard";
import { type KeptCardDraft, keptDraftOfAnswers } from "@shared/putOff";
import { type TaskClosedReason, taskClosedReasonSchema } from "@shared/tasks";
import { expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  SETTLE_MERGE,
  setup,
} from "../../../tests/helpers/crewHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { TaskDelivery } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { standsForClose } from "./endedWithTask";

fakeCrewTimersEachTest();

const CHOOSE: CardAction[] = [
  { id: "yes", label: "Yes", default: true },
  { id: "no", label: "No" },
];
const MERGE: CardAction[] = [{ id: "merge", label: "Merge", default: true, effect: SETTLE_MERGE }];

/** Whether each kind of card stays once its captain had seen it. */
const STAYS = {
  "a crewmate's decision": "always",
  "the first mate's decision": "always",
  "its reviewer's question": "always",
  "a merge card": "unless merged",
  "the app's approval to send": "never",
  "a note": "never",
} as const;
type Kind = keyof typeof STAYS;
const KINDS = Object.keys(STAYS) as Kind[];

/** How the captain had met the card when the task closed. */
const MET = [
  "never seen",
  "seen",
  "seen, then put aside",
  "put aside, then put off by their reply",
  "seen, then put off by a choice that sent a pick",
] as const;
type Met = (typeof MET)[number];

const WORDS = "Only if the boat is back";
const PICKED = [{ name: "day", values: ["friday"], labels: ["Friday"], changed: true }];

/** Who closed the task, and how. */
const CLOSERS = [
  { how: "the app", actor: "host" },
  { how: "the first mate, with a sentence", actor: "firstmate" },
  { how: "the captain's Drop task", actor: "captain", data: { via: "task-card" } },
  { how: "the captain, on something else", actor: "captain" },
] as const;

const CASES = MET.flatMap((met) =>
  [false, true].flatMap((typed) => KINDS.map((kind) => [met, typed, kind] as const)),
);

const MERGED: readonly TaskClosedReason[] = ["merged", "landed", "released"];
const DROPPED: readonly TaskClosedReason[] = ["cancelled", "discarded", "failed", "superseded"];

const LINE: Record<TaskClosedReason, string> = {
  landed: "merged",
  merged: "merged",
  released: "was released",
  answered: "finished",
  settled: "closed",
  finished: "finished",
  cancelled: "was dropped",
  discarded: "was dropped",
  failed: "failed",
  superseded: "closed",
};
const SENTENCE = "The charts moved to the new site.";

const cardOf = (kind: Kind, id: string, taskId: string, at: number): Card => ({
  id,
  taskId: kind === "its reviewer's question" ? `${taskId}r` : taskId,
  ...(kind === "its reviewer's question" ? { reviewTaskId: `${taskId}r` } : {}),
  author:
    kind === "the first mate's decision"
      ? "firstmate"
      : kind === "the app's approval to send"
        ? "host"
        : "crewmate",
  priority: 50,
  title: kind,
  meta: "",
  body: "<p>Choose one.</p>",
  actions: kind === "a note" ? [] : kind === "a merge card" ? MERGE : CHOOSE,
  status: "ready",
  createdAt: at,
});

const sendAsk = (card: Card) =>
  ({
    id: `ask-${card.id}`,
    at: card.createdAt,
    kind: "integration",
    integration: "notes",
    connection: card.id,
    place: "Notes",
    action: "publish",
    effect: "sends",
    input: {},
    card: card.id,
  }) as unknown as NonNullable<TaskDelivery["writeAsks"]>[number];

it.each(taskClosedReasonSchema.options)(
  "keeps each seen question and each crew card with unsent words marked ended, and no other card, for every card and closer of a task closed as %s",
  async (reason) => {
    const { supervisor, tasks, cardDrafts } = setup(fakeCrewmate());
    const { cards } = supervisor;
    let closes = 0;
    let stayed = 0;
    for (const closer of CLOSERS)
      for (const [met, typed, kind] of CASES) {
        await freeSpentMemory();
        const id = `t${closes++}`;
        const at = `${reason}, closed by ${closer.how}, holding ${kind}, ${met}${typed ? ", with words typed" : ""}`;
        const task = seedTask(tasks, { id, title: "Publish the charts", status: "idle" });
        tasks.capture.openAsk({ id: `ask-${id}`, text: "publish the charts" });
        tasks.capture.attachAsk(`ask-${id}`, id, "tool:spawn_crewmate");
        tasks.capture.closeAsk(`ask-${id}`, "closed");
        if (kind === "its reviewer's question")
          seedTask(tasks, { id: `${id}r`, title: "Review it", status: "idle", parentId: id });
        const card = cardOf(kind, `card-${id}`, id, 1_000 + closes);
        if (card.author === "host") seedDelivery(tasks, id, { writeAsks: [sendAsk(card)] });
        cards.put(card);
        meet(
          cards,
          card,
          met,
          () => {
            if (typed)
              cardDrafts.change(card.id, {
                since: 0,
                lifecycle: cards.shown(card.id)?.lifecycleId as string,
                words: WORDS,
              });
          },
          () => cardDrafts.kept(card.id),
        );

        supervisor.settling.closing.closeAndPurge([id], () =>
          tasks.close(id, {
            status: DROPPED.includes(reason) ? "dropped" : "done",
            reason,
            actor: closer.actor,
            data: {
              ...("data" in closer ? closer.data : {}),
              ...(closer.actor === "firstmate" ? { closingSentence: SENTENCE } : {}),
            },
          }),
        );
        cards.retireTaskCards(id, reason);
        // The app closes a review right after the work it reads (`retireDeliveryChildren`).
        if (kind === "its reviewer's question") {
          supervisor.settling.closing.closeAndPurge([`${id}r`], () =>
            tasks.close(`${id}r`, { status: "dropped", reason: "superseded", actor: "host" }),
          );
          cards.retireTaskCards(`${id}r`, "superseded");
        }

        const own = closer.how === "the captain's Drop task" && reason === "cancelled";
        const asked =
          STAYS[kind] === "always" || (STAYS[kind] === "unless merged" && !MERGED.includes(reason));
        const seen = met === "seen" && !own && asked;
        // The choice sent the words typed with its pick.
        const unsent = typed && met !== "seen, then put off by a choice that sent a pick";
        const stays = seen || (unsent && !own && kind !== "the app's approval to send");
        const said = closer.actor === "firstmate" ? ` Your first mate: “${SENTENCE}”` : "";
        expect(
          cards.ended.stack().map((up) => [up.id, up.actions.length, up.ended?.line]),
          at,
        ).toEqual(
          stays
            ? [
                [
                  card.id,
                  0,
                  asked
                    ? `${task.key} ${LINE[reason]} before you answered, so nothing here was done.${said}`
                    : `This card ended when ${task.key} closed. Nothing on it waits on you.${said}`,
                ],
              ]
            : [],
        );
        expect(standsForClose(cards.ended, tasks, id, false), at).toBe(seen);
        expect(cardDrafts.of(card.id).words, at).toBe(stays && typed ? WORDS : "");
        if (seen) {
          const closed = tasks.get(id);
          if (!closed) throw new Error(`${id} left no record`);
          supervisor.settling.closing.placeOutcome(closed, reason, closer.actor, SENTENCE);
          expect(
            cards.ended.stack().map((up) => up.id),
            `${at}, its outcome placed`,
          ).toEqual([card.id]);
        }
        if (stays) {
          stayed++;
          supervisor.pressNote(card.id);
          expect(cards.ended.stack(), `${at}, closed`).toEqual([]);
        }
      }
    // 4 closers, 5 ways met, with words and without, 6 kinds of card; so no case was left out.
    expect(closes).toBe(240);
    const kinds = MERGED.includes(reason) ? 3 : 4;
    // Seen without words, each kind that asks; with them, the 5 kinds the crew writes, each way met but the choice.
    expect(stayed).toBe((kinds + 5 * 4) * (reason === "cancelled" ? 3 : 4));
  },
  60_000,
);

function meet(
  cards: ReturnType<typeof setup>["supervisor"]["cards"],
  card: Card,
  met: Met,
  type: () => void,
  kept: () => KeptCardDraft | undefined,
) {
  if (met === "never seen") return type();
  const offer = cards.shown(card.id)?.offerId;
  if (!offer) throw new Error(`${card.title} is not on the stage`);
  cards.seen(card.id, offer);
  type();
  // A put-off keeps the draft its opening leaves, read before the resolve deletes it.
  const draft = kept();
  if (met === "seen, then put aside" || met === "put aside, then put off by their reply")
    cards.setMinimized(card.id, true);
  if (met === "put aside, then put off by their reply")
    cards.resolve(
      card,
      PUT_OFF_BY_REPLY_ACTION_ID,
      PUT_OFF_BY_REPLY_ACTION_ID,
      undefined,
      "crewmate",
      undefined,
      () => cards.putOffs.keep(card, PUT_OFF_BY_REPLY_ACTION_ID, { kind: "word" }, draft),
      { by: "crewmate", putOff: { line: "Put off by your reply." } },
    );
  if (met === "seen, then put off by a choice that sent a pick")
    cards.resolve(card, "later", "later", undefined, "captain", undefined, () =>
      cards.putOffs.keep(card, "later", { kind: "word" }, keptDraftOfAnswers(PICKED, undefined)),
    );
}
