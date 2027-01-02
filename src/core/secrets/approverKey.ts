import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { SecretsUnlock } from "@shared/secretsUnlock";
import type { FreshAuthentication } from "./approvals";
import type { SecretCustody } from "./custody";

/**
 * A Mac's own approval key as its custody keeps it (`SECRET_APPROVER_NAMES`,
 * docs/secrets.md, "Remote decisions"): the private half never leaves this
 * computer; only `device` and `publicKey` are ever sent.
 */
export type ApproverKey = { device: string; privateKey: string; publicKey: string };

/** The key this computer keeps: null when it keeps none, undefined when its custody cannot be read now. */
export async function readApproverKey(
  custody: SecretCustody,
): Promise<ApproverKey | null | undefined> {
  const read = await custody.read("root");
  if (read.kind === "absent") return null;
  if (read.kind !== "value") return undefined;
  try {
    return JSON.parse(read.bytes.toString("utf8")) as ApproverKey;
  } finally {
    read.bytes.fill(0);
  }
}

/** A new P-256 key under `device`, kept in this computer's custody; undefined when it could not be kept. */
export async function makeApproverKey(
  custody: SecretCustody,
  device: string = randomUUID(),
): Promise<ApproverKey | undefined> {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const made: ApproverKey = {
    device,
    privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
  const bytes = Buffer.from(JSON.stringify(made));
  try {
    return (await custody.write("root", bytes)) === "stored" ? made : undefined;
  } finally {
    bytes.fill(0);
  }
}

/**
 * A new key in place of one custody keeps but will not hand over, such as a
 * Keychain item that trusts an earlier build. A key that reads again by now
 * stays, and so does the old item where custody cannot take it out.
 */
export async function replaceUnreadKey(
  custody: SecretCustody,
  device?: string,
): Promise<ApproverKey | undefined> {
  const kept = await readApproverKey(custody);
  if (kept) return kept;
  if (kept === undefined) {
    const gone = await custody.discard?.("root");
    if (gone !== "removed" && gone !== "absent") return undefined;
  }
  return makeApproverKey(custody, device);
}

/** This computer's approval key as the home learns it: its device id and public half, never its private half. */
export type HeldApproverKey = { device: string; publicKey: string };

/**
 * A second copy of a Mac's approval key that only this Mac opens, after the
 * person confirmed, whichever build of the app asks. The Keychain trusts one
 * build of an app whose certificate is not Apple's (docs/local-code-signing.md,
 * "An item's partition"), so this copy is what the next build signs with.
 */
export type SealedApproverKey = {
  /** The key kept here, asking nothing; null when there is none. */
  read(): Promise<HeldApproverKey | null>;
  /** Keeps `key` here in place of any other, asking nothing; keeps none where this Mac cannot. */
  keep(key: ApproverKey): Promise<void>;
  /** The whole key for one signature, once the person confirmed `reason`. */
  open(reason: string, touchIdOnly: boolean): Promise<ApproverKey | "not-confirmed" | "unreadable">;
  forget(): Promise<void>;
};

/**
 * How a computer keeps its approval key and signs with it after confirming
 * the person: a Mac's P-256 key in its own custody, behind Touch ID or its
 * password (`softwareSigner`), or a Windows PC's key that Windows Hello
 * holds and signs with (`createWindowsHelloSigner`).
 */
export type ApproverSigner = {
  kind: "mac" | "windows-hello";
  /** The key this computer keeps: null when it keeps none, undefined when it cannot be read now. */
  read(): Promise<HeldApproverKey | null | undefined>;
  /** A new key under a new device id; undefined when none could be made and kept. */
  make(): Promise<HeldApproverKey | undefined>;
  /** Asks the person to let this app read the key it keeps, where the store can ask: a Mac's Keychain. */
  unlock?(): Promise<SecretsUnlock>;
  /** A new key in place of one that cannot be read, under `device` or a new id; the kept key where it reads. */
  replace?(device?: string): Promise<HeldApproverKey | undefined>;
  /** Whether this computer can confirm the person before a signature now. */
  available(): Promise<boolean>;
  /** What this computer must have set up before it can keep a key, where it can say: Windows Hello. */
  needs?(): Promise<"windows-hello" | undefined>;
  /** The signature over `message`, base64, once the person confirmed it for `reason`; undefined otherwise. */
  sign(message: string, reason: string): Promise<string | undefined>;
};

/**
 * What this computer approves with (`nativeApprover`): none on a run that
 * keeps no Secrets. A Mac keeps its key in its own custody, under a name of
 * its own (`SECRET_APPROVER_NAMES`), and asks Touch ID or its password before
 * each signature; a Windows PC brings Windows Hello's signer.
 */
export type MacApproverHost =
  | {
      custody: SecretCustody;
      authentication: FreshAuthentication;
      touchId?: FreshAuthentication;
      /** The Keychain's own dialogs for the key's one item (`darwinUnlock`). */
      unlock?: () => Promise<SecretsUnlock>;
      /** The copy every later build signs with, where this Mac has a Secure Enclave. */
      sealed?: SealedApproverKey;
    }
  | { signer: ApproverSigner };
