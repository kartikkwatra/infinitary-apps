import type { Migration } from "../migration";

/**
 * An ended card keeps its `card_drafts` rows until the captain closes it
 * (docs/saved-data/ended-card-drafts.md). This trigger deletes them in
 * the write that ends that: the captain's Close and a card opened anew under
 * its id both clear `ended_json`. `CardDrafts` is the only writer of the rows.
 * Dropping the trigger reverses it.
 */
// i18n-exempt: SQL, never shown
export const migration: Migration = `
  CREATE TRIGGER IF NOT EXISTS card_drafts_ended_closed AFTER UPDATE OF ended_json ON cards
    WHEN OLD.ended_json IS NOT NULL AND NEW.ended_json IS NULL
    BEGIN DELETE FROM card_drafts WHERE card_id = NEW.id; END;
  `;
