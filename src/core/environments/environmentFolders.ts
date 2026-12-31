import { createHash } from "node:crypto";

/** Where an app profile keeps what it knows of its environments, in its data folder. */
export const ENVIRONMENTS_DIR = "environments";

/** The mark on each environment the app profile at `dataDir` makes, which stays that path's wherever its files go. */
export const containerOwner = (dataDir: string) =>
  `infinitary-${createHash("sha256").update(dataDir).digest("hex").slice(0, 12)}`;
