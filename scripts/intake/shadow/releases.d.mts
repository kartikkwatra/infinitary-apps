import type { GitHubReader } from "./github.mjs";
export function readReleases(
  gh: GitHubReader,
): Promise<{ tag: string; name: string; prerelease: boolean; publishedAt: string; url: string; notes: string }[]>;
