import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { standInEnclave } from "../../../tests/helpers/standInEnclave";
import { makeApproverKey } from "../../core/secrets/approverKey";
import type { SecretCustody } from "../../core/secrets/custody";
import { createDarwinSealedApproverKey } from "./darwinSealedApproverKey";

// Intent: INA-225 - the approval key outlives every new build, in a file only
// this Mac's Secure Enclave opens once the person confirmed.
async function sealedKey() {
  const enclave = standInEnclave();
  const file = join(scratchDir("sealed-approver-"), "secret-approver-key.json");
  const store: SecretCustody = {
    read: async () => ({ kind: "absent" }),
    write: async () => "stored",
    remove: async () => "absent",
  };
  const key = await makeApproverKey(store, "studio-mac");
  const later = await makeApproverKey(store, "studio-mac");
  if (!key || !later) throw new Error("no key");
  return {
    enclave,
    file,
    key,
    later,
    kept: createDarwinSealedApproverKey(file, enclave.api, enclave.confirmed),
  };
}

it("names its key without asking, and hands it over only once the person confirmed", async () => {
  const { enclave, file, kept, key } = await sealedKey();
  expect(await kept.read()).toBeNull();
  await kept.keep(key);
  expect(await kept.read()).toEqual({ device: "studio-mac", publicKey: key.publicKey });
  expect(enclave.asked).toEqual([]);
  expect(readFileSync(file, "utf8")).not.toContain(key.privateKey);
  enclave.state.confirms = false;
  expect(await kept.open("allow this use", false)).toBe("not-confirmed");
  enclave.state.confirms = true;
  expect(await kept.open("allow this use", true)).toEqual(key);
  expect(enclave.asked).toEqual([
    { reason: "allow this use", touchIdOnly: false },
    { reason: "allow this use", touchIdOnly: true },
  ]);
});

it("says a key another Mac's Secure Enclave holds is unreadable", async () => {
  const { enclave, kept, key } = await sealedKey();
  await kept.keep(key);
  enclave.state.replaced = true;
  expect(await kept.open("allow this use", false)).toBe("unreadable");
});

it("never hands a damaged file to the Secure Enclave, which could wait on it for ever", async () => {
  const { enclave, file, kept, key } = await sealedKey();
  await kept.keep(key);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  saved.kept.handle = `AAAA${saved.kept.handle.slice(4)}`;
  writeFileSync(file, JSON.stringify(saved));
  expect(await kept.read()).toBeNull();
  expect(await kept.open("allow this use", false)).toBe("not-confirmed");
  expect(enclave.opened()).toBe(0);
});

it("keeps no earlier key where the new one cannot be sealed", async () => {
  const { enclave, kept, key, later } = await sealedKey();
  await kept.keep(key);
  enclave.state.seals = false;
  await kept.keep(later);
  expect(await kept.read()).toBeNull();
});
