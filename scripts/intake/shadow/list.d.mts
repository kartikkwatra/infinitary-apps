import type { GitHubReader } from "./github.mjs";
import type { Saved } from "../owed-items.mjs";
export const BATCHES_PER_RUN: number;
export const BATCHES_PER_DAY: number;
export const DAY_ZONE: string;
export function dayOf(ms: number): string;
export function capBatches(
  batches: number[][],
  options: { ledger: { day: string; batches: number } | null; now: number },
): { start: number[][]; waiting: number; usedToday: number; ledger: { day: string; batches: number } };
export type Cursor = { day: string; since: string | null; read: Record<string, string> };
export function sinceFrom(cursor: Cursor | null, now: number): string | null;
export function dropAlreadyRead<T extends { batches: number[][]; acts?: Record<string, string | null> }>(
  listing: T,
  cursor: Cursor | null,
  options: { now: number; batchSize?: number },
): T & { alreadyRead: number };
export function nextCursor(
  cursor: Cursor | null,
  options: { now: number; listedMetadata: boolean; waiting: number; started: number[]; acts?: Record<string, string | null> },
): Cursor;
export function readListMetadata(gh: GitHubReader, options: { since: string | null; now: number }): Promise<Saved>;
export function manualBatches(items: string, batchSize: number): number[][];
