import type { IntegrationYeses } from "../yeses/integrationYeses";
import type { IntegrationBinding } from "./binding";

type NamedRow = { ref: string; connection: { id: string }; binding: IntegrationBinding };

/**
 * Names for the places Always allow here kept with only a number
 * (docs/integrations.md, "Discord"), read as Settings lists them so its
 * Remove says what it removes. Only the words change, never what a yes covers.
 */
export class KeptPlaceNames {
  private reading = false;

  constructor(
    private readonly yeses: Pick<IntegrationYeses, "kept" | "reword">,
    /** Told only when a name was kept: Settings lists again on it, so telling a failure would loop. */
    private readonly named: () => void,
  ) {}

  look(rows: readonly NamedRow[]): void {
    this.read(rows).catch((error: unknown) =>
      console.warn("[integrations] could not name the kept places", error),
    );
  }

  private async read(rows: readonly NamedRow[]): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    try {
      const all = this.yeses.kept();
      let kept = false;
      for (const { ref, connection, binding } of rows) {
        if (!binding.keptScopeWords) continue;
        for (const [action, grants] of Object.entries(all[ref] ?? {}))
          for (const { scope, words } of grants) {
            const named = await binding
              .keptScopeWords(connection.id, { scope, words })
              .catch(() => undefined);
            if (named !== undefined && this.yeses.reword(ref, action, { scope, words }, named))
              kept = true;
          }
      }
      if (kept) this.named();
    } finally {
      this.reading = false;
    }
  }
}
