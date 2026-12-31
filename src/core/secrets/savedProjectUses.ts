import { z } from "zod";
import type { RootKeys, SecretCustody } from "./custody";
import type { ProjectUse } from "./projectUses";
import { SavedYeses } from "./savedYeses";

const projectUseSchema = z.strictObject({
  id: z.uuid(),
  project: z.string().min(1),
  secret: z.strictObject({
    ref: z.string().min(1),
    version: z.number().int().positive(),
    revision: z.string().min(1),
  }),
  since: z.number(),
  usedOn: z.number(),
});
const recordSchema = z.strictObject({
  format: z.literal("infinitary-project-uses/1"),
  yeses: z.array(projectUseSchema),
});

/**
 * The project yeses on disk (docs/secrets.md, "For this project"), under
 * `SavedYeses`' rules. A record of its own, so a build that predates it reads
 * none and asks, and never meets one inside the task allowances' record,
 * whose strict shape would then drop every task's.
 */
export class SavedProjectUses extends SavedYeses<ProjectUse> {
  constructor(dir: string, keys: RootKeys, custody: SecretCustody) {
    super(
      {
        file: "project-uses.json",
        head: "project-uses-head",
        purpose: "project-uses",
        schema: z.strictObject({ record: recordSchema, mac: z.string() }),
        recordOf: (yeses) => ({ format: "infinitary-project-uses/1", yeses }),
        yesesOf: (record) => recordSchema.parse(record).yeses,
      },
      dir,
      keys,
      custody,
    );
  }
}
