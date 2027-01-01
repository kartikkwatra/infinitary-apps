import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import {
  directionAsksIn,
  directionRefKey,
  KNOWLEDGE_STANDING_WORDS,
  type KnowledgeDirectionRef,
  type KnowledgeRef,
  type KnowledgeRefs,
  knowledgeIdsIn,
} from "@shared/knowledge";
import type { FrameEntryPoint, FrameEntryRef } from "@shared/plugins/bridge";
import { useEffect, useMemo, useState } from "react";
import { focusPanelCard } from "../app/shellCommands";
import {
  openKnowledgeDirection,
  openKnowledgeEntry,
  useKnowledgeHere,
} from "../plugins/point/openKnowledge";
import { taskPeek } from "../plugins/point/taskPeek";
import { appReadExecutor } from "../plugins/reads/appExecutor";
import { framedKeyBoxes } from "./taskLinks";

/**
 * The knowledge a card body cites (docs/knowledge.md, "References in an
 * answer"; the design skill's ResponseCard, "Knowledge references in a
 * body"): `refs` are the entry ids the body writes that name an entry the
 * window reads, as the bridge links them - each with the words its reference
 * is read by and the mark its standing takes. Which findings an answer
 * relies on is its author's call: the app links what the body writes and
 * guesses nothing. The standing directions it names are linked beside them
 * (docs/knowledge.md, "Directions a card names").
 */
export type KnowledgeLinks = {
  refs: readonly FrameEntryRef[];
  /** The entry an id names, as the window read it. */
  entry: (id: string) => KnowledgeRef | undefined;
  /** The direction an id names, at the revision its host line read when it named one. */
  direction: (id: string, revision?: number) => KnowledgeDirectionRef | undefined;
};

const NONE: readonly KnowledgeRef[] = [];
const NO_DIRECTIONS: readonly KnowledgeDirectionRef[] = [];

export function referenceLabel(ref: KnowledgeRef): string {
  const named = { id: ref.id, title: ref.title.replace(/[.\s]+$/, "") };
  const kind =
    ref.kind === "finding" ? m.cardKnowledgeFindingRef(named) : m.cardKnowledgeConceptRef(named);
  const standing = ref.standing
    ? `${FACT_GAP}${KNOWLEDGE_STANDING_WORDS[ref.standing]}`
    : ref.retired
      ? `${FACT_GAP}${m.cardKnowledgeRetired()}`
      : "";
  return `${kind}${standing}`;
}

/** A direction as the document is told it: never its words, which its author may not read. */
export function directionEntry({ asked, retired }: KnowledgeDirectionRef): FrameEntryRef {
  const named = m.cardDirectionRef({ id: asked.id });
  return {
    id: asked.id,
    label: retired ? `${named}${FACT_GAP}${m.cardKnowledgeRetired()}` : named,
    tone: "none",
    direction: asked.revision ? { revision: asked.revision } : {},
  };
}

/** The mark a reference's standing takes: checked with evidence, worth another look, or neither. */
export function referenceTone(ref: KnowledgeRef): FrameEntryRef["tone"] {
  if (ref.standing === "checked") return "ok";
  if (ref.standing === "recheck" || ref.standing === "differing") return "warn";
  return "none";
}

/**
 * Finds which of the entry ids a body writes name an entry the window
 * reads, and keeps each one current (`knowledge.refs` re-reads after every
 * write). Only while the window has the Knowledge browser to open them in:
 * a stable build, a view of another Mac and an alpha with nothing recorded
 * ask nothing and link nothing.
 */
export function useKnowledgeLinks(body: string): KnowledgeLinks {
  const here = useKnowledgeHere();
  const wanted = useMemo(() => knowledgeIdsIn(body).join(" "), [body]);
  const [read, setRead] = useState<readonly KnowledgeRef[]>(NONE);
  const cited = useMemo(() => JSON.stringify(directionAsksIn(body)), [body]);
  const [directions, setDirections] = useState(NO_DIRECTIONS);
  useEffect(() => {
    setRead(NONE);
    if (!here || !wanted) return;
    return appReadExecutor().subscribe(
      "knowledge.refs",
      { ids: wanted.split(" ") },
      {
        onValue: (value) => {
          const answer = value as KnowledgeRefs;
          setRead(answer.state === "ready" ? answer.refs : NONE);
        },
        onError: () => setRead(NONE),
      },
    );
  }, [here, wanted]);
  // Asked apart from the entries: a first mate from before directions were
  // answered refuses the whole read, which leaves directions as text and
  // keeps the entries' links.
  useEffect(() => {
    setDirections(NO_DIRECTIONS);
    if (!here || cited === "[]") return;
    return appReadExecutor().subscribe(
      "knowledge.refs",
      { ids: [], directions: JSON.parse(cited) },
      {
        onValue: (value) => {
          const answer = value as KnowledgeRefs;
          setDirections((answer.state === "ready" && answer.directions) || NO_DIRECTIONS);
        },
        onError: () => setDirections(NO_DIRECTIONS),
      },
    );
  }, [here, cited]);
  return useMemo(
    () => ({
      refs: [
        ...read.map((ref) => ({
          id: ref.id,
          label: referenceLabel(ref),
          tone: referenceTone(ref),
        })),
        ...directions.map(directionEntry),
      ],
      entry: (id: string) => read.find((ref) => ref.id === id),
      direction: (id: string, revision?: number) =>
        directions.find(
          ({ asked }) =>
            directionRefKey(asked.id, asked.revision) === directionRefKey(id, revision),
        ),
    }),
    [read, directions],
  );
}

/**
 * A gesture on a linked reference in the body shown in `frame`. A click or
 * Enter puts the Knowledge browser at the front with its inspector on that
 * entry, at its current revision, or on that direction. A direction's rest
 * opens its words beside the card (`PeekSummary`), and its leave lets them
 * go. A body the captain cannot act on now (`admitted` false) opens nothing.
 * Opening reads: it records no use and checks nothing.
 */
export function knowledgeReferenceGesture(
  { gesture, id, revision, box }: FrameEntryPoint,
  context: { frame: HTMLIFrameElement | null; links: KnowledgeLinks; admitted: boolean },
): void {
  const { frame, links, admitted } = context;
  if (gesture !== "rest") taskPeek.release(frame);
  if (!admitted || gesture === "leave") return;
  const direction = links.direction(id, revision);
  if (gesture === "rest") {
    if (frame && direction && box)
      taskPeek.set({ taskId: null, direction, frame, ...framedKeyBoxes(frame, box) });
    return;
  }
  if (direction) {
    openKnowledgeDirection(direction.id, focusPanelCard);
    return;
  }
  const entry = links.entry(id);
  if (entry) openKnowledgeEntry({ id: entry.id, scope: entry.scope }, focusPanelCard);
}
