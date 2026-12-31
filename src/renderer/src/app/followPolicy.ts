import type { ManagedPolicy } from "@shared/managedPolicy";
import { followNewest } from "../plugins/reads/followNewest";
import { windowReads } from "../plugins/reads/oneTime";

/** The window's one way to follow the first mate's computer's policy (docs/managed-policy.md, "In Settings"). */
export function followPolicy(
  heard: (policy: ManagedPolicy) => void,
  unread?: () => void,
): () => void {
  const { policy } = window.infinitary;
  return followNewest(
    { channel: "inf:policy:get", read: () => policy.get(), onPush: policy.onChange },
    heard,
    unread,
  );
}

/**
 * For a row that reads for itself, as it is drawn, what the home answers by
 * the policy: `changed` runs on every push and each time the link comes back.
 * It never runs for the policy the row was drawn with, since a second read
 * then would replace what a press answered meanwhile, such as a Check for
 * updates that failed.
 */
export function followPolicyChanges(changed: () => void): () => void {
  const offPushes = window.infinitary.policy.onChange(changed);
  const offReturns = windowReads.follow(changed);
  return () => {
    offPushes();
    offReturns();
  };
}
