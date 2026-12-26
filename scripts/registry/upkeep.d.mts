import type { GitHub } from "./github.mjs";

export function sweep(options: { gh: GitHub; day: string; agreed?: boolean }): Promise<Record<string, string>[]>;
export function commitServed(address: string, commit: string): Promise<boolean | null>;
export function markGone(options: {
  gh: GitHub;
  served?: (address: string, commit: string) => Promise<boolean | null>;
}): Promise<string[]>;
export function appeal(comment: { gh: GitHub; number: number; commenter: number; body: string }): Promise<boolean>;
