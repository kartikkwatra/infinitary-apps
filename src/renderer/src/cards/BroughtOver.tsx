import * as m from "@shared/i18n/messages.generated";
import { useCommandKeys } from "../app/keyHints";
import { useShellStore } from "../app/store";
import { Button } from "../design/core/Button";

/**
 * A card that asks what an ended card asked starts with the picks the
 * captain left there (docs/card-authoring.md, "A question asked again"):
 * the footer says so, and one press clears them.
 */
export function BroughtOver({
  cardId,
  picks,
  disabled,
}: {
  cardId: string;
  picks: number;
  disabled: boolean;
}) {
  const keys = useCommandKeys("cards.clear-brought-over");
  const clear = useShellStore((s) => s.clearBroughtOver);
  const line = m.cardBroughtOver({ count: picks });
  return (
    <span
      data-card-brought-over=""
      style={{
        display: "inline-flex",
        flexWrap: "wrap",
        alignItems: "center",
        alignSelf: "center",
        columnGap: "var(--space-1)",
        marginInlineEnd: "auto",
      }}
    >
      <span role="status" style={{ fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>
        {line}
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        aria-description={line}
        {...keys}
        onClick={() => clear(cardId)}
      >
        {m.cardBroughtOverClear()}
      </Button>
    </span>
  );
}
