import { z } from "zod";

/**
 * Why the app left a task's folder where it is (src/core/folderMounts.ts):
 * something is mounted in it, or this computer's mounts could not be read.
 */
export const unremovedMountsSchema = z.enum(["mounted", "unknown"]);
export type UnremovedMounts = z.infer<typeof unremovedMountsSchema>;
