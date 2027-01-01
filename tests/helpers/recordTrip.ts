import { join } from "node:path";
import type { WorkOrderRequest, WorkOrderResponse } from "@shared/work";
import { PlacedTasks } from "../../src/core/helper/placedTasks";
import { RecordCopy } from "../../src/core/placed/recordCopy";
import { WorkDevices } from "../../src/core/placed/workDevices";

export const TASK = "a1b2c3d4";
const COMPUTER = "work-mini";

export type Answer = WorkOrderResponse<"inf:session:copy">;

/** The home's copy of the task's record at `recordDir`, fed by `answer`. */
export function homeCopy(
  recordDir: string,
  answer: (order: WorkOrderRequest<"inf:session:copy">[0]) => Promise<Answer>,
): RecordCopy {
  const devices = new WorkDevices();
  devices.attach({
    ask: async (_device, channel, args) => {
      if (channel !== "inf:session:copy") throw new Error(`asked ${channel}`);
      return answer((args as WorkOrderRequest<"inf:session:copy">)[0]);
    },
    onWorkDevice: () => () => {},
    onViewDevice: () => () => {},
  });
  return new RecordCopy(
    {
      task: TASK,
      deviceId: COMPUTER,
      devices,
      now: () => 0,
      log: () => {},
      following: () => false,
      callOpen: () => false,
    },
    recordDir,
  );
}

/** A work computer holding the task, the home's copy answered by it, and every file name it sent. */
export function trip(root: string) {
  const tasks = new PlacedTasks(join(root, "work"));
  const sessions = tasks.ensure(TASK).sessions;
  const recordDir = join(root, "home", "sessions");
  const sent: string[] = [];
  const copy = homeCopy(recordDir, async (order) => {
    const answer = await tasks.copy(order.task, order.from, {
      withoutStaged: order.withoutStaged === true,
    });
    sent.push(...answer.files.map((file) => file.name));
    return answer;
  });
  return { sessions, recordDir, copy, sent };
}
