import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mountRefusal } from "../folderMounts";
import { removeUnlocking } from "../removePastRefusals";
import { atUtilityQos } from "../utilityQos";

const execFileAsync = promisify(execFile);

/**
 * `rm -rf` below the UI (../utilityQos.ts), which goes on past what refuses,
 * then in process for what it left and where there is no `rm`. Never a
 * folder something is mounted in, which `rm` would empty.
 */
export async function deleteTree(dir: string): Promise<unknown[]> {
  const mounted = await mountRefusal(dir);
  if (mounted) return [mounted];
  const command = atUtilityQos("rm", ["-rf", dir]);
  try {
    await execFileAsync(command.file, command.args);
    return [];
  } catch {
    return removeUnlocking(dir);
  }
}

/** Deletes a folder where it stands, read-only folders in it included, or throws what refuses. */
export async function removeInPlace(dir: string): Promise<void> {
  const refusals = await removeUnlocking(dir);
  if (refusals.length > 0) throw refusals[0];
}
