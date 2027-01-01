import { setImmediate } from "node:timers";
import type { Card } from "@shared/cards";
import { atOnce, inTurns, type Parts, type TurnOptions } from "../turnParts";
import type { CardServiceHost } from "./cardStackTypes";
import type { CardStage } from "./cardStage";
import { openReviewQuestions, reviewedTaskOf } from "./reviewCard";
import {
  type MergeBehind,
  settleCardFacts,
  settleFactsOwners,
  settleFactsTargetOf,
} from "./settleCardFacts";
import { withMergeLine } from "./settleWords";

/**
 * A card's host facts, kept in step with the task record (`CardService`'s
 * `refreshSettleFacts`): the fact strip, the words of the merge a card names
 * and a story note's merge line.
 */
export class CardFactsRefresh {
  /** The reading each merge card behind its change was last handed on at (`mergeFellBehind`). */
  private readonly toldBehind = new Map<string, string>();
  private stopped = false;
  constructor(
    private readonly host: CardServiceHost,
    private readonly cards: Map<string, Card>,
    private readonly stage: CardStage,
    private readonly seams: {
      othersOpen: (taskId: string, except: string | undefined) => boolean;
      scheduleBroadcast: () => void;
    },
  ) {}

  refresh(taskIds?: readonly string[]): void {
    this.host.tasks.readProjection(() => atOnce(this.parts(taskIds)));
  }

  /**
   * Every open card, over turns of the main thread: in one stretch the
   * minute's pass froze the app once some 65 cards were open (INF-23491).
   * Each turn reads in a projection of its own, since the record may change
   * between them, and `turn` runs each one.
   */
  refreshInTurns(turn: NonNullable<TurnOptions["turn"]>): Promise<void> {
    return inTurns(this.parts(), {
      turn: (run) => turn(() => this.host.tasks.readProjection(run)),
      // Node's own, which a test's fake timers leave.
      nextTurn: setImmediate,
    });
  }

  /** Ends a pass that rests between turns: the record may close before its next one. */
  stop(): void {
    this.stopped = true;
  }

  private *parts(taskIds?: readonly string[]): Parts<void> {
    const ownerFor = settleFactsOwners();
    let changed = false;
    const fellBehind = new Map<string, MergeBehind>();
    const refreshed = (card: Card): Card => {
      // A reviewer's own Review finding card draws its builder's facts (INF-4338).
      const taskId = reviewedTaskOf(card, this.host.tasks) ?? card.taskId;
      if (!taskId || (taskIds && !taskIds.includes(taskId))) return card;
      const line = this.host.mergedLine?.(card);
      if (line) {
        const body = withMergeLine(card.body, line);
        if (body !== card.body) card = { ...card, body };
      }
      return settleCardFacts(card, {
        facts: (part) => {
          const record = this.host.tasks.get(taskId);
          const target = settleFactsTargetOf(card, record);
          const read = () => this.host.settleFacts(taskId, part, target);
          return record
            ? this.host.tasks.projectedFact(record, ownerFor(part, target), read)
            : read();
        },
        othersOpen: () => this.seams.othersOpen(taskId, card.id),
        mergeLabel: (shown) => this.host.mergeLabel?.(shown),
        sendOnlyRound: (shown) => this.host.sendOnlyRound?.(shown),
        mergeAnyway: (shown) => this.host.mergeAnyway?.(shown),
        mergeWithoutApproval: (shown) => this.host.mergeWithoutApproval?.(shown),
        ...(this.host.mergeBehind
          ? {
              behind: (shown: Card) => {
                const behind = this.host.mergeBehind?.(shown);
                if (behind) fellBehind.set(shown.id, behind);
                return behind;
              },
            }
          : {}),
        followups: () => this.host.followupNotice(taskId),
        reviewQuestions: () =>
          openReviewQuestions(this.cards.values(), taskId, this.host.tasks).map(
            (question) => question.title,
          ),
      });
    };
    for (const [id, card] of this.cards) {
      const next = refreshed(card);
      if (next !== card) {
        this.cards.set(id, next);
        this.host.cardStore.upsert(next);
        changed = true;
      }
      const { shown } = this.stage.of(next);
      if (shown) {
        const nextShown = refreshed(shown);
        if (nextShown !== shown) {
          this.stage.hold(next, { shown: nextShown });
          changed = true;
        }
      }
      // Before the rest: after it, a newer reading may already be told.
      this.tellBehind(fellBehind);
      fellBehind.clear();
      yield;
      if (this.stopped) return;
    }
    if (changed) this.seams.scheduleBroadcast();
  }

  /**
   * Hands on the cards behind their change. The redraw or wake writes, so it
   * runs once this read is over, and once per card and reading: what it
   * writes runs this pass again.
   */
  private tellBehind(fellBehind: ReadonlyMap<string, MergeBehind>): void {
    const tell = this.host.mergeFellBehind;
    for (const [id, behind] of fellBehind) {
      const reading = `${behind.why}:${behind.shown}:${behind.current}:${behind.newest}:${behind.published}`;
      if (this.toldBehind.get(id) === reading) continue;
      this.toldBehind.set(id, reading);
      if (tell)
        queueMicrotask(() => {
          if (this.cards.has(id)) tell(id, behind);
        });
    }
  }
}
