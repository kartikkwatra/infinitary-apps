import type { TaskRecord } from "../storage/taskRecords";
import type { OutsideReads } from "./outsideReads";
import type { OutsideDue, PlacedOutsideVisit } from "./savedOutsideData";

/** One closed task's entry in a computer's Kept working files list; a task may have several there. */
type KeptEntryThere = { readonly task: string; readonly key: string; readonly closedAt: number };

export type KeptOutsideThereOptions = {
  reads: OutsideReads;
  task: (taskId: string) => Pick<TaskRecord, "deviceId"> | undefined;
  /** What each computer that runs work keeps, by device id, as its last answer listed it. */
  listed: () => Readonly<Record<string, readonly KeptEntryThere[]>>;
  /** Has that computer replace what is due in a task's kept files there (`PlacedSessions.deleteOutsideKept`). */
  clean: (deviceId: string, taskId: string, due: OutsideDue) => Promise<PlacedOutsideVisit>;
  log: (line: string) => void;
};

/**
 * Words from outside in the working files a computer that runs work keeps
 * for a task whose record names another computer, or none: those of a first
 * mate that left it, which its work brought into its own list
 * (docs/task-retention.md, "Kept files on a computer a first mate leaves").
 * A task's own visit asks only the computer its record names.
 *
 * The ledger keeps up to when each listed entry was read (`keptRead`), so
 * one listed late, after its task was settled, is owed a read by itself, and
 * so is every one after an update. A home that took over began from a copy of
 * the ledger, which may lack hours the one before it noted: every entry is
 * read once more when its close is due, since nothing in it was read later.
 */
export class KeptOutsideThere {
  /** Entries on the computer their task's record names, which that task's own visit reads this pass. */
  private own = new Set<string>();

  constructor(private readonly options: KeptOutsideThereOptions) {}

  /**
   * Before a pass visits the tasks: forgets the entries owed a read by
   * `cutoff`, or every one, and what is no longer listed. A visit settles its
   * task's hours, so an entry owed by them is forgotten first and a quit
   * between the two loses none. One on the computer its task's record names
   * is left to that task's own visit, which lets its conversation go and
   * opens it again.
   */
  settleList(cutoff: number, every = false): void {
    const { reads, task } = this.options;
    const read: Record<string, Record<string, number>> = {};
    this.own = new Set();
    for (const [deviceId, entries] of Object.entries(this.options.listed())) {
      const known = new Map(Object.entries(reads.keptRead()[deviceId] ?? {}));
      const stands = entries.flatMap(({ task: id, key, closedAt }): [string, number][] => {
        const readTo = known.get(key);
        if (
          !every &&
          readTo !== undefined &&
          !reads.dueBetween(id, readTo, cutoff) &&
          !(closedAt > readTo && closedAt <= cutoff)
        )
          return [[key, readTo]];
        if (task(id)?.deviceId === deviceId) {
          reads.retry(id);
          this.own.add(entryName(deviceId, key));
        }
        return [];
      });
      if (stands.length > 0) read[deviceId] = Object.fromEntries(stands);
    }
    reads.keepKeptRead(read);
  }

  /** Asks for each entry owed a read, once a task on each computer, and answers what each came to. */
  async visit(
    due: OutsideDue,
    cutoff: number,
  ): Promise<{ reader: string; visit: PlacedOutsideVisit }[]> {
    const { reads, task, clean, log } = this.options;
    const visits: { reader: string; visit: PlacedOutsideVisit }[] = [];
    for (const [deviceId, entries] of Object.entries(this.options.listed())) {
      const known = reads.keptRead()[deviceId] ?? {};
      const owed = new Map<string, string[]>();
      for (const { task: id, key } of entries)
        if (!Object.hasOwn(known, key)) owed.set(id, [...(owed.get(id) ?? []), key]);
      for (const [reader, keys] of owed) {
        if (task(reader)?.deviceId === deviceId) {
          // Its own visit read those it was left; one it moved to since is asked for from the next pass on.
          if (reads.earliestDue(reader, cutoff) === undefined)
            this.keep(
              deviceId,
              keys.filter((key) => this.own.has(entryName(deviceId, key))),
              cutoff,
            );
          continue;
        }
        const visit = await clean(deviceId, reader, due).catch((error: unknown) => {
          log(
            `[outside-data] ${reader}'s kept files elsewhere: ${error instanceof Error ? error.message : String(error)}`,
          );
          return "waiting" as const;
        });
        if (visit === "changed" || visit === "unchanged" || visit === "gone")
          this.keep(deviceId, keys, cutoff);
        visits.push({ reader, visit });
      }
    }
    return visits;
  }

  private keep(deviceId: string, keys: readonly string[], cutoff: number): void {
    if (keys.length === 0) return;
    const read = this.options.reads.keptRead();
    this.options.reads.keepKeptRead({
      ...read,
      [deviceId]: { ...read[deviceId], ...Object.fromEntries(keys.map((key) => [key, cutoff])) },
    });
  }
}

const entryName = (deviceId: string, key: string): string => JSON.stringify([deviceId, key]);
