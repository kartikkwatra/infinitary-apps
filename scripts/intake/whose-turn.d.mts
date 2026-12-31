export type Turn = "us" | "author" | "anyone";
export type Mark = { disposition: string; at: number; url?: string };
/** What happened on one open item, every time in milliseconds; all from `requiredFails` on are a pull request's. */
export type TurnFacts = {
  kind: "issue" | "pull";
  createdAt: number;
  marks?: readonly Mark[];
  authorActs?: readonly number[];
  requiredFails?: boolean;
  /** Where the failing required check says why. */
  requiredUrl?: string;
  versionAt?: number;
  crewUpdateAt?: number | null;
  note?: { waits: "author" | "main" | "none"; labeled: boolean; at: number; editedAt: number; url?: string } | null;
  /** When its author last marked it as a draft; null while it is ready for review. */
  draftedAt?: number | null;
  /** When its author commented. */
  authorWords?: readonly number[];
};
/** Why it is that turn, in the words the run's index carries to the intake list. */
export const WHY: Readonly<
  Record<"requiredFails" | "checksFailed" | "asked" | "answered" | "welcome" | "draft" | "unanswered", string>
>;
/** The reasons a pull request waits on its author whatever anyone says on it. */
export const CHECK_FAILS: ReadonlySet<string>;
/** How many days its author leaves a draft before it waits on them. */
export const IDLE_DAYS: number;
export function whoseTurn(facts: TurnFacts, now?: number): { turn: Turn; why: string; since: number; url?: string };
export function lastAct(facts: Pick<TurnFacts, "authorActs">): number | null;
export function turnOfLabels(labels: readonly string[]): Turn | null;
export function labelChanges(labels: readonly string[], turn: Turn): { add: string[]; remove: string[] };
