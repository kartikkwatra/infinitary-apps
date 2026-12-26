import type { Action, Meta } from "./gate.mjs";
import type { GitHubReader } from "./github.mjs";
export type Decided = { number: number; actAt: string | null; decision: string; action?: Action; body?: string; passed?: string };
export type Step = { do: "skip" | "label" | "post"; why?: string; label?: string | null; body?: string };
export function settle(input: { decision: Decided; meta?: Meta | null; now: number }): Step;
export type Outcome = { number: number; outcome: string; failed: boolean; label?: string | null; disposition?: string; why?: string };
export function postReplies(input: {
  github: unknown;
  gh: Pick<GitHubReader, "read" | "readAll">;
  owner: string;
  repo: string;
  decisions: readonly Decided[];
  now?: () => number;
  pause?: (ms: number) => Promise<unknown>;
}): Promise<{ outcomes: Outcome[]; owed: boolean }>;
export function readDecisions(input: { dir: string; listFile: string }): Decided[];
export function postRun(input: { github: unknown; context: { repo: { owner: string; repo: string } }; core: unknown; temp: string; sends?: boolean }): Promise<void>;
