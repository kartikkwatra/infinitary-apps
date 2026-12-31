import type { ChangeOutcome } from "@shared/changePresses";

/**
 * The one step every press ledger of the window takes
 * (primitives/predicted-changes.md): the cards' (./pressLedger.ts) and each
 * saved view's (../settings/settingSave.ts). Pure. What a press draws, which
 * presses wait for each other and what shows one was made are its ledger's
 * own rules, handed in.
 */
export type HeldPress = {
  /** Unique in its ledger. */
  id: number;
  state: "sent" | "accepted" | "lost";
  /** Accepted, and waited long enough with nothing showing it: it goes once the earlier ones on its target have. */
  due?: true;
  /** For a lost one, its ledger's count of readings as its answer was lost. */
  lostAt?: number;
};

/** How a press ended. */
export type PressEnd =
  /** The home shows it. */
  | "held"
  /** What it stood on changed or went, so there is nothing left to say. */
  | "void"
  /** Accepted, and nothing came to show it. */
  | "waited"
  /** The home refused it. */
  | "refused"
  /** Its answer was lost, and a reading since does not show it. */
  | "unconfirmed";

export type StepEvent<P> =
  | { kind: "pressed"; presses: readonly P[] }
  | { kind: "settled"; id: number; outcome: ChangeOutcome; readings: number }
  | { kind: "waited"; id: number }
  | { kind: "heard" };

/** What one ledger knows of its presses, over the home's word as it stands at this step. */
export type PressRules<P> = {
  /** Presses on one target settle in the order made. */
  targetOf: (press: P) => string;
  evidenceOf: (press: P) => "holds" | "lacks" | "void";
  /** Whether a reading asked for since a lost press's answer went says it was not made. */
  deniedSince: (press: P) => boolean;
  /** Whether a lost press is let go at once, since its sender makes it again by itself. */
  letsGo?: (press: P) => boolean;
  /** The presses once one has ended; just the others by default. */
  without?: (presses: readonly P[], gone: P, end: PressEnd) => P[];
};

/** One thing that happened, and the presses it ended. */
export function stepPresses<P extends HeldPress>(
  before: readonly P[],
  event: StepEvent<P>,
  rules: PressRules<P>,
): { presses: readonly P[]; ended: { press: P; end: PressEnd }[] } {
  const without = rules.without ?? ((presses, gone) => presses.filter((press) => press !== gone));
  let presses = before;
  const ended: { press: P; end: PressEnd }[] = [];
  const drop = (press: P, end: PressEnd) => {
    presses = without(presses, press, end);
    ended.push({ press, end });
  };
  const change = (id: number, next: (press: P) => P) => {
    presses = presses.map((press) => (press.id === id ? next(press) : press));
  };
  if (event.kind === "pressed") presses = [...presses, ...event.presses];
  else if (event.kind === "waited")
    change(event.id, (press) => (press.state === "accepted" ? { ...press, due: true } : press));
  else if (event.kind === "settled") {
    const press = presses.find((entry) => entry.id === event.id);
    if (press?.state === "sent") {
      if (event.outcome === "refused" || (event.outcome === "lost" && rules.letsGo?.(press)))
        drop(press, "refused");
      else if (event.outcome === "accepted")
        change(event.id, (entry) => ({ ...entry, state: "accepted" }));
      else change(event.id, (entry) => ({ ...entry, state: "lost", lostAt: event.readings }));
    }
  }
  const endOf = (press: P): PressEnd | undefined => {
    const evidence = rules.evidenceOf(press);
    if (evidence === "holds") return "held";
    if (evidence === "void") return "void";
    if (press.due) return "waited";
    return press.state === "lost" && rules.deniedSince(press) ? "unconfirmed" : undefined;
  };
  // One that ends lets the next on its target be read against the same word of the home's.
  for (let went = true; went; ) {
    went = false;
    const targets = new Set<string>();
    for (const press of presses) {
      const target = rules.targetOf(press);
      if (targets.has(target)) continue;
      targets.add(target);
      const end = endOf(press);
      if (!end) continue;
      drop(press, end);
      went = true;
      break;
    }
  }
  return { presses, ended };
}
