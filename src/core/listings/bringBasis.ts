import { join } from "node:path";
import { type BringFacts, type CopyState, SHARE_COMMAND } from "@shared/listingShare";
import { changedFiles } from "./copyStands";
import type { SharedCopies } from "./sharedCopies";

/**
 * What a new version builds on while the same card brings GitHub's changes
 * into the person's own first (docs/listing-share.md, "Bringing changes in"):
 * their copy as the click will leave it, and never as it is.
 */

// i18n-exempt: served to the crewmate as the share command's refusal
export const BRING_AGAIN = `The captain's own copy or GitHub's changed since the bring-draft this version builds on. Start again with ${SHARE_COMMAND} bring.`;

type Basis = {
  from: NonNullable<Awaited<ReturnType<SharedCopies["drafting"]>>>;
  linked: NonNullable<ReturnType<SharedCopies["linkedShare"]>>;
};

/** Whether two states hold the same files, whichever task's stamp a panel's manifest carries. */
export const sameFiles = (a: Pick<CopyState, "files">, b: Pick<CopyState, "files">) =>
  changedFiles(a.files, b.files).length === 0;

/** `basis` as the click on `bring` will leave it; the last share's commit stays, so what GitHub gained is still told. */
export function withBrought<B extends Basis>(
  basis: B,
  bring: BringFacts | undefined,
): (Basis & { bring?: BringFacts }) | { refused: string } {
  const { from, linked } = basis;
  // A link that moved since holds what was brought, or has left it behind; either way it speaks for itself.
  if (
    !bring ||
    bring.item.kind !== from.item.kind ||
    bring.item.id !== from.item.id ||
    linked.own?.tree !== bring.level.own ||
    linked.shared.commit !== bring.level.shared
  )
    return { from, linked };
  if (!from.state || !sameFiles(from.state, bring.from)) return { refused: BRING_AGAIN };
  return {
    from: { ...from, state: { commit: from.state.commit, ...bring.to } },
    linked: {
      ...linked,
      own: {
        commit: linked.own.commit,
        ...bring.saved,
        ...(linked.own.brought ? { brought: linked.own.brought } : {}),
      },
      kept: [...linked.kept, ...(bring.kept ?? [])],
    },
    bring,
  };
}

/** Where the brought files are kept as the card shows them. */
export const stagedIn = ({ dir, item }: Pick<BringFacts, "dir" | "item">) =>
  join(dir, "files", item.id);
