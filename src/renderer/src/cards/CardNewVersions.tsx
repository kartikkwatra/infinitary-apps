import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { useState } from "react";
import { useShellStore } from "../app/store";
import { Button } from "../design";
import { useConnectionNoticeCovers } from "../devices/RemoteControl";
import { changesOff, changesOffWords, isView } from "../devices/viewWords";
import { shareRefusal } from "../settings/communityWords";

/**
 * Share new version on the card that shows a finished change
 * (docs/listing-share.md, "Offered when a change is finished"; the design
 * skill's ResponseCard, "A new version to share"): host chrome between the
 * body and the buttons, one row for each shared panel or runbook the card's
 * own work changed. The press starts the share task and answers nothing, so
 * the note keeps its Got it, and nothing is public before that task's card
 * asks. The core's next snapshot says the version is being shared.
 */

type NewVersion = NonNullable<Card["newVersions"]>[number];

export function CardNewVersions({
  cardId,
  versions,
}: {
  cardId: string;
  versions: readonly NewVersion[];
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
      {versions.map((version) => (
        <NewVersionRow key={`${version.kind}:${version.id}`} cardId={cardId} version={version} />
      ))}
    </div>
  );
}

function NewVersionRow({ cardId, version }: { cardId: string; version: NewVersion }) {
  const { kind, id, name } = version;
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // The share starts on the first mate's computer: while changes there are
  // off it is marked off with the reason, as every other card button is.
  const offWords = useShellStore((s) =>
    changesOff(s.thisMac) && isView(s.thisMac) ? changesOffWords(s.thisMac) : null,
  );
  const noticeCovers = useConnectionNoticeCovers(offWords);
  const share = async () => {
    setPending(true);
    try {
      const answer = await window.infinitary.settings.share({ kind, id, card: cardId });
      setRefusal(answer.started ? null : shareRefusal(answer, "share"));
    } catch {
      setRefusal(shareRefusal(null, "share"));
    } finally {
      setPending(false);
    }
  };
  return (
    <div
      data-card-new-version={`${kind}:${id}`}
      data-new-version-state={version.preparing ? "preparing" : refusal ? "refused" : "offered"}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--space-3)",
        minWidth: 0,
        fontSize: "var(--text-xs)",
      }}
    >
      <span
        role="status"
        style={{
          flex: 1,
          minWidth: 0,
          overflowWrap: "anywhere",
          color: refusal && !version.preparing ? "var(--fg-1)" : "var(--fg-3)",
        }}
      >
        {version.preparing
          ? m.cardNewVersionSharing({ name })
          : (refusal ?? m.cardNewVersionChanged({ name, version: version.version }))}
      </span>
      {version.preparing ? null : (
        <Button
          variant="secondary"
          size="sm"
          style={{ flexShrink: 0 }}
          data-card-share-version=""
          aria-label={m.communityShareNewVersionNamed({ name })}
          pending={pending}
          disabled={pending}
          off={offWords !== null}
          note={noticeCovers ? undefined : (offWords ?? undefined)}
          aria-description={offWords ?? undefined}
          onClick={() => void share()}
        >
          {m.communityShareNewVersion()}
        </Button>
      )}
    </div>
  );
}
