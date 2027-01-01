import { canReplaceSeal } from "./secretSeal.ts";
import type { SecretsView } from "./secrets.ts";

/**
 * Whether a backup or a restore from this view would need the first mate's
 * computer to confirm the person, which it cannot. A paired recovery signs on
 * the approving computer, never through the first mate's own confirmation. An
 * older home omits `allows`.
 */
export function secretsLocalRecoveryCannotConfirm(
  view: Pick<SecretsView, "allows" | "signedRecoveryHere">,
): boolean {
  return !view.signedRecoveryHere && (view.allows ?? "here") !== "here";
}

/** `secretsLocalRecoveryCannotConfirm` while storage needs recovery. */
export function secretsRecoveryCannotConfirm(
  view: Pick<SecretsView, "availability" | "allows" | "signedRecoveryHere" | "seal">,
): boolean {
  return (
    (view.availability === "lost" ||
      view.availability === "tampered" ||
      canReplaceSeal(view.seal)) &&
    secretsLocalRecoveryCannotConfirm(view)
  );
}
