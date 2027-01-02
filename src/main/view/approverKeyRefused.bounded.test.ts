import type { HostKeychainUnlockOutcome } from "@core/host";
import type { ApproverKey, SealedApproverKey } from "@core/secrets/approverKey";
import type { SecretApprovals } from "@shared/secrets";
import { expect, it } from "vitest";
import { type Dialog, standInKeychain } from "../../../tests/helpers/standInKeychain";
import { createDarwinSecretCustody, silentWhileLocked } from "../host/darwinSecretCustody";
import { darwinUnlock, interactiveUnlock } from "../host/nativeSecrets";
import { MacApprover } from "./macApprover";

// Intent: INA-225 - a key macOS refuses is unlocked by the person's press, and
// replaced only as the fallback; and the next build asks for nothing again.
// Three rules, over every order of events:
// 1. This Mac's approval key is replaced only while macOS refuses this app's
//    read of it, and only after the person chose Make a new key following an
//    Unlock that failed, or the home asked this Mac for a key again.
// 2. The window offers Allow exactly when this app may read the key and the
//    home holds that same key.
// 3. On a Mac with a Secure Enclave, a key this app has read once stays
//    readable in every later build, with no Keychain dialog.
const SERVICE = "Infinitary Secret Approvals";
const USE = "card-secrets-use-calendar";
const EVENTS = [
  "new build",
  "lock keychain",
  "open keychain",
  "home asks",
  "home stops",
  "home confirms",
  "unlock: always allow",
  "unlock: allow",
  "unlock: deny",
  "make a new key",
] as const;
type Event = (typeof EVENTS)[number];
const LONGEST = 4;

/** The sealed copy as a Mac with a Secure Enclave keeps it: any build reads which key it is. */
function sealedCopy() {
  let kept: ApproverKey | null = null;
  const key: SealedApproverKey = {
    read: async () => kept && { device: kept.device, publicKey: kept.publicKey },
    keep: async (next) => {
      kept = next;
    },
    open: async () => kept ?? "not-confirmed",
    forget: async () => {
      kept = null;
    },
  };
  return { key, publicKey: () => kept?.publicKey };
}

function world(enclave: boolean) {
  const keychain = standInKeychain();
  const sealed = sealedCopy();
  const api = silentWhileLocked(keychain.api);
  const custody = createDarwinSecretCustody(api, { service: SERVICE });
  const asking = createDarwinSecretCustody(api, { service: SERVICE, interactive: true });
  const home = {
    asked: true,
    enrolled: undefined as { device: string; key: string } | undefined,
    offer: undefined as { device: string; key: string } | undefined,
  };
  const start = (seals = enclave) =>
    new MacApprover({
      host: () => ({
        custody,
        ...(seals ? { sealed: sealed.key } : {}),
        authentication: { available: async () => true, confirm: async () => true },
        unlock: darwinUnlock(
          "login.keychain-db",
          {
            status: async () => (keychain.state.locked ? "locked" : "unlocked"),
            unlock: async (): Promise<HostKeychainUnlockOutcome> => {
              if (keychain.state.dialogs[0] === "deny")
                return { kind: "failed", code: -128, message: "cancelled" };
              keychain.state.locked = false;
              return { kind: "unlocked" };
            },
          },
          interactiveUnlock(asking, custody, ["root"]),
          () => {},
        ),
      }),
      label: () => "Studio Mac",
      home: () => "MacBook Pro",
      paired: () => "studio-mac",
      invoke: async (channel, [input]) => {
        const { device, key } = (input ?? {}) as { device: string; key?: string };
        if (channel === "inf:secrets:view")
          return {
            devices: home.enrolled ? [{ device: home.enrolled.device, paired: "studio-mac" }] : [],
          };
        if (channel === "inf:secrets:enroll") {
          if (key && home.enrolled?.key !== key) home.offer = { device, key };
          return undefined;
        }
        return {
          asked: home.asked,
          offered: home.offer?.device === device,
          waiting: [],
          ...(home.enrolled?.device === device
            ? { device: { label: "Studio Mac", generation: 1, key: home.enrolled.key } }
            : {}),
        } as unknown as SecretApprovals;
      },
    });
  return { keychain, home, start, sealed };
}

/** How this run met its key: read at the start, started while the keychain was locked, or kept by a build that sealed no copy. */
const STARTS = ["reads its key", "starts locked", "read by an older build first"] as const;

async function run(enclave: boolean, from: (typeof STARTS)[number], events: readonly Event[]) {
  const { keychain, home, start, sealed } = world(enclave);
  let builds = 0;
  const older = from === "read by an older build first";
  let mac = start(enclave && !older);
  const confirms = () => {
    if (!home.offer) return;
    home.enrolled = home.offer;
    home.offer = undefined;
    home.asked = false;
  };
  await mac.refresh();
  confirms();
  await mac.refresh();
  if (older) {
    mac = start();
    await mac.refresh();
  }
  if (from === "starts locked") {
    keychain.state.locked = true;
    mac = start();
    await mac.refresh();
  }
  const enrolledFirst = sealed.publicKey();
  let unlockFailed = false;
  const offersRightly = (label: string) => {
    const after = keychain.kept(SERVICE, "root");
    const key =
      after && (JSON.parse(Buffer.from(after.value, "base64").toString()) as { publicKey: string });
    const [card] = mac.shown([
      { id: USE, body: "", actions: [{ id: "allow-once:pass" }, { id: "deny:pass" }] },
    ]) as [{ actions: { id: string }[] }];
    const offers = card.actions.some(({ id }) => id.startsWith("allow-once"));
    const may =
      (after?.trusted === true || (enclave && sealed.publicKey() === key?.publicKey)) &&
      home.enrolled?.key === key?.publicKey;
    if (offers) expect(may, `${label}: offers Allow without its key`).toBe(true);
    if (!keychain.state.locked) expect(offers, `${label}: Allow`).toBe(may);
  };
  for (const [at, event] of events.entries()) {
    const label = [from, ...events.slice(0, at + 1)].join(", ");
    let before = keychain.kept(SERVICE, "root");
    const wasLocked = keychain.state.locked;
    let chosen = false;
    if (event === "new build") {
      builds += 1;
      keychain.state.caller = `build ${builds}`;
      before = keychain.kept(SERVICE, "root");
      mac = start();
      unlockFailed = false;
    } else if (event === "lock keychain") keychain.state.locked = true;
    else if (event === "open keychain") keychain.state.locked = false;
    else if (event === "home asks") {
      if (!home.enrolled) home.asked = true;
    } else if (event === "home stops") {
      home.asked = false;
      home.enrolled = undefined;
      home.offer = undefined;
    } else if (event === "home confirms") confirms();
    else if (event === "make a new key") {
      chosen = unlockFailed;
      await mac.replaceKey();
    } else {
      keychain.state.dialogs = [event.slice("unlock: ".length).replace(" ", "-") as Dialog];
      await mac.unlockKey();
      unlockFailed = !keychain.kept(SERVICE, "root")?.trusted;
    }
    // macOS tells the window nothing when its keychain locks or opens, so the next press meets what it last read.
    const unheard = event === "lock keychain" || event === "open keychain";
    if (!unheard) await mac.refresh();

    const after = keychain.kept(SERVICE, "root");
    if (after?.value !== before?.value) {
      expect(before?.trusted ?? false, `${label}: a readable key was replaced`).toBe(false);
      expect(chosen || home.asked, `${label}: replaced unasked`).toBe(true);
      expect(wasLocked && keychain.state.locked, `${label}: replaced while locked`).toBe(false);
    }
    if (!unheard) offersRightly(label);
    if (enclave) {
      expect(sealed.publicKey(), `${label}: the sealed key`).toBe(enrolledFirst);
      expect(keychain.shown, `${label}: a Keychain dialog`).toEqual([]);
    }
  }
  await mac.refresh();
  offersRightly([from, ...events].join(", "));
}

it(`replaces only a refused key that was asked for, and offers Allow only with its own key, in every order of ${LONGEST} events from each start, with and without a Secure Enclave`, async () => {
  const orders = (length: number): Event[][] =>
    length === 0
      ? [[]]
      : orders(length - 1).flatMap((first) => EVENTS.map((event) => [...first, event]));
  const all = orders(LONGEST);
  expect(all).toHaveLength(EVENTS.length ** LONGEST);
  for (const enclave of [false, true])
    for (const from of STARTS) for (const events of all) await run(enclave, from, events);
}, 120_000);
