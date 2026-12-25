// biome-ignore lint/suspicious/noExplicitAny: drafts, digests and verdicts are the agents' JSON answers.
type Json = any;
export type Meta = { kind: "issue" | "pull"; state: string; author: string; createdAt: string; comments: { bot: boolean; canWrite: boolean; createdAt: string }[] };
export function owesReply(meta: Meta): boolean;
export function newestOutsideAct(meta: Meta): string;
export function decide(input: {
  draft: Json;
  digest?: Json;
  verdict?: Json;
  meta?: Meta | null;
  releases: Json[];
  strategyFile: string;
  pagePath?: string;
}): { decision: string; reasons: string[]; disposition?: string | null };
export function gateBatch(input: {
  batch: number[];
  digest: Json;
  drafts: Json;
  verdicts: Json;
  metas: Record<number, Meta | null>;
  releases: Json[];
  strategyFile: string;
  pagePath?: string;
}): Json[];
// biome-ignore lint/suspicious/noExplicitAny: the reader is gitHubReader's.
export function readMetas(gh: any, numbers: number[]): Promise<Record<number, Meta | null>>;
