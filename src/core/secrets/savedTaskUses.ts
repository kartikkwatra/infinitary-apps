import { z } from "zod";
import type { RootKeys, SecretCustody } from "./custody";
import { SavedYeses } from "./savedYeses";
import type { TaskUse } from "./taskUses";

const taskUseSchema = z.strictObject({
  id: z.uuid(),
  task: z.string().min(1),
  computer: z.strictObject({ id: z.string().min(1), label: z.string() }).optional(),
  program: z.string(),
  secrets: z
    .array(
      z.strictObject({
        ref: z.string().min(1),
        version: z.number().int().positive(),
        revision: z.string().min(1),
      }),
    )
    .min(1),
  since: z.number(),
});
const recordSchema = z.strictObject({
  format: z.literal("infinitary-task-uses/1"),
  allowances: z.array(taskUseSchema),
});

/** The task allowances on disk (docs/secrets.md, "Allow for this task"), under `SavedYeses`' rules. */
export class SavedTaskUses extends SavedYeses<TaskUse> {
  constructor(dir: string, keys: RootKeys, custody: SecretCustody) {
    super(
      {
        file: "task-uses.json",
        head: "task-uses-head",
        purpose: "task-uses",
        schema: z.strictObject({ record: recordSchema, mac: z.string() }),
        recordOf: (allowances) => ({ format: "infinitary-task-uses/1", allowances }),
        yesesOf: (record) => recordSchema.parse(record).allowances,
      },
      dir,
      keys,
      custody,
    );
  }
}
