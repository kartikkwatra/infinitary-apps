import { randomUUID } from "node:crypto";
import { chmod, mkdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BringFacts, CopyState } from "@shared/listingShare";
import { commitWorkspace } from "../personal/liveWorkspace";
import { git } from "../workspace/git";
import { sameFiles } from "./bringBasis";
import { type ItemPlace, ownIn, ownNow } from "./ownCopy";
import { ShareChanged } from "./sharePublish";
import { blobBytes } from "./shareTree";

/**
 * What the person's yes does to their own copy (docs/listing-share.md,
 * "Bringing changes in"): it becomes the files the card held, in one commit
 * of the workspace. A quit at any step is finished by running it again, and
 * a copy that moved since the card was drawn is left as it is.
 */

/** Their own copy or GitHub's is no longer what the card was drawn from, so nothing was changed. */
export class BringChanged extends ShareChanged {}

/** The workspace's commit that holds the brought files, where an earlier run of this click made one. */
export async function broughtAt(
  place: ItemPlace,
  { from, to }: Pick<BringFacts, "from" | "to">,
): Promise<string | undefined> {
  const { workspaceDir, path } = place;
  const said = await git(workspaceDir, [
    "rev-list",
    `${from.commit}..HEAD`,
    "--",
    `:(literal)${path}`,
  ]).catch(() => "");
  for (const commit of said.split("\n").filter(Boolean)) {
    const held = await ownIn(place, commit);
    if (held && sameFiles(held, to)) return commit;
  }
  return undefined;
}

/** Writes the brought files over the person's own and commits them; answers the commit their copy is at. */
export async function writeBrought(
  place: ItemPlace,
  bring: Pick<BringFacts, "from" | "to" | "says">,
  scratchDir: string,
): Promise<string> {
  const { from, to } = bring;
  const { workspaceDir, path: folder } = place;
  const done = await broughtAt(place, bring);
  if (done) return done;
  const now = await ownNow(place, join(scratchDir, `bring-${randomUUID()}`));
  const paths = new Set(
    [from, to, ...(now ? [now] : [])].flatMap(({ files }) => Object.keys(files)),
  );
  const at = ({ files }: Pick<CopyState, "files">, path: string) =>
    Object.hasOwn(files, path) ? files[path] : undefined;
  // A run cut off partway left each file as it was or as it becomes, and anything else is newer work.
  if (!now || [...paths].some((path) => ![at(from, path), at(to, path)].includes(at(now, path))))
    // i18n-exempt: served to the crewmate as why nothing was brought in
    throw new BringChanged("the captain's own copy changed since the card was shown");
  const root = join(workspaceDir, ...folder.split("/"));
  const changing = [...paths].filter((path) => at(now, path) !== at(to, path));
  const fileAt = (path: string) => join(root, ...path.split("/"));
  const temp = join(await git(workspaceDir, ["rev-parse", "--absolute-git-dir"]), "bringing.tmp");
  // A folder may stand where a file was, so what goes is gone before anything is written.
  for (const path of changing) if (at(to, path) === undefined) await takeAway(root, fileAt(path));
  for (const path of changing) {
    if (at(to, path) === undefined) continue;
    const blob = await git(workspaceDir, ["rev-parse", "--verify", `${to.tree}:${path}`]);
    await replace(temp, fileAt(path), await blobBytes(workspaceDir, blob, scratchDir));
  }
  // i18n-exempt: the workspace's own history, read by crewmates and shown as the turn's words
  const words = `Brings in what changed on GitHub. ${bring.says.join(" ")}`;
  await commitWorkspace(workspaceDir, words, { only: [folder] });
  return git(workspaceDir, ["rev-parse", "HEAD"]);
}

/** Removes a file and each folder that leaves empty, since a runbook's empty folder reads as a broken skill. */
async function takeAway(root: string, file: string): Promise<void> {
  await rm(file, { force: true });
  for (let dir = dirname(file); dir !== root; dir = dirname(dir)) {
    const left = await rmdir(dir).then(
      () => true,
      () => false,
    );
    if (!left) return;
  }
}

/**
 * A whole new file renamed over the old one, so a build that reads meanwhile never takes half of it.
 * It is written beside git's own files: a quit there would leave one of no side's in the item,
 * which the next run would take for newer work.
 */
async function replace(temp: string, file: string, bytes: Buffer): Promise<void> {
  const mode = await stat(file).then(
    (held) => held.mode,
    () => undefined,
  );
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeFile(temp, bytes);
    if (mode !== undefined) await chmod(temp, mode);
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
