import type { FilledAnswer } from "@shared/plugins/bridge";
import { useEffect, useRef } from "react";
import type { FrameController } from "../plugins/frames/frameController";

type ShownBody = {
  controllerRef: React.RefObject<FrameController | null>;
  /** Whether the shell takes this body's readings now: one the stage prepared waits until its card is shown. */
  admitted: () => boolean;
};

/**
 * The bodies mounted for each card, so another window's change to a card's
 * draft reaches every body already showing or preparing it
 * (docs/card-authoring.md, "Unsent picks follow you"). A body born later
 * takes the draft at its birth, from the shell's `cardAnswers`.
 */
const shown = new Map<string, Set<ShownBody>>();

/**
 * Applies another window's answers, or this one's Clear, to every body
 * mounted for the card: true when one took them whose next reading the shell
 * takes, which then carries them. A body that has not read its form, or whose
 * readings still wait, is no reason to leave an answer out of the shell's own.
 */
export function fillShownBodies(cardId: string, answers: FilledAnswer[]): boolean {
  let took = false;
  for (const { controllerRef, admitted } of shown.get(cardId) ?? [])
    if (controllerRef.current?.fill(answers) && admitted()) took = true;
  return took;
}

export function useDraftFill(
  cardId: string | undefined,
  controllerRef: React.RefObject<FrameController | null>,
  admit: (() => boolean) | undefined,
): void {
  const admitRef = useRef(admit);
  admitRef.current = admit;
  useEffect(() => {
    if (!cardId) return;
    const bodies = shown.get(cardId) ?? new Set();
    const body = { controllerRef, admitted: () => admitRef.current?.() ?? true };
    bodies.add(body);
    shown.set(cardId, bodies);
    return () => {
      bodies.delete(body);
      if (bodies.size === 0 && shown.get(cardId) === bodies) shown.delete(cardId);
    };
  }, [cardId, controllerRef]);
}
