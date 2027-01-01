import type { Migration } from "../migration";

/**
 * The accounts at cloud sandbox providers a person connected, which entry in
 * Secrets holds each one's key, the projects whose code may go there, and
 * what each account's machines cost (docs/saved-data/cloud-sandboxes.md).
 * Empty on every existing install, where nothing is connected.
 * `CloudConnectionStore` alone writes the first two and `CloudSpendingStore`
 * the third; no published view reads them. Dropping the three tables
 * reverses it.
 */
// i18n-exempt: SQL, never shown
export const migration: Migration = `
  CREATE TABLE IF NOT EXISTS cloud_connections (
    id TEXT NOT NULL PRIMARY KEY,
    provider TEXT NOT NULL,
    name TEXT,
    ref TEXT NOT NULL,
    refused INTEGER NOT NULL,
    position INTEGER NOT NULL,
    limit_usd REAL NOT NULL,
    lease_minutes INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS cloud_yes (
    connection TEXT NOT NULL,
    repo_id TEXT NOT NULL,
    said_at INTEGER NOT NULL,
    PRIMARY KEY (connection, repo_id)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS cloud_spending (
    environment TEXT NOT NULL,
    from_at INTEGER NOT NULL,
    until_at INTEGER NOT NULL,
    connection TEXT NOT NULL,
    month TEXT NOT NULL,
    hour_micros INTEGER NOT NULL,
    after_micros INTEGER NOT NULL,
    gone INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (environment, from_at)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS cloud_spending_month ON cloud_spending (connection, month);
  CREATE INDEX IF NOT EXISTS cloud_spending_there ON cloud_spending (connection) WHERE gone = 0;
`;
