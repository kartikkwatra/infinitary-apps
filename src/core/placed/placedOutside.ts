import { OUTSIDE_FILES_STAY_CHANGE } from "@shared/savedOutsideData";
import { type WorkOrderResponse, workOrders } from "@shared/work";
import { DeviceOutOfReachError } from "../connection/connection";
import { type ContractChangeName, contractChange } from "../connection/contractChanges";
import {
  dueRule,
  type OutsideDue,
  type PlacedOutsideVisit,
  rewriteOutsideData,
} from "../integrations";
import type { TaskRecord } from "../storage/taskRecords";
import { type PlacedHost, REATTACH_ONLY_OPEN } from "./crewMachines";
import type { PlacedSession } from "./placedSession";
import { heldSession, type Placed } from "./placedState";
import type { WorkDevices } from "./workDevices";

/**
 * The words from outside a crewmate's conversation on a computer that runs
 * work holds, cleared there once due, for `PlacedSessions`
 * (docs/task-retention.md, "Words from outside"; docs/helper.md, "Words
 * from outside").
 */

const OUTSIDE_FILES_STAY = contractChange(OUTSIDE_FILES_STAY_CHANGE);

/** What clearing words from outside reads of the home's side (`PlacedSessions`). */
export type OutsideReach = {
  readonly devices: WorkDevices;
  now(): number;
  /** The computers that run work on the list, by device id. */
  computers(): readonly string[];
  /** Whether a computer `computers` leaves out is off the list, rather than in a list that could not be read. */
  knowsComputers(): boolean;
  nameOf(deviceId: string): string;
  takesOutsideFiles(deviceId: string): boolean;
  listsChange(deviceId: string, change: ContractChangeName): boolean;
  /** Whether a conversation held here is refused there until accepted again (`PlacedLedger.refused`). */
  refusedHeld(taskId: string): boolean;
  refuseHeld(taskId: string, refused: boolean): void;
  /** The supervisor, once it exists. */
  host(): PlacedHost | undefined;
  /** The task's state, kept from the first ask on (`loadPlaced`). */
  load(task: string, deviceId: string): Placed;
  /** Opens the conversation there again for the session this Mac holds (`PlacedOpens.reopen`). */
  reopen(placed: Placed, session: PlacedSession, deviceId: string): Promise<void>;
};

/**
 * The words from outside a task's conversation there holds, once due
 * (`inf:session:delete-outside`; docs/task-retention.md, "Words from
 * outside"): this Mac's copy of its callbacks' answers first, then that
 * computer's files, and this Mac's copy of each it changed, whole. `files`
 * are files from outside due in its hand-over folder there. A computer out
 * of reach or without the change, or an open there unanswered, waits for
 * a later pass, as one does while the list cannot be read; one no longer
 * on the list leaves this Mac's copy to the caller (`gone`). This Mac opens the conversation again, routed, or, on
 * an older computer that opens it by itself, lets its own go first. A file
 * that computer could not remove, or was not asked to, is in the answer's
 * `stays`. With `filesOnly` it is asked for the files alone, whatever the
 * conversation does, where it takes that (`outside-files-stay.md`).
 */
export async function deleteOutside(
  reach: OutsideReach,
  record: TaskRecord,
  due: OutsideDue,
  files: readonly string[] = [],
  filesOnly = false,
): Promise<PlacedOutsideVisit> {
  const deviceId = record.deviceId;
  if (!deviceId) return "gone";
  // An unreadable list shows no computer yet loses none: its files and words stay to be asked for.
  if (!reach.computers().includes(deviceId))
    return reach.knowsComputers() ? "gone" : { computer: reach.nameOf(deviceId), until: "reach" };
  const alone = filesOnly && reach.listsChange(deviceId, OUTSIDE_FILES_STAY);
  const rule = dueRule(due.kinds);
  const placed = reach.load(record.id, deviceId);
  const answers = alone ? 0 : await rewriteOutsideData(placed.ledger.callsFile, rule, due.legacy);
  if (answers > 0) placed.ledger.reread();
  const computer = reach.nameOf(deviceId);
  if (!reach.devices.inReach(deviceId)) return { computer, until: "reach" };
  if (!reach.devices.takesCurrentWork(deviceId)) return { computer, until: "update" };
  if (files.length > 0 && !reach.takesOutsideFiles(deviceId)) return { computer, until: "update" };
  const ask = async (how: { holdReopen?: true; filesOnly?: true }) =>
    workOrders["inf:session:delete-outside"].response.parse(
      await reach.devices.ask(deviceId, "inf:session:delete-outside", [
        {
          orderId: `delete-outside:${record.id}:${reach.now()}`,
          task: record.id,
          kinds: due.kinds,
          legacy: due.legacy,
          ...(files.length > 0 ? { files: [...files] } : {}),
          ...how,
        },
      ]),
    );
  if (alone) {
    try {
      return staying("unchanged", (await ask({ filesOnly: true })).stays);
    } catch (caught) {
      if (caught instanceof DeviceOutOfReachError) return { computer, until: "reach" };
      throw caught;
    }
  }
  // An open there unanswered, or one here not yet accepted (still refused), is not to let go.
  const [live, refused] = [heldSession(placed), reach.refusedHeld(placed.task)];
  if (placed.asking > 0 || placed.adopting || placed.cleaning || (live && refused))
    return staying("waiting", files);
  // An older computer reopens it unchecked: never reattached to (`refusedThere`), let go first.
  const older = !reach.listsChange(deviceId, REATTACH_ONLY_OPEN);
  if (older) reach.refuseHeld(placed.task, true);
  // Only a session held, only at once: one left for a turn's end would wake its words first.
  if (older && live && !live.isStreaming()) reach.host()?.letGo?.(placed.task, true);
  if (older && heldSession(placed))
    return reach.refuseHeld(placed.task, refused), staying("waiting", files);
  // Opens there wait for its answer, and words to it for the reopen it asks too.
  let cleaned: (open: boolean | Promise<boolean>) => void = () => {};
  const gate = new Promise<boolean>((done) => (cleaned = done));
  let answered = () => {};
  placed.cleaning = new Promise<void>((done) => (answered = done));
  const before = placed.reopening;
  const held = gate.then(async (open) => open && (await before) !== false);
  placed.reopening = held;
  let answer: WorkOrderResponse<"inf:session:delete-outside"> | undefined;
  let lost: unknown;
  try {
    // The home opens it again after routing it (`reattach-only-open.md`).
    answer = await ask(older ? {} : { holdReopen: true });
  } catch (caught) {
    lost = caught;
  }
  placed.cleaning = undefined;
  answered();
  // A reopen asked meanwhile, which waited for this answer, is the one that opens it again.
  const session = older || placed.adopting ? undefined : heldSession(placed);
  // Let go of there or not known: this Mac opens it again, routed; words given back then go.
  if (session && (!answer || answer.reopen || answer.status === "changed"))
    void reach.reopen(placed, session, deviceId).then(() => reach.host()?.caughtUp([placed.task]));
  if (placed.reopening === held) placed.reopening = before;
  cleaned(placed.reopening ?? true);
  // A wait for that computer's update ends: what it holds is refused now.
  if (older) reach.host()?.caughtUp([placed.task]);
  if (!answer) {
    if (lost instanceof DeviceOutOfReachError) return { computer, until: "reach" };
    throw lost;
  }
  if (answer.status === "waiting") return staying("waiting", answer.stays);
  const copied = await placed.record.replaceDue(answer.files, rule, due.legacy);
  if (copied.short) return staying("waiting", answer.stays);
  const changed = answer.status === "changed" || answers > 0 || copied.any;
  return staying(changed ? "changed" : "unchanged", answer.stays);
}

/** A visit's answer, naming the due files still in the hand-over folder there when any is. */
function staying(
  visit: "changed" | "unchanged" | "waiting",
  stays: readonly string[] = [],
): PlacedOutsideVisit {
  return stays.length > 0 ? { visit, stays } : visit;
}
