export const NEEDS_TRIAGE: string;
export const WAITING: string;
export const ACCEPTED: string;
/** On an issue whose work a release holds, once its reporter was thanked. */
export const RELEASED: string;
/** On an issue the maintainer's crew will not plan, whose change a pull request from anyone is welcome to make. */
export const PR_WELCOME: string;
/** On a pull request the waiting-on-author timer closed. */
export const CLOSED_BY_TIMER: string;
/** The branch listing pull requests target, and the labels the registry's items carry. */
export const REGISTRY_BRANCH: string;
export const REGISTRY_LISTING: string;
export const LISTING_REPORT: string;
/** Whether an item with these label names is the registry's. */
export function isRegistryItem(labels: readonly string[]): boolean;
/** On a bug GitHub's side of intake answered first; the local round files its reproduce step. */
export const NEEDS_REPRODUCE: string;
/** On an issue GitHub's side of intake left to the local round. */
export const NEEDS_MAINTAINER: string;
export const FROM_DISCORD: string;
/** Both of them. */
export const HANDOFF_LABELS: readonly string[];
/** The commit statuses main's branch rule requires of an outside pull request. */
export const REQUIRED: readonly string[];
/** GitHub's collaborator permissions that can write to the project. */
export const WRITERS: ReadonlySet<string>;
/** Takes a label off an item; one already off is no error. */
export function removeLabel(target: {
  github: unknown;
  owner: string;
  repo: string;
  number: number;
  name: string;
}): Promise<void>;
/** The state of each REQUIRED status on one commit, in REQUIRED's order; undefined until it writes one. */
export function requiredStates(target: {
  github: unknown;
  owner: string;
  repo: string;
  sha: string;
}): Promise<(string | undefined)[]>;
/** The hidden last line of a review's comment that passes one exact version. */
export function passMark(sha: string): string;
/** The version a comment passes, or null. */
export function readPass(body: string | null | undefined): string | null;
/** The update a comment's crew-update mark names, as a list of one or none. */
export function readUpdates(body: string | null | undefined): { from: string; to: string }[];
/** The versions the maintainer's crew brought up to date to `head`, nearest first, read only from comments by accounts that can write. */
export function crewUpdatedFrom(read: {
  github: unknown;
  owner: string;
  repo: string;
  comments: readonly { user?: { login?: string } | null; body?: string | null }[];
  head: string;
  /** Judges a comment's `user` in place of GitHub's collaborator permission alone. */
  canWrite?: (user: { login?: string }) => Promise<boolean>;
}): Promise<string[]>;
/** GitHub's reads of what a pull request changes: one page of its comparison `BASE...HEAD`, and its file list for the pull request. */
export type FileReads<File> = {
  compare(basehead: string, page: number): Promise<{ status: string; merge_base_commit: { sha: string }; files?: File[] }>;
  list(): Promise<File[]>;
};
/** The files a pull request's newest version itself changes, whether those are certainly all of them, and the commit they count from. */
export function ownFiles<File extends { filename: string; previous_filename?: string }>(
  pull: { base: { ref: string; sha: string }; head: { sha: string }; changed_files: number },
  reads: FileReads<File>,
): Promise<{ files: File[]; complete: boolean; from: string }>;
/** Those reads through actions/github-script's `github` client. */
export function fileReads(target: {
  github: unknown;
  owner: string;
  repo: string;
  number: number;
}): FileReads<{ filename: string; previous_filename?: string }>;
/** Sets "waiting on author" on an outside pull request from its required statuses and says what it decided. */
export function syncWaiting(script: {
  github: unknown;
  context: unknown;
  pullNumber?: string;
}): Promise<string>;
