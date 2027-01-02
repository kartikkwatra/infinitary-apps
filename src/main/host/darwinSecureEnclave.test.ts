import { expect, it } from "vitest";
import { darwinConfirmed } from "./darwinFreshAuthentication";
import { loadSecureEnclave } from "./darwinSecureEnclave";

// Intent: INA-225 - the approval key is sealed to this Mac's Secure Enclave
// by any build, signed or not. Sealing touches no keychain and asks nothing.
it.skipIf(process.platform !== "darwin")(
  "binds on this Mac, and seals or says it cannot, without asking the person",
  async () => {
    const enclave = loadSecureEnclave();
    expect(enclave).toBeDefined();
    const made = await enclave?.seal(Buffer.from("approval key"));
    // A virtual Mac has no Secure Enclave and answers undefined.
    if (made) expect(made.sealed.includes("approval key")).toBe(false);
  },
);

/**
 * The real Secure Enclave and the real prompt, opt-in, on a Mac with a person at it:
 *
 *   INFINITARY_SECURE_ENCLAVE_PROBE=1 pnpm vitest run src/main/host/darwinSecureEnclave.test.ts
 */
it.skipIf(process.platform !== "darwin" || process.env.INFINITARY_SECURE_ENCLAVE_PROBE !== "1")(
  "opens what it sealed after one confirmation",
  async () => {
    const enclave = loadSecureEnclave();
    const made = await enclave?.seal(Buffer.from("approval key"));
    expect(made).toBeDefined();
    const opened = await darwinConfirmed({}, "check the Secure Enclave binding", async (context) =>
      made ? enclave?.open(made, context) : undefined,
    );
    expect(opened?.toString()).toBe("approval key");
  },
  120_000,
);
