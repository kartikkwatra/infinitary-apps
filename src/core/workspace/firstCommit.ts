import { type SaidLine, said, saidLine } from "@shared/i18n/said";
import type { RepoSetupResult } from "@shared/repos";
import { APP_GIT_IDENTITY, git } from "./git";
import { MergeNotSigned, MergeSigner, SIGNING_WAIT_MS } from "./signedMerge";

// i18n-exempt: a git commit message, the same in every project
const FIRST_COMMIT_MESSAGE = "initialize fleet project";

type NotSigned = NonNullable<RepoSetupResult["firstCommitNotSigned"]>;

/** What writing a project's first commit did. */
export type FirstCommit =
  | { created: false }
  | {
      created: true;
      /**
       * The person's git signs commits and names them, and signing this one
       * failed, or did not answer in time (`unanswered`), so it was written
       * unsigned under the app's name.
       */
      notSigned?: NotSigned;
    };

/**
 * Seeds an unborn repository's history so task worktrees can branch, without
 * including or consuming the person's staged files.
 *
 * When the person's git signs commits and has a name and email, the commit
 * is theirs and signed, under the same time limit a local merge gives the
 * signer. A signature that fails still writes the commit, unsigned under the
 * app's name: a refusal would leave a folder half added, which the next try
 * meets as already there.
 */
export async function writeFirstCommit(
  dir: string,
  waitMs: number = SIGNING_WAIT_MS,
): Promise<FirstCommit> {
  if (await hasHistory(dir)) return { created: false };
  let notSigned: NotSigned | undefined;
  const signer = new MergeSigner(dir, () => {}, waitMs);
  if (await signsAsThePerson(dir, signer)) {
    try {
      // Signed off to the side, so a git the time limit ends leaves no index lock behind
      // for the unsigned commit below; HEAD moves only while no commit is there yet.
      const empty = await git(dir, ["mktree"], { input: "" });
      const commit = await signer.commitTree(empty, [], FIRST_COMMIT_MESSAGE);
      await git(dir, ["update-ref", "-m", FIRST_COMMIT_MESSAGE, "HEAD", commit, ""]);
      return { created: true };
    } catch (caught) {
      // The person may have made a first commit of their own while the signer was asked.
      if (await hasHistory(dir)) return { created: false };
      if (!(caught instanceof MergeNotSigned)) throw caught;
      notSigned = { unanswered: caught.unanswered };
    }
  }
  await git(dir, [
    ...APP_GIT_IDENTITY,
    "commit",
    // --allow-empty permits an empty commit but still includes the index.
    // --only with no paths ignores it, including when HEAD is unborn.
    "--only",
    "--allow-empty",
    "-m",
    FIRST_COMMIT_MESSAGE,
  ]);
  return { created: true, ...(notSigned ? { notSigned } : {}) };
}

function hasHistory(dir: string): Promise<boolean> {
  return git(dir, ["rev-parse", "--verify", "HEAD"]).then(
    () => true,
    () => false,
  );
}

/** Signing set, and a name and email of the person's own to sign as; any failed read is not. */
async function signsAsThePerson(dir: string, signer: MergeSigner): Promise<boolean> {
  const set = (name: string) =>
    git(dir, ["config", "--get", name]).then(
      (value) => value.length > 0,
      () => false,
    );
  return (
    (await signer.signs().catch(() => false)) &&
    (await set("user.name")) &&
    (await set("user.email"))
  );
}

/** The Activity line for a project whose first commit could not be signed. */
export function firstCommitNotSignedLine(name: string, notSigned: NotSigned): SaidLine {
  return saidLine(
    notSigned.unanswered
      ? said("projectsFirstCommitSigningUnanswered", {
          name,
          seconds: String(SIGNING_WAIT_MS / 1_000),
        })
      : said("projectsFirstCommitNotSigned", { name }),
  );
}
