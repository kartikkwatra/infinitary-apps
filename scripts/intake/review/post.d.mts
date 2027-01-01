import type { TurnItem } from "../turn-facts.mjs";
import type { Decision } from "./decide.ts";
type Core = { info(text: string): void; setFailed(why: string): void };
export type Posted = { number: number; outcome: string; failed: boolean; why?: string };
export function savePulls(script: { github: unknown; context: unknown; core: Core; crewmateLine?: string }): Promise<{ items: TurnItem[] }>;
export function settle(read: {
  decision: Decision;
  on: boolean;
  item: TurnItem | null;
  state: string | null;
  now: number;
}): { do: "comment" | "wait" } | { do: "skip"; why: string };
export function postReviews(script: {
  github: unknown;
  context: unknown;
  core: Core;
  decisions: readonly Decision[];
  crewmateLine?: string;
  setting?: boolean;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
}): Promise<Posted[]>;
export function postRun(script: { github: unknown; context: unknown; core: Core; file: string; out: string }): Promise<void>;
