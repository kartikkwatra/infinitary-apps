import type { Readable } from "node:stream";
import type { Core } from "@core/index";
import { seedTask } from "@core/tasks/seedTask";
import { clearPhoneCards } from "./phoneCrewCards";

/**
 * INF-5445 piece 2: a decision with two required questions, whose draft the phone shares with every other screen. The core
 * refuses a question the captain answered under its old id or title, so each one after the first (`earlier`) is a new card.
 * When the `request` says it `asks`, the card is on one task: `first` asks its two questions there, and `again` asks them a
 * second time beside the card that asked first, with a third boat to pick.
 */
export async function raiseDraftCard(core: Core, earlier: number, request: Readable) {
  let sent = "";
  for await (const chunk of request) sent += chunk.toString();
  const { asks } = JSON.parse(sent || "{}") as { asks?: "first" | "again" };
  if (asks !== "again") await clearPhoneCards(core);
  const taskId = asks ? surveyTask(core) : undefined;
  const title = earlier ? `Book harbour survey ${earlier + 1}` : "Book the harbour survey";
  const part = "The harbour survey needs two answers before the crew books the boat.";
  // The core names the card itself (`card-fm-` before the id given), and every draft command reads it by that name.
  const cardId = core.services.supervisor.addFirstmateCard({
    id: earlier ? `phone-draft-card-${earlier + 1}` : "phone-draft-card",
    title,
    body: `<p>${part}</p>
              <fieldset data-inf-options-only><legend>Which day should the survey run?</legend>
              <label><input type="radio" name="day" required value="tuesday"> Tuesday</label>
              <label><input type="radio" name="day" required value="thursday"> Thursday</label></fieldset>
              <fieldset data-inf-options-only><legend>Which boat goes out?</legend>
              <label><input type="radio" name="boat" required value="pilot"> The pilot boat</label>
              <label><input type="radio" name="boat" required value="launch"> The survey launch</label>${
                asks === "again"
                  ? `
              <label><input type="radio" name="boat" required value="tug"> The tug</label>`
                  : ""
              }</fieldset>`,
    ...(taskId ? { taskId } : {}),
    actions: [
      { id: "book", label: "Book the survey", default: true },
      { id: "wait", label: "Not now" },
    ],
  });
  core.services.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
  if (asks) core.services.supervisor.cards.showOpenCard(cardId);
  core.services.supervisor.cards.flushBroadcast();
  return { title, part, cardId };
}

/** The task whose question the first mate asks twice. */
function surveyTask(core: Core): string {
  const id = "phone-draft-survey";
  const { tasks } = core.services;
  if (!tasks.get(id)) seedTask(tasks, { id, title: "Plan the harbour survey", status: "idle" });
  return id;
}

/** Its author withdraws the draft card after the captain saw it, so it stays on Home, ended, with what they entered. */
export function withdrawDraftCard(core: Core, cardId: string) {
  const { supervisor } = core.services;
  supervisor.cards.seen(cardId, supervisor.cards.shown(cardId)!.offerId!);
  supervisor.closeCard(
    cardId,
    { kind: "firstmate" },
    "The harbour office moved the survey, so I will ask again",
  );
  supervisor.cards.flushBroadcast();
  return { cardId };
}

/** Whether the draft card stands ended, and put aside, on the stack the phone reads. */
export function draftCardPlace(core: Core, cardId: string) {
  const { ended } = core.services.supervisor.cards;
  const card = ended.stack().find((entry) => entry.id === cardId);
  return { ended: card?.ended !== undefined, aside: card?.minimized === true };
}

/** The replies the captain sent under the draft card. */
export const draftCardReplies = (core: Core, cardId: string) => ({
  replies: core.services.supervisor.cards
    .thread(cardId)
    .messages.filter((message) => message.who === "captain"),
});
