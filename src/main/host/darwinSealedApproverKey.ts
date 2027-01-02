import { readFile, rm } from "node:fs/promises";
import { z } from "zod";
import type { SealedApproverKey } from "../../core/secrets/approverKey";
import { sha256, writePrivateFile } from "../../core/secrets/custody";
import type { DarwinConfirmed } from "./darwinFreshAuthentication";
import type { SecureEnclaveApi } from "./darwinSecureEnclave";

const keptSchema = z.object({
  version: z.literal(1),
  device: z.string().min(1),
  publicKey: z.string().min(1),
  handle: z.string().min(1),
  sealed: z.string().min(1),
});
type Kept = z.infer<typeof keptSchema>;
/** Some damaged handles make Security wait for ever instead of refusing, so a damaged file is never tried. */
const fileSchema = z.object({ kept: keptSchema, sum: z.string() });
const sumOf = (kept: Kept) =>
  sha256([kept.device, kept.publicKey, kept.handle, kept.sealed].join("\n"));

/**
 * This Mac's approval key in a file only its Secure Enclave opens, after the
 * person confirmed (`SecureEnclaveApi`). The public half stands beside it in
 * the clear, so reading which key this Mac keeps asks nothing.
 */
export function createDarwinSealedApproverKey(
  file: string,
  enclave: SecureEnclaveApi,
  confirmed: DarwinConfirmed,
): SealedApproverKey {
  const kept = async (): Promise<Kept | null> => {
    try {
      const { kept, sum } = fileSchema.parse(JSON.parse(await readFile(file, "utf8")));
      return sum === sumOf(kept) ? kept : null;
    } catch {
      return null;
    }
  };
  const forget = () => rm(file, { force: true });
  return {
    read: async () => {
      const key = await kept();
      return key && { device: key.device, publicKey: key.publicKey };
    },
    keep: async (key) => {
      const bytes = Buffer.from(key.privateKey, "base64");
      const made = await enclave.seal(bytes).catch(() => undefined);
      bytes.fill(0);
      // An earlier key left here would stand in for this one once macOS refuses the Keychain again.
      if (!made) return forget();
      const next: Kept = {
        version: 1,
        device: key.device,
        publicKey: key.publicKey,
        handle: made.handle.toString("base64"),
        sealed: made.sealed.toString("base64"),
      };
      await writePrivateFile(file, JSON.stringify({ kept: next, sum: sumOf(next) }));
    },
    open: async (reason, touchIdOnly) => {
      const key = await kept();
      if (!key) return "not-confirmed";
      const answer = await confirmed({ touchIdOnly }, reason, async (context) => {
        const bytes = await enclave.open(
          {
            handle: Buffer.from(key.handle, "base64"),
            sealed: Buffer.from(key.sealed, "base64"),
          },
          context,
        );
        if (!bytes) return "unreadable";
        const privateKey = bytes.toString("base64");
        bytes.fill(0);
        return { device: key.device, publicKey: key.publicKey, privateKey };
      });
      return answer ?? "not-confirmed";
    },
    forget,
  };
}
