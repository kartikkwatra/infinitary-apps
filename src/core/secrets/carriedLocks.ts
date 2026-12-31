import { z } from "zod";
import type { StandbyLockEntry } from "./authority";
import { openBeside, sealBeside } from "./besideArchive";
import { canonical } from "./custody";
import type { RecoveryFiles } from "./recoveryArchive";

/**
 * The confirmed locks a copy's or a move's sealed file carries beside its
 * archive (docs/devices.md, "Secrets on a computer that keeps a copy"), so
 * the first mate that takes the values over seals them again to exactly the
 * locks the earlier home's Secrets held, never to a list read from the
 * record, which a program on either computer can write.
 */
const MAGIC = "infinitary-standby-locks/1";

const carriedSchema = z.strictObject({
  format: z.literal(1),
  locks: z
    .array(
      z.strictObject({
        device: z.string().min(1).max(64),
        key: z.string().min(1).max(200),
        pq: z.string().min(1).max(4000).optional(),
        at: z.number().int().nonnegative(),
      }),
    )
    .max(64)
    .refine((locks) => new Set(locks.map(({ device }) => device)).size === locks.length),
});

/** The locks sealed beside one archive, as base64: only that archive's key opens them. */
export function sealLocks(files: RecoveryFiles, locks: readonly StandbyLockEntry[]): string {
  const body = Buffer.from(canonical(carriedSchema.parse({ format: 1, locks })));
  try {
    return sealBeside(files, MAGIC, body);
  } finally {
    body.fill(0);
  }
}

/** The locks sealed beside `files`; undefined when they were another archive's or do not authenticate. */
export function openLocks(files: RecoveryFiles, sealed: string): StandbyLockEntry[] | undefined {
  const body = openBeside(files, MAGIC, sealed);
  if (!body) return undefined;
  try {
    const parsed = carriedSchema.safeParse(JSON.parse(body.toString("utf8")));
    return parsed.success ? parsed.data.locks : undefined;
  } catch {
    return undefined;
  } finally {
    body.fill(0);
  }
}
