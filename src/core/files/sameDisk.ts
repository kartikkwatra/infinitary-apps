import { fileListingSchema } from "@shared/files";
import { type LocalityChallenge, placeLocalityChallenge } from "../devices/locality";
import { noFileWords } from "./setAside";

/**
 * Whether a computer that runs work reads this computer's own disk, asked of
 * it now (docs/files/another-user.md, "How the home knows"): this computer
 * leaves a fresh folder every user here can read, and that one lists it by
 * the order every computer whose tasks have the files command answers.
 * Listed, it reads this disk; nothing there, or a path no computer of its
 * kind could have, it reads another. Rejects on any other answer and on
 * none, which say neither.
 */
export async function readsThisDisk(
  list: (folder: string) => Promise<unknown>,
  place: () => Pick<LocalityChallenge, "folder" | "dispose"> = placeLocalityChallenge,
): Promise<boolean> {
  const { folder, dispose } = place();
  try {
    if (fileListingSchema.safeParse(await list(folder)).success) return true;
    throw new Error("its answer could not be read");
  } catch (error) {
    const words = error instanceof Error ? error.message : undefined;
    if (words === noFileWords.nothingAt(folder) || words === noFileWords.notFull(folder))
      return false;
    throw error;
  } finally {
    dispose();
  }
}
