import { isNewerVersion } from "@shared/semver";
import type { UpdateChannel, UpdateStatus } from "@shared/update";
import type { HostCapabilities } from "../host";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import { channelPolicyOf } from "./channelLock";
import {
  createInstalledUpdateChecker,
  type InstalledUpdateChecker,
  type KnownUpdate,
} from "./updateChecker";
import { crewWorkFor, type WordsForUpdate } from "./updateWork";

export type HomeUpdateChecker = InstalledUpdateChecker & {
  /**
   * Keeps what the window beside this first mate last answered, for `known`:
   * that window checks for updates with a checker of its own, so this one may
   * never have read the channel.
   */
  windowSaid: (status: UpdateStatus) => void;
  /** The channel the window last answered for; null before its first answer. */
  windowChannel: () => UpdateChannel | null;
};

/**
 * The home's update checker, waiting for words not yet sent and saving
 * running crew work before an update replaces the copy, and following any
 * channel locked by managed policy (docs/alpha.md, docs/managed-policy.md).
 */
export function startHomeUpdateChecker({
  host,
  supervisor,
  policy,
  words,
}: {
  host: Pick<
    HostCapabilities,
    "app" | "macUpdates" | "openExternal" | "relaunch" | "endForInstaller"
  >;
  supervisor: Pick<CrewSupervisor, "updates">;
  policy: ManagedPolicyOwner;
  words: WordsForUpdate;
}): HomeUpdateChecker {
  const checker = createInstalledUpdateChecker({
    app: host.app,
    ...(host.macUpdates ? { macDriver: host.macUpdates } : {}),
    openExternal: (url) => host.openExternal(url),
    ...(host.relaunch ? { relaunch: host.relaunch } : {}),
    ...(host.endForInstaller ? { endForInstaller: host.endForInstaller } : {}),
    // This computer's crew saves its running work before an update
    // replaces the copy (docs/alpha.md, "Saving work before an update").
    work: crewWorkFor(supervisor.updates),
    words,
    // An update channel the organization locks is the one read (docs/managed-policy.md).
    policy: channelPolicyOf(policy),
  });
  let said: KnownUpdate | null = null;
  return {
    ...checker,
    windowSaid: (status) => {
      said = {
        channel: status.channel,
        offered: status.updateAvailable ? status.latestVersion : null,
      };
    },
    windowChannel: () => said?.channel ?? null,
    known: () => {
      const own = checker.known();
      // An answer about another channel than the one followed now offers nothing on this one.
      if (!own || !said?.offered || said.channel !== own.channel) return own;
      // Either checker may have read the channel last, and a channel's versions only move forward.
      return own.offered && isNewerVersion(own.offered, said.offered) ? own : said;
    },
  };
}
