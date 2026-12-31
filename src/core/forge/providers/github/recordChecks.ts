import { ForgeAllowanceSpent, ForgeError } from "../../forge";

/**
 * Whether a project's checks read the review record the app writes at the
 * end of a story (`pipelineAttestationSection`, docs/forge.md, "No-mistakes'
 * attestation"): its default branch's check files name no-mistakes' check, its
 * signature line or its record. The check files are the workflows under
 * `.github/workflows` and every workflow a rule on the default branch
 * requires, read at the branch's newest version. A read GitHub refuses
 * names nothing, so a project the sign-in cannot read gets no record.
 */
export const RECORD_CHECK_WORDS = [
  "require-no-mistakes",
  "git push no-mistakes",
  "no-mistakes-pipeline-attestation",
] as const;

/** The folder GitHub Actions reads a project's workflows from. */
const WORKFLOWS = ".github/workflows";
/** At most this many workflow files are read on one version. */
const MOST_FILES = 100;

type Entry = { type?: string; path?: string };
type Rule = {
  type?: string;
  parameters?: { workflows?: { path?: string; repository_id?: number; ref?: string }[] };
};

/** Answers kept per project and default-branch version; a newer version reads again. */
const read = new Map<string, Promise<boolean>>();
/** How many versions are kept before the oldest is dropped. */
const KEPT = 64;

export const namesRecord = (text: string): boolean =>
  RECORD_CHECK_WORDS.some((word) => text.includes(word));

/**
 * `json` is the forge's own authenticated GET of an API path. `place`
 * names the project on its host, such as `github.com/owner/name`, so two
 * hosts' projects never share an answer.
 */
export async function checksReadRecord(
  place: string,
  repoPath: string,
  json: (path: string) => Promise<unknown>,
): Promise<boolean> {
  // A missing file or a refused read names nothing, and that answer holds for the version;
  // any other failure, such as a timeout or a rate limit refusal, answers this call alone.
  let settled = true;
  const get = (path: string): Promise<unknown> =>
    json(path).catch((caught: unknown) => {
      const failure = caught instanceof ForgeError ? caught.failure : undefined;
      const refused = failure === "not-found" || failure === "permission";
      if (!refused || caught instanceof ForgeAllowanceSpent) settled = false;
      return undefined;
    });
  const repo = (await get(repoPath)) as { default_branch?: string } | undefined;
  const branch = repo?.default_branch;
  if (!branch) return false;
  const encoded = branch.split("/").map(encodeURIComponent).join("/");
  const head = (await get(`${repoPath}/branches/${encoded}`)) as
    | { commit?: { sha?: string } }
    | undefined;
  const sha = head?.commit?.sha;
  if (!sha) return false;
  const key = `${place}@${sha}`;
  const kept = read.get(key);
  if (kept) return kept;
  const answer = (async () => {
    const text = async (path: string) => {
      const file = (await get(path)) as { content?: string; encoding?: string } | undefined;
      return file?.encoding === "base64" && file.content
        ? Buffer.from(file.content, "base64").toString("utf8")
        : "";
    };
    const listed = (await get(
      `${repoPath}/contents/${WORKFLOWS}?ref=${encodeURIComponent(sha)}`,
    )) as Entry[] | undefined;
    const paths = Array.isArray(listed)
      ? listed.flatMap((entry) =>
          entry.type === "file" && entry.path && /\.ya?ml$/.test(entry.path) ? [entry.path] : [],
        )
      : [];
    // A required workflow with no ref runs from its project's default branch, which GitHub reads without one.
    const contents = (path: string, ref?: string) =>
      `/contents/${path.split("/").map(encodeURIComponent).join("/")}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`;
    const files = paths.map((path) => `${repoPath}${contents(path, sha)}`);
    const rules = (await get(`${repoPath}/rules/branches/${encoded}`)) as Rule[] | undefined;
    for (const rule of Array.isArray(rules) ? rules : [])
      if (rule.type === "workflows")
        for (const workflow of rule.parameters?.workflows ?? [])
          if (workflow.path && typeof workflow.repository_id === "number")
            files.push(
              `/repositories/${workflow.repository_id}${contents(workflow.path, workflow.ref)}`,
            );
    for (const path of files.slice(0, MOST_FILES)) if (namesRecord(await text(path))) return true;
    return false;
  })();
  read.set(key, answer);
  if (read.size > KEPT) read.delete(read.keys().next().value as string);
  const found = await answer;
  if (!settled && read.get(key) === answer) read.delete(key);
  return found;
}
