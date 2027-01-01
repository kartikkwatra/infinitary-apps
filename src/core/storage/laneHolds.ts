import type { AppDatabase } from "./db";
import { placeholders } from "./placeholders";
import { presentationRead } from "./presentationReads";
import { prepared } from "./statements";

/**
 * The honest retry's backoff after the nth provider failure of a row (the
 * captain's Q1): 90 s, 3 min, 5 min, 10 min, then every 15 min, forever.
 */
export const INBOX_BACKOFF_MS: readonly number[] = [
  90_000,
  3 * 60_000,
  5 * 60_000,
  10 * 60_000,
  15 * 60_000,
];
const INBOX_BACKOFF_CEILING_MS = 15 * 60_000;

export function inboxBackoffMs(failures: number): number {
  return INBOX_BACKOFF_MS[Math.max(failures, 1) - 1] ?? INBOX_BACKOFF_CEILING_MS;
}
/**
 * How many unexpected ends of the app in a row, with no turn answering
 * between, hold a task lane whose turn ran through them (INF-9988 part 6,
 * docs/inbox.md "A turn the app stops under twice"): the turn itself may be
 * what takes the app down, so it is not run a third time.
 */
export const CRASH_HOLD_LIMIT = 2;
/** A cut turn's rows: pending again, the attempt given back, the cut counted (`resetInFlight`). */
// i18n-exempt: SQL, never shown
const CUT = "delivered_at = NULL, attempts = MAX(attempts - 1, 0), cuts = cuts + 1";

/**
 * What keeps a lane waiting past its grace: a provider that fails its turns,
 * the same refusal met too often, or an app that keeps stopping under its
 * turn (docs/inbox.md). `InboxStore` owns the rows and makes this one.
 */
export class LaneHolds {
  constructor(
    private readonly db: AppDatabase,
    private readonly now: () => number,
    private readonly changed: () => void,
    private readonly isServiceRecipient: (recipient: string) => boolean,
    private readonly hash: (words: string) => string,
  ) {}

  /**
   * The turn failed at the provider (the honest retry): back to pending
   * WITHOUT spending the attempt, one more failure counted, and due after
   * the backoff for that count - or at `notBefore` when that is later: a
   * spent allowance is not asked again before it resets (the cut-off
   * contract). `refusal`, the words of a request the provider refused,
   * counts the refusals in a row that met the same words (`refusals`); a
   * failure in other words, or no refusal, starts that count again. Returns the highest failure count among the
   * rows, after this one, and the highest same-words count.
   */
  releaseAfterProviderFailure(
    ids: number[],
    options: { notBefore?: number; refusal?: string } = {},
  ): { failures: number; refusals: number } {
    this.changed();
    if (ids.length === 0) return { failures: 0, refusals: 0 };
    const now = this.now();
    const notBefore = options.notBefore ?? 0;
    const refusal = options.refusal !== undefined ? this.hash(options.refusal) : null;
    return this.db.transaction(() => {
      const rows = this.db
        .prepare(
          `SELECT id, failures, refusal, refusals FROM inbox WHERE id IN (${placeholders(ids)})`,
        )
        .all(...ids) as {
        id: number;
        failures: number;
        refusal: string | null;
        refusals: number | null;
      }[];
      const update = this.db.prepare(
        `UPDATE inbox SET delivered_at = NULL, attempts = MAX(attempts - 1, 0), failures = ?,
           failing_since = COALESCE(failing_since, ?), next_attempt_at = ?, refusal = ?, refusals = ?
         WHERE id = ?`,
      );
      let highest = 0;
      let same = 0;
      for (const row of rows) {
        const failures = row.failures + 1;
        const refusals =
          refusal === null ? 0 : row.refusal === refusal ? (row.refusals ?? 0) + 1 : 1;
        update.run(
          failures,
          now,
          Math.max(now + inboxBackoffMs(failures), notBefore),
          refusal,
          refusals,
          row.id,
        );
        highest = Math.max(highest, failures);
        same = Math.max(same, refusals);
      }
      return { failures: highest, refusals: same };
    })();
  }

  /**
   * The lane is stuck at its provider (docs/inbox.md, "Stuck at its
   * provider"): every row still waiting on it stops being attempted and is
   * kept, until an answer - a steer, a fresh conversation or another model
   * - unsticks it (`unstick`, `movedProvider`), or a turn goes through
   * (`endOutage`). `crashes`, for a lane held after the app stopped under
   * its turn (docs/inbox.md, "A turn the app stops under twice"), says how
   * many unexpected ends held it.
   */
  holdStuck(recipient: string, crashes?: number): void {
    this.changed();
    this.db
      .prepare(
        // i18n-exempt: SQL, never shown
        `UPDATE inbox SET stuck_at = ?, stuck_crashes = ?
         WHERE recipient = ? AND delivered_at IS NULL AND escalated_at IS NULL AND stuck_at IS NULL`,
      )
      .run(this.now(), crashes ?? null, recipient);
  }

  /**
   * Whether the lane is stuck at its provider, and since when and after how
   * many same-words failures - or, with `crashes`, held after that many
   * unexpected ends of the app under its turn; undefined while it is neither.
   */
  stuck(recipient: string): { since: number; refusals: number; crashes?: number } | undefined {
    const row = presentationRead(this.db, "inbox", recipient, "stuck", () =>
      prepared(
        this.db,
        // i18n-exempt: SQL, never shown
        `SELECT MIN(stuck_at) AS since, MAX(refusals) AS refusals, MAX(stuck_crashes) AS crashes FROM inbox
       WHERE recipient = ? AND stuck_at IS NOT NULL AND delivered_at IS NULL AND escalated_at IS NULL`,
      ).get(recipient),
    ) as { since: number | null; refusals: number | null; crashes: number | null };
    if (row.since === null) return undefined;
    return {
      since: row.since,
      refusals: row.refusals ?? 0,
      ...(row.crashes !== null ? { crashes: row.crashes } : {}),
    };
  }

  /**
   * Every task lane held after the app stopped under its turn, with when it
   * was held and after how many unexpected ends: what the boot tells the
   * first mate of, once per hold (`CrewRenewals.tellCrashHolds`).
   */
  crashHolds(): { recipient: string; since: number; crashes: number }[] {
    return this.db
      .prepare(
        // i18n-exempt: SQL, never shown
        `SELECT recipient, MIN(stuck_at) AS since, MAX(stuck_crashes) AS crashes FROM inbox
         WHERE stuck_crashes IS NOT NULL AND stuck_at IS NOT NULL AND delivered_at IS NULL
           AND escalated_at IS NULL
         GROUP BY recipient ORDER BY recipient`,
      )
      .all() as { recipient: string; since: number; crashes: number }[];
  }

  /**
   * A turn on the lane ended, however it ended, without the app stopping
   * under it: the unexpected ends it counted no longer run in a row
   * (docs/inbox.md, "A turn the app stops under twice"). A lane already held
   * stays held until it is answered.
   */
  answered(recipient: string): void {
    const reset = this.db
      .prepare(
        // i18n-exempt: SQL, never shown
        "UPDATE inbox SET crashes = 0 WHERE recipient = ? AND crashes > 0",
      )
      .run(recipient).changes;
    if (reset > 0) this.changed();
  }

  /**
   * An answer reached a stuck lane: its kept rows are due now. Their
   * same-words count stays, so an answer that meets the same refusal again
   * makes the lane stuck at once. Returns whether the lane was stuck.
   */
  unstick(recipient: string): boolean {
    this.changed();
    return (
      this.db
        .prepare(
          // i18n-exempt: SQL, never shown
          `UPDATE inbox SET stuck_at = NULL, stuck_crashes = NULL, next_attempt_at = NULL
           WHERE recipient = ? AND stuck_at IS NOT NULL`,
        )
        .run(recipient).changes > 0
    );
  }

  /**
   * A lane's provider outage, read from its rows: the most failures any
   * waiting row has met and when the earliest of them first failed. Zero
   * failures means the lane is not in an outage.
   */
  outage(recipient: string): { failures: number; since: number | null } {
    // Every posture read asks it, so it is compiled once (INF-683).
    const row = presentationRead(this.db, "inbox", recipient, "outage", () =>
      prepared(
        this.db,
        `SELECT MAX(failures) AS failures, MIN(failing_since) AS since FROM inbox
       WHERE recipient = ? AND escalated_at IS NULL AND failures > 0`,
      ).get(recipient),
    ) as { failures: number | null; since: number | null };
    return { failures: row.failures ?? 0, since: row.since };
  }

  /**
   * The provider answered on this lane: its outage is over, so every row
   * still backing off is due now, with its failures cleared. A crash hold
   * stays: the provider serving again answers nothing about the turn that
   * stopped the app twice, which only a steer, an unstick or a move the
   * first mate or the captain asked for clears. It answers whether the lane
   * goes on: false while a crash hold stays, so the account's back wake
   * leaves that task out, as the crash-held wake speaks for it.
   */
  endOutage(recipient: string): boolean {
    this.changed();
    this.db
      .prepare(
        // i18n-exempt: SQL, never shown
        `UPDATE inbox SET failures = 0, failing_since = NULL, next_attempt_at = NULL,
           refusal = NULL, refusals = 0, stuck_at = NULL
         WHERE recipient = ? AND (failures > 0 OR stuck_at IS NOT NULL) AND delivered_at IS NULL
           AND stuck_crashes IS NULL`,
      )
      .run(recipient);
    return this.stuck(recipient)?.crashes === undefined;
  }

  /**
   * The provider answered on the lane's computer, though not on this lane
   * yet (docs/inbox.md, "A computer that cannot reach the provider"): every
   * row still backing off is due now. Its failures stay, so the lane's own
   * turn that goes through still ends its outage and says so on its
   * timeline. A lane stuck or held stays as it is.
   */
  retryNow(recipient: string): void {
    const changed = this.db
      .prepare(
        // i18n-exempt: SQL, never shown
        `UPDATE inbox SET next_attempt_at = NULL
         WHERE recipient = ? AND failures > 0 AND next_attempt_at IS NOT NULL
           AND delivered_at IS NULL AND escalated_at IS NULL AND stuck_at IS NULL`,
      )
      .run(recipient).changes;
    if (changed > 0) this.changed();
  }

  /**
   * The lane's task moved to another provider (INF-849): what waits on it
   * is due now, with the attempts and failures the provider it left spent
   * given back, so the new provider gets the whole budget, and a lane stuck
   * at the provider it left goes on. The same-words count stays, so the new
   * provider refusing the same way makes it stuck at once. Rows already set
   * aside stay set aside. A move the host made by itself (`keepCrashHold`),
   * such as off an account that ran out, leaves a crash hold in place.
   */
  movedProvider(recipient: string, options: { keepCrashHold?: boolean } = {}): void {
    this.changed();
    // i18n-exempt: SQL, never shown
    const kept = options.keepCrashHold ? " AND stuck_crashes IS NULL" : "";
    this.db
      .prepare(
        // i18n-exempt: SQL, never shown
        `UPDATE inbox SET attempts = 0, failures = 0, failing_since = NULL, next_attempt_at = NULL,
           stuck_at = NULL, stuck_crashes = NULL
         WHERE recipient = ? AND delivered_at IS NULL AND escalated_at IS NULL${kept}`,
      )
      .run(recipient);
  }

  /**
   * Boot sweep: rows a dead process left in-flight go back to pending and
   * re-deliver (at-least-once). A quit or crash cut the turn serving them,
   * which is not the crewmate refusing them: each is given its attempt back
   * and counts one more cut, so the replay says it follows a restart and
   * repeated quits inside one long turn never set it aside. It stays due one
   * grace after its attempt began. Returns how many were reset. The lanes in
   * `keep` stay as they are: their turn went on without this process, on a
   * computer that runs work, which says where it is once it is back.
   *
   * `unexpected` says the last run ended without stopping in order (`RunNote`):
   * each task lane it cut counts one more unexpected end, and one that reaches
   * `CRASH_HOLD_LIMIT` is held (`countCuts`).
   */
  resetInFlight(keep: readonly string[] = [], options: { unexpected?: boolean } = {}): number {
    this.changed();
    const kept = keep.length > 0 ? ` AND recipient NOT IN (${placeholders(keep)})` : "";
    return this.db.transaction(() => {
      const ids = (
        this.db
          .prepare(`SELECT id FROM inbox WHERE delivered_at IS NOT NULL${kept}`)
          .all(...keep) as { id: number }[]
      ).map((row) => row.id);
      const held = this.countCuts(ids, options.unexpected === true);
      // A stop in order breaks every lane's run of unexpected ends, a lane
      // waiting out its grace included; a held lane keeps its count until it
      // is answered, and a kept lane's turn went on on another computer.
      if (options.unexpected !== true)
        this.db
          .prepare(
            // i18n-exempt: SQL, never shown
            `UPDATE inbox SET crashes = 0 WHERE crashes > 0 AND stuck_at IS NULL${kept}`,
          )
          .run(...keep);
      const reset = this.db
        .prepare(`UPDATE inbox SET ${CUT} WHERE delivered_at IS NOT NULL${kept}`)
        .run(...keep).changes;
      for (const { recipient, crashes } of held) this.holdStuck(recipient, crashes);
      return reset;
    })();
  }

  /**
   * A turn the stop or crash of the computer that ran it cut, while this
   * process ran on (a conversation held on another computer): its rows go
   * back by the boot sweep's own rule (`resetInFlight`), `unexpected` when
   * that computer said its run ended without stopping in order. Returns
   * whether that held the lane.
   */
  releaseCut(ids: number[], options: { unexpected?: boolean } = {}): { held: boolean } {
    this.changed();
    if (ids.length === 0) return { held: false };
    return this.db.transaction(() => {
      const inFlight = (
        this.db
          .prepare(
            `SELECT id FROM inbox WHERE delivered_at IS NOT NULL AND id IN (${placeholders(ids)})`,
          )
          .all(...ids) as { id: number }[]
      ).map((row) => row.id);
      const held = this.countCuts(inFlight, options.unexpected === true);
      this.db
        .prepare(
          // i18n-exempt: SQL, never shown
          `UPDATE inbox SET ${CUT} WHERE delivered_at IS NOT NULL AND id IN (${placeholders(ids)})`,
        )
        .run(...ids);
      for (const { recipient, crashes } of held) this.holdStuck(recipient, crashes);
      return { held: held.length > 0 };
    })();
  }

  /**
   * The unexpected-end count of each task lane whose in-flight rows `ids` a
   * cut is about to put back (docs/inbox.md, "A turn the app stops under
   * twice"). After an unexpected end the cut rows take one more than the most
   * any live row on the lane holds, so a row the lane gained since its last
   * cut does not start the count again; after a stop in order the lane's
   * count starts again. Service lanes never count. Answers the lanes that
   * reached `CRASH_HOLD_LIMIT`; the caller holds them once the rows are back.
   */
  private countCuts(
    ids: readonly number[],
    unexpected: boolean,
  ): { recipient: string; crashes: number }[] {
    if (ids.length === 0) return [];
    const lanes = (
      this.db
        .prepare(`SELECT DISTINCT recipient FROM inbox WHERE id IN (${placeholders(ids)})`)
        .all(...ids) as { recipient: string }[]
    )
      .map((row) => row.recipient)
      .filter((recipient) => !this.isServiceRecipient(recipient));
    const held: { recipient: string; crashes: number }[] = [];
    for (const recipient of lanes) {
      if (!unexpected) {
        this.answered(recipient);
        continue;
      }
      const most = this.db
        .prepare(
          // i18n-exempt: SQL, never shown
          "SELECT MAX(crashes) AS most FROM inbox WHERE recipient = ? AND escalated_at IS NULL",
        )
        .get(recipient) as { most: number | null };
      const crashes = (most.most ?? 0) + 1;
      this.db
        .prepare(
          // i18n-exempt: SQL, never shown
          `UPDATE inbox SET crashes = ? WHERE recipient = ? AND id IN (${placeholders(ids)})`,
        )
        .run(crashes, recipient, ...ids);
      if (crashes >= CRASH_HOLD_LIMIT) held.push({ recipient, crashes });
    }
    return held;
  }
}
