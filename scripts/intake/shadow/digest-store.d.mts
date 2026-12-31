import type { Json } from "./gate.mjs";
import type { GitHubReader } from "./github.mjs";
export type OpenIssue = { number: number; createdAt: string; labels: string[] };
export type DigestFile = { items: Json[] };
export function newestDigests(files: DigestFile[]): Map<number, Json>;
export function readOpenIssues(gh: Pick<GitHubReader, "readAll">): Promise<OpenIssue[]>;
export function keepDigests(files: DigestFile[], open: { number: number }[]): DigestFile;
export function readDigestFiles(paths: string[]): DigestFile[];
