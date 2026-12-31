import { HERE, PLACE_SAID } from "@shared/deviceNames";
import { type Said, said, saidLine } from "@shared/i18n/said";
import type { AwayCopy } from "@shared/placement";
import { CopyInUse } from "../workspace/copyInUse";
import { awayCopyRefFor } from "../workspace/workspaceService";
import type { PlacedCopiesOptions } from "./placedCopies";
import type { PlacedMovesHost } from "./placedMoves";

/** What `PlacedCopies` lends `AwayCopies`. Every step runs in the task's own queue there. */
type AwayCopiesHost = Pick<PlacedMovesHost, "ask" | "take"> & {
  /** Throws `CopyInUse` while a program there is using the copy. */
  retireThere(
    deviceId: string,
    order: { orderId: string; task: string; kept: string | null },
  ): Promise<unknown>;
  listInUse(deviceId: string, taskIds: readonly string[]): void;
};

/** The copies tasks left on computers they moved off while those were out of reach (docs/helper.md, "Moving a task off a computer that is out of reach"). */
export class AwayCopies {
  constructor(
    private readonly options: PlacedCopiesOptions,
    private readonly host: AwayCopiesHost,
  ) {}

  /**
   * The copy a task left on a computer it moved off while that computer was
   * out of reach, now that it is back (docs/helper.md, "Moving a task off a
   * computer that is out of reach"): its conversation there is closed for
   * good, so that computer stops running the task; what its working copy
   * holds that never merged is saved there as one commit and brought here,
   * onto a ref of its own in the task's project (`awayCopyRefFor`); and
   * the record notes the commit, the ref and the folder there, once. The
   * working copy and the task's folder there stay as they are.
   */
  async keep(
    deviceId: string,
    taskId: string,
    left: AwayCopy,
    folder: string | undefined,
  ): Promise<void> {
    if (left.kept) return;
    const record = this.options.tasks.get(taskId);
    if (!record) return;
    await this.options.closeThere(deviceId, taskId, `left-close:${taskId}:${left.at}`);
    const status = await this.host.ask(deviceId, "inf:working-copy:status", [{ task: taskId }]);
    const kept: NonNullable<AwayCopy["kept"]> = { at: this.options.now() };
    if (status.present) {
      if (folder) kept.folder = folder;
      Object.assign(kept, await this.save(deviceId, taskId, left));
    }
    const entries = this.options.tasks.get(taskId)?.shape?.away_copies ?? [];
    if (!entries.some((entry) => entry.from === deviceId && entry.at === left.at)) return;
    const name = this.options.deviceName(deviceId);
    this.note(
      taskId,
      { ...left, kept },
      saidLine(
        kept.sha && kept.ref
          ? said("recordNoteAwayCopyBackSaved", {
              computer: name,
              here: PLACE_SAID.here,
              ref: kept.ref,
            })
          : status.present
            ? said("recordNoteAwayCopyBackNothing", { computer: name })
            : said("recordNoteAwayCopyBackNone", { computer: name }),
      ),
    );
    this.options.awayCopyKept?.(taskId);
  }

  /**
   * Saves there what the copy holds that never merged and brings it here
   * onto the move's own ref, unless `left` already names that commit;
   * answers the commit and the ref, or nothing when nothing is unmerged.
   */
  private async save(
    deviceId: string,
    taskId: string,
    left: AwayCopy,
  ): Promise<{ sha?: string; ref?: string }> {
    const { kept: saved } = await this.host.ask(deviceId, "inf:working-copy:keep", [
      { orderId: `left-keep:${taskId}:${left.at}`, task: taskId },
    ]);
    if (!saved) return {};
    const ref = awayCopyRefFor(taskId, left.at);
    if (left.kept?.sha === saved.sha) return { sha: saved.sha, ref };
    const repoDir = await this.options.homeRepo(this.options.tasks.get(taskId)?.repoId ?? null);
    // Work it saved that has nowhere to land here is not kept yet: the next contact tries again.
    if (!repoDir) throw new Error(`${HERE.this} has no repository for its project to save it in`);
    const sha = await this.host.take(deviceId, taskId, repoDir, "kept", ref);
    if (sha !== saved.sha) throw new Error("The kept work that arrived is not what was kept.");
    return { sha, ref };
  }

  /** Writes what is kept of the copy `left` names onto its entry as the record reads now. */
  private note(
    taskId: string,
    { from, at, kept }: AwayCopy,
    line?: { text: string; said?: Said },
  ): void {
    this.options.tasks.placement.setAwayCopies(
      taskId,
      (this.options.tasks.get(taskId)?.shape?.away_copies ?? []).map((entry) =>
        entry.from === from && entry.at === at ? { ...entry, kept } : entry,
      ),
      line,
    );
  }

  /**
   * The copy goes once its work is saved here (`keep`, first if it
   * was not yet) and its conversation's record is brought home, since this
   * Mac copied it last at a turn's end there and sessions are never pruned:
   * the working copy is saved again, since a program may have written to it
   * while it stayed, and retired there against that save, then the task's
   * folder there is removed, and the record notes when.
   */
  async drop(deviceId: string, taskId: string, folder?: string): Promise<void> {
    const leftNow = () =>
      this.options.tasks
        .get(taskId)
        ?.shape?.away_copies?.findLast((entry) => entry.from === deviceId);
    const left = leftNow();
    if (!left || left.kept?.removed !== undefined) return;
    if (!left.kept) await this.keep(deviceId, taskId, left, folder);
    const known = leftNow();
    if (!known?.kept) throw new Error("what it left there is not saved here yet");
    let kept = known.kept;
    await this.options.copyRecordThere(deviceId, taskId);
    const status = await this.host.ask(deviceId, "inf:working-copy:status", [{ task: taskId }]);
    if (status.present) {
      kept = { ...kept, ...(await this.save(deviceId, taskId, known)) };
      // Written before the removal: a copy that stays still names the newest save.
      if (kept.sha !== known.kept.sha) this.note(taskId, { ...left, kept });
      await this.host
        .retireThere(deviceId, {
          orderId: `left-retire:${taskId}:${left.at}`,
          task: taskId,
          kept: kept.sha ?? null,
        })
        .catch((caught: unknown) => {
          if (caught instanceof CopyInUse) this.host.listInUse(deviceId, [taskId]);
          throw caught;
        });
    }
    await this.host.ask(deviceId, "inf:session:remove", [
      { orderId: `left-remove:${taskId}:${left.at}`, task: taskId },
    ]);
    const name = this.options.deviceName(deviceId);
    this.note(
      taskId,
      { ...left, kept: { ...kept, removed: this.options.now() } },
      saidLine(
        kept.sha && kept.ref
          ? said("recordNoteAwayCopyRemovedSaved", {
              computer: name,
              here: PLACE_SAID.here,
              ref: kept.ref,
            })
          : said("recordNoteAwayCopyRemovedNothing", { computer: name }),
      ),
    );
  }
}
