import type { DiskTaskSpace, DiskTasksRequest } from "@shared/diskResources";
import type { ComputerResourcesView } from "@shared/resources";
import { DISK_BRAKE_FLOOR_BYTES } from "./diskBrakeWindow";
import { type DiskWarningVolume, disksUnderPressure } from "./diskWarning";

/** The open tasks whose own files hold the most of one disk, as the first mate hears them. */
export type LargestTasks = Omit<DiskTaskSpace, "volumeId" | "tasks"> & {
  tasks: ({ key: string } & DiskTaskSpace["tasks"][number])[];
};

/** A first mate's own ask: each low disk with its largest tasks, or why none was measured. */
export type LowDiskAnswer =
  | {
      measured: false;
      why: "no-open-warning" | "no-low-disk" | "no-fresh-reading" | "no-task-measured";
    }
  | {
      measured: true;
      disks: (Pick<DiskWarningVolume, "state" | "freeBytes" | "totalBytes" | "location"> & {
        /** Absent on a disk where no task could be measured, beside one where some were. */
        largestTasks?: LargestTasks;
      })[];
    };

/**
 * Names the open tasks that hold the most of a computer's low disk, so their crewmates can clear
 * their own files (docs/heavy-runs.md, "The tasks that hold the most"). Each reading walks every
 * open task's folders, so none is taken without an open warning for that computer.
 */
export class LowDiskTasks {
  constructor(
    private readonly options: {
      measure: (
        computerId: string | null,
        request: DiskTasksRequest,
      ) => Promise<DiskTaskSpace[] | undefined>;
      warned: (computerId: string | null) => boolean;
      /** An open task's key; undefined for one that is not open here. */
      openKey: (taskId: string) => string | undefined;
      snapshot: () => ComputerResourcesView;
      readNext: (computerId: string | null) => Promise<unknown>;
    },
  ) {}

  async read(
    computerId: string | null,
    { epoch, volumes }: { epoch: string; volumes: readonly number[] },
  ): Promise<Map<number, LargestTasks>> {
    if (!volumes.length || !this.options.warned(computerId)) return new Map();
    const measured = await this.options.measure(computerId, {
      epoch,
      volumes: volumes.slice(0, 8),
    });
    return new Map(
      (measured ?? []).map(({ volumeId, tasks, ...rest }) => [
        volumeId,
        {
          ...rest,
          tasks: tasks.flatMap((task) => {
            const key = this.options.openKey(task.taskId);
            return key ? [{ key, ...task }] : [];
          }),
        },
      ]),
    );
  }

  /** The disk whose floor holds a computer's runs; nothing where two are under it, as a run names neither. */
  async underFloor(computerId: string | null): Promise<LargestTasks | undefined> {
    const disk = this.disk(computerId);
    const low = disk?.volumes.filter(({ freeBytes }) => freeBytes < DISK_BRAKE_FLOOR_BYTES) ?? [];
    const [only, second] = low;
    if (!disk || !only || second) return undefined;
    return (await this.read(computerId, { epoch: disk.epoch, volumes: [only.id] })).get(only.id);
  }

  /** What the first mate asks before it offers a look for space on a computer. */
  async now(computerId: string | null): Promise<LowDiskAnswer> {
    if (!this.options.warned(computerId)) return { measured: false, why: "no-open-warning" };
    await this.options.readNext(computerId);
    const disk = this.disk(computerId);
    if (!disk) return { measured: false, why: "no-fresh-reading" };
    const low = disksUnderPressure(disk.volumes);
    if (!low.length) return { measured: false, why: "no-low-disk" };
    const largest = await this.read(computerId, {
      epoch: disk.epoch,
      volumes: low.map(({ id }) => id),
    });
    if (!largest.size) return { measured: false, why: "no-task-measured" };
    return {
      measured: true,
      disks: low.map(({ id, state, freeBytes, totalBytes, location }) => {
        const largestTasks = largest.get(id);
        return {
          state,
          freeBytes,
          totalBytes,
          ...(location ? { location } : {}),
          ...(largestTasks ? { largestTasks } : {}),
        };
      }),
    };
  }

  private disk(computerId: string | null) {
    const reading = this.options
      .snapshot()
      .computers.find((computer) => computer.computerId === computerId)?.reading;
    if (reading?.status !== "fresh" || !reading.observation.disk) return undefined;
    return { epoch: reading.observation.epoch, volumes: reading.observation.disk.volumes };
  }
}
