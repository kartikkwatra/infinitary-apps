import { BATCH_CHECK } from "@shared/batches";
import { ForgeError, type TeamQueueLeftovers } from "../../forge";

/**
 * Where the team queue the app once shipped kept its files in a project on
 * GitHub, by folder: the queue's workflow and the project's batch checks it
 * ran, its action, and its scripts.
 */
const TEAM_QUEUE_FILES: Record<string, readonly string[]> = {
  ".github/workflows": ["infinitary-queue.yml", "infinitary-batch-checks.yml"],
  ".github/actions/infinitary-batch": ["action.yml", "compose.sh"],
  ".github/infinitary": ["rules.mjs", "message.mjs", "github.mjs"],
};

/** Which of those files `branch` still carries, and the rule on it that still requires the queue's status. */
export async function readTeamQueueLeftovers(
  repoPath: string,
  branch: string,
  read: (path: string) => Promise<unknown>,
): Promise<TeamQueueLeftovers> {
  const absent =
    <T>(fallback: T) =>
    (caught: unknown) => {
      if (
        caught instanceof ForgeError &&
        (caught.failure === "not-found" || caught.failure === "permission")
      )
        return fallback;
      throw caught;
    };
  const files: string[] = [];
  for (const [folder, names] of Object.entries(TEAM_QUEUE_FILES)) {
    const listed = (await read(
      `${repoPath}/contents/${folder}?ref=${encodeURIComponent(branch)}`,
    ).catch(absent(null))) as { name?: string; type?: string }[] | null;
    if (!Array.isArray(listed)) continue;
    for (const name of names)
      if (listed.some((entry) => entry.type === "file" && entry.name === name))
        files.push(`${folder}/${name}`);
  }
  if (files.length === 0) return { files };
  const rule = await ruleRequiring(repoPath, branch, BATCH_CHECK, read).catch(absent(undefined));
  return { files, ...(rule ? { rule } : {}) };
}

/**
 * The rule on `branch` that requires the status `context`, in GitHub's
 * name for it: a rule set first, then the branch's own protection.
 */
async function ruleRequiring(
  repoPath: string,
  branch: string,
  context: string,
  read: (path: string) => Promise<unknown>,
): Promise<string | undefined> {
  const encoded = branch.split("/").map(encodeURIComponent).join("/");
  const rules = (await read(`${repoPath}/rules/branches/${encoded}?per_page=100`)) as
    | {
        type?: string;
        ruleset_id?: number;
        parameters?: { required_status_checks?: { context?: string }[] };
      }[]
    | null;
  const held = (rules ?? []).find(
    (rule) =>
      rule.type === "required_status_checks" &&
      (rule.parameters?.required_status_checks ?? []).some((check) => check.context === context),
  );
  if (held) {
    const set =
      typeof held.ruleset_id === "number"
        ? ((await read(`${repoPath}/rulesets/${held.ruleset_id}`).catch(() => null)) as {
            name?: string;
          } | null)
        : null;
    return set?.name ? `rule set "${set.name}"` : "rule set on its default branch";
  }
  const protection = (await read(
    `${repoPath}/branches/${encoded}/protection/required_status_checks`,
  )) as { contexts?: string[]; checks?: { context?: string }[] } | null;
  const required = [
    ...(protection?.contexts ?? []),
    ...(protection?.checks ?? []).map((check) => check.context),
  ];
  return required.includes(context) ? `branch protection rule for ${branch}` : undefined;
}
