import type { PublicRelease, Store } from "../public-release.mjs";
import type { Facts, Release } from "./closing-facts.mjs";
import type { Json, Meta } from "./gate.mjs";
export type Out = { release?: PublicRelease; waits?: string };
export type Find = { number: number; read: boolean; found: "fixed" | "repeated" | null; files: string[]; why: string[]; reasons: string[]; commits?: string[]; older?: number; out?: Out };
export type Closing = { number: number; close: boolean; reasons: string[]; disposition?: string | null; release?: string; older?: number; body?: string; passed?: string };
export function settleFind(input: { issue: Facts["issues"][number]; answers: Json[]; facts: Facts; releaseOf: (commits: string[]) => Out }): Find;
export function decideClosing(input: { find: Find; digest?: Json; meta?: Meta | null; older?: Meta | null }): Closing;
export function holdChains(decisions: Closing[]): Closing[];
// biome-ignore lint/suspicious/noExplicitAny: the reader is gitHubReader's.
export function decideFinds(gh: any, input: { finds: Find[]; digests: Map<number, Json> }): Promise<Closing[]>;
export function closingRelease(input: { commits: string[]; releases: Release[]; store: Store | null; repository: string; cwd: string }): Out;
