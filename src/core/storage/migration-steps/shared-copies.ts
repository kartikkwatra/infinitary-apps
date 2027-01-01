import type { Migration } from "../migration";

/**
 * The link between a panel or runbook a person made and the copy they shared
 * (docs/listing-share.md, "Linked copies"), one row per listing. `item_id` is
 * null for a listing they said belongs to none of their items. `facts` holds
 * both copies' saved states, the changes kept private and the last read of
 * GitHub, as `sharedCopyStore.ts` writes them, its only writer. No published
 * view reads it. Dropping the table reverses it.
 */
// i18n-exempt: SQL, never shown
export const migration: Migration = `
  CREATE TABLE IF NOT EXISTS shared_copies (
    listing_id TEXT PRIMARY KEY,
    item_kind TEXT NOT NULL,
    item_id TEXT,
    facts TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX IF NOT EXISTS shared_copies_item
    ON shared_copies (item_kind, item_id) WHERE item_id IS NOT NULL;
`;
