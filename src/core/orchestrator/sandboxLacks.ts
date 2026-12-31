import { escapeHtml } from "@shared/cardBodyMarkup";
import { cardWord } from "@shared/cards";
import { KEEP_SANDBOX_OP, LEAVE_SANDBOX_OP } from "@shared/hostOps";
import * as m from "@shared/i18n/messages.generated";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { taskShortTitle } from "@shared/taskTitle";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskService } from "../tasks/taskService";
import type { CrewCore } from "./crewCore";

export const sandboxCardId = (taskId: string) => `card-sandbox-${taskId}`;

/**
 * Whether the app itself chose the cloud sandbox a started task runs in, so
 * the app may take it out again. Only the choice saved at its start says so:
 * a sandbox the person, a parent or the project named leaves none, and one
 * they kept the task in (`WaitMove.stays`) is theirs from then on.
 */
export function automaticSandbox(record: TaskRecord): boolean {
  return (
    record.runsIn === CLOUD &&
    record.placement?.snapshot.computerId === CLOUD &&
    record.shape?.wait_move?.stays !== CLOUD
  );
}

/**
 * A crewmate's word that its cloud sandbox cannot do its task's work, naming
 * what is missing (docs/helper/off-a-cloud-sandbox.md). A task whose
 * sandbox Automatic picked then moves to this computer by itself. Any other
 * waits on one card, since a named sandbox is left only on the person's yes.
 */
export class SandboxLacks {
  constructor(private readonly core: CrewCore) {}

  /** Acts on the word, and answers the crewmate with what comes of it. */
  async said(taskId: string, missing: string): Promise<string> {
    const { tasks } = this.core.options;
    const record = tasks.get(taskId);
    if (!record) return "";
    // i18n-exempt: a receipt served to the crewmate's model, never shown to a person
    if (record.shape?.computer_move)
      return "Your task already leaves its cloud sandbox: end your turn, and it moves once nothing of yours is running.";
    const { moves } = this.core;
    const stays = (why: string) =>
      // i18n-exempt: a receipt served to the crewmate's model, never shown to a person
      `Your task cannot leave its cloud sandbox now: ${why.replace(/[.\s]+$/, "")}. It stays there. Do what you can without what is missing, and report the rest with needs_firstmate.`;
    if (automaticSandbox(record)) {
      const asked = await moves.requestComputerMove(
        taskId,
        RUNS_ON_THIS_MAC,
        "firstmate",
        [],
        false,
        undefined,
        { lacks: missing },
      );
      if (!asked.ok) return stays(asked.text);
      // i18n-exempt: a receipt served to the crewmate's model, never shown to a person
      return "The app picked this cloud sandbox, so your task moves to the first mate's computer by itself, with its files, commits and this conversation. End your turn now, with nothing left running: it moves then, and you go on there.";
    }
    const refused =
      moves.eligibility.moveBlocker(record)?.() ??
      (await moves.eligibility.destinationRefusal(record, RUNS_ON_THIS_MAC, true));
    if (refused) return stays(refused.text);
    this.ask(record, missing);
    // i18n-exempt: a receipt served to the crewmate's model, never shown to a person
    return "This cloud sandbox was named for your task, so the app asked the captain on a card whether to move it. End your turn: you hear their answer, and put up no card of your own for it.";
  }

  private ask(record: TaskRecord, missing: string): void {
    const paragraph = (text: string) => `<p>${escapeHtml(text)}</p>`;
    const card = {
      id: sandboxCardId(record.id),
      taskId: record.id,
      title: m.cardSandboxLacksTitle({ task: taskShortTitle(record) }),
      meta: "",
      body: [
        paragraph(m.cardSandboxLacksMissing({ missing })),
        paragraph(m.cardSandboxLacksMove()),
        paragraph(m.cardSandboxLacksStay()),
      ].join(""),
      actions: [
        {
          id: "move",
          label: m.recordMoveOpen(),
          variant: "primary" as const,
          default: true,
          effect: { kind: "host" as const, op: LEAVE_SANDBOX_OP, arg: record.id },
        },
        {
          id: "stay",
          label: m.cardSandboxLacksKeep(),
          variant: "secondary" as const,
          effect: { kind: "host" as const, op: KEEP_SANDBOX_OP, arg: record.id },
        },
      ],
    };
    this.core.cards.hostCards.raiseHostCard(card);
    this.core.options.tasks.capture.recordCardRaised(record.id, {
      cardId: card.id,
      kind: cardWord(card),
      title: card.title,
      actor: "host",
    });
  }

  /** The person's yes: the task moves as if they had asked from its record. */
  async move(taskId: string): Promise<void> {
    if (!this.open(taskId)) return;
    const asked = await this.core.moves.requestComputerMove(taskId, RUNS_ON_THIS_MAC, "captain");
    if (asked.ok) return;
    this.core.hostOps.reportCardEffectFailure(taskId, new Error(asked.text));
    await this.tell(taskId, asked.text);
  }

  /** The card's other choice: the task goes on in its sandbox. */
  async keep(taskId: string): Promise<void> {
    if (this.open(taskId)) await this.tell(taskId);
  }

  /** The task leaves its sandbox whoever asked, so the card asks nothing any more. */
  leaving(taskId: string): void {
    this.core.cards.hostCards.withdrawHostCard(sandboxCardId(taskId), m.cardSandboxLacksOver());
  }

  private open(taskId: string): boolean {
    const record = this.core.options.tasks.get(taskId);
    return record !== undefined && !TaskService.isClosed(record) && record.runsIn === CLOUD;
  }

  private async tell(taskId: string, refused?: string): Promise<void> {
    await this.core.steer.steerCrewmate(
      taskId,
      { facts: { kind: "sandbox-kept", ...(refused ? { refused } : {}) } },
      "captain",
      { via: "card", cardId: sandboxCardId(taskId) },
    );
  }
}
