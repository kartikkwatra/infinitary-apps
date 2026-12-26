import * as m from "@shared/i18n/messages.generated";
import { ComputerBehindError, contractChange, listsChange } from "../connection/contractChanges";
import type { PlacedCopiesOptions } from "./placedCopies";

/** A placed start uses the project's working branch (`working-branch-prepare.md`). */
const WORKING_BRANCH_PREPARE = contractChange("working-branch-prepare");
/** A placed start carries the project's code-host account (docs/forge.md, "Several accounts on one host"). */
const FORGE_ACCOUNTS = contractChange("forge-accounts");

type VersionReach = Pick<PlacedCopiesOptions, "devices" | "deviceName" | "projectAccount">;

export function takesWorkingBranch(options: VersionReach, deviceId: string): boolean {
  return listsChange(options.devices.version(deviceId)?.changes, WORKING_BRANCH_PREPARE);
}

/**
 * A working branch a computer too old to use it is asked to start on waits
 * for that computer's update; `wanted` ends the wait once the branch is cleared.
 */
export function needWorkingBranch(
  options: VersionReach,
  deviceId: string,
  branch: string | undefined,
  name: string,
  wanted?: () => boolean,
): void {
  if (branch && !takesWorkingBranch(options, deviceId))
    throw new ComputerBehindError(
      m.projectsWorkingBranchUpdate({ name, branch }),
      deviceId,
      WORKING_BRANCH_PREPARE,
      wanted,
    );
}

/**
 * A project's account for its working copy there, as the start's project
 * field carries it: an older computer is waited for, never run with
 * another account.
 */
export function workingCopyAccount(
  options: VersionReach,
  deviceId: string,
  repoId: string | null | undefined,
): { account?: string } {
  if (!repoId) return {};
  const project = repoId;
  const account = options.projectAccount?.(project);
  if (!account) return {};
  if (!listsChange(options.devices.version(deviceId)?.changes, FORGE_ACCOUNTS))
    throw new ComputerBehindError(
      m.projectsForgeAccountUpdate({ name: options.deviceName(deviceId) }),
      deviceId,
      FORGE_ACCOUNTS,
      () => !!options.projectAccount?.(project),
    );
  return { account };
}
