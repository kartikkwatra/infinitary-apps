import type { GitHubReader } from "./github.mjs";
export type Artifact = {
  id: number;
  created_at: string;
  expired: boolean;
  workflow_run: { id: number } | null;
};
export function newestArtifact(gh: GitHubReader, name: string): Promise<Artifact | null>;
