import { z } from "zod";

export const sealStateSchema = z.enum([
  "user",
  "device",
  "recover",
  "no-copy",
  "unavailable",
  "libraries",
  "access",
]);

export type SealState = z.infer<typeof sealStateSchema>;

/** Only failures with a replacement TPM and a witnessed credential permit a fresh start. */
export function canReplaceSeal(state: SealState | undefined): boolean {
  return state === "recover" || state === "no-copy";
}
