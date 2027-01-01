import type { HostKeychainUnlockOutcome } from "@core/host";
import { KEYCHAIN_READ_INCOMPLETE_CODE } from "@shared/quota";
import { SECRET_ASK_CARD_WORDS } from "@shared/secrets";
import { describe, expect, it } from "vitest";
import type { CustodyRead, CustodySlot, SecretCustody } from "../../core/secrets/custody";
import type { UserDataChoice } from "../userDataDir";
import type { KeychainFile, KeychainLockState } from "./keychainProcess";
import {
  type DarwinSecretsHost,
  darwinUnlock,
  type HostSecrets,
  interactiveUnlock,
  type NativeSecretsPlatforms,
  nativeSecrets,
  SECRETS_CUSTODY_NAMES,
} from "./nativeSecrets";

// Intent: INF-1659, the captain's "Turn it on" - the person's own app builds
// protected Secrets on macOS and Linux with the platform's native custody, and
// INF-4260's "Add Secrets on Windows first" - on Windows too,
// each flavor under its own custody name so a development run never reads the
// release's root, and a run on a throwaway or chosen folder opens no native
// store (docs/secrets.md, "Native custody").

/** Records which platform composed custody for which name; never a native store. */
function platforms() {
  const composed: string[] = [];
  const hosts: DarwinSecretsHost[] = [];
  const compose =
    (platform: string) =>
    (name: string, host?: DarwinSecretsHost): HostSecrets => {
      composed.push(`${platform}:${name}`);
      if (host) hosts.push(host);
      return { custody: { read: async () => ({ kind: "absent" }), write: async () => "stored" } };
    };
  const stand: NativeSecretsPlatforms = {
    darwin: compose("darwin"),
    linux: (name) => compose("linux")(name),
    win32: (name) => compose("win32")(name),
  };
  return { stand, composed, hosts };
}

/** A keychain file no test opens: composing custody must never touch it. */
const noFile: KeychainFile = {
  status: async () => "unknown",
  unlock: async () => ({ kind: "failed", message: "not opened" }),
};

const own = (flavor: "release" | "dev"): UserDataChoice => ({
  kind: "flavor",
  flavor,
  dir: `/data/${flavor}`,
});

describe("nativeSecrets", () => {
  it("composes the platform's custody for the person's own folder, one name per flavor", () => {
    const { stand, composed, hosts } = platforms();
    for (const platform of ["darwin", "linux", "win32"] as const)
      for (const flavor of ["release", "dev"] as const)
        expect(
          nativeSecrets({ platform, choice: own(flavor), keychainFile: noFile }, stand),
        ).toBeDefined();
    expect(composed).toEqual([
      `darwin:${SECRETS_CUSTODY_NAMES.release}`,
      `darwin:${SECRETS_CUSTODY_NAMES.dev}`,
      `linux:${SECRETS_CUSTODY_NAMES.release}`,
      `linux:${SECRETS_CUSTODY_NAMES.dev}`,
      `win32:${SECRETS_CUSTODY_NAMES.release}`,
      `win32:${SECRETS_CUSTODY_NAMES.dev}`,
    ]);
    expect(SECRETS_CUSTODY_NAMES.dev).not.toBe(SECRETS_CUSTODY_NAMES.release);
    // Installed apps keep their root under this name: renaming it would leave
    // every kept secret's sealed file beside no root.
    expect(SECRETS_CUSTODY_NAMES.release).toBe("Infinitary Secrets");
    // The Mac's custody opens the account's own login keychain, not one a caller names.
    expect(hosts).toEqual([{ keychainFile: noFile }, { keychainFile: noFile }]);
  });

  // Intent: INF-10221's review: Linux custody asks the session's screen at each
  // Unlock and ask card, so the reading itself, not one value, reaches it.
  it("hands Linux custody the desktop session's screen reading", () => {
    const { stand } = platforms();
    const seen: (() => Promise<boolean>)[] = [];
    const screen = async () => false;
    nativeSecrets(
      { platform: "linux", choice: own("release"), keychainFile: noFile, screen },
      {
        ...stand,
        linux: (name, host) => {
          seen.push(host.screen);
          return stand.linux(name, host);
        },
      },
    );
    expect(seen).toEqual([screen]);
  });

  it("opens no native store for an isolated or chosen folder, or off macOS, Linux and Windows", () => {
    const { stand, composed } = platforms();
    const elsewhere: UserDataChoice[] = [{ kind: "isolated", dir: "/scratch" }, { kind: "switch" }];
    for (const platform of ["darwin", "linux", "win32"] as const)
      for (const choice of elsewhere)
        expect(nativeSecrets({ platform, choice, keychainFile: noFile }, stand)).toBe(undefined);
    expect(
      nativeSecrets({ platform: "freebsd", choice: own("release"), keychainFile: noFile }, stand),
    ).toBe(undefined);
    expect(composed).toEqual([]);
  });
});

type Slot = Exclude<CustodySlot, "post-quantum" | "forge-sign-ins">;
/** One read's answer: a value, nothing kept, or the OSStatus macOS refused with. */
type Answer = "value" | "absent" | number;

/** The Secrets custody's own slots, answering as given and recording what each read handed over. */
function custody(answers: Record<Slot, Answer>) {
  const reads: CustodySlot[] = [];
  const handed: Buffer[] = [];
  const store: SecretCustody = {
    read: async (slot): Promise<CustodyRead> => {
      reads.push(slot);
      const answer = answers[slot as Slot];
      if (answer === "absent") return { kind: "absent" };
      if (typeof answer === "number") return { kind: "locked", status: answer };
      const bytes = Buffer.from([7, 7, 7]);
      handed.push(bytes);
      return { kind: "value", bytes };
    },
    write: async () => "stored",
  };
  return { store, reads, handed };
}
const SLOTS: Slot[] = [
  "root",
  "authority-head",
  "task-uses-head",
  "project-uses-head",
  "standby-locks-head",
];
const all = (answer: Answer): Record<Slot, Answer> => ({
  root: answer,
  "authority-head": answer,
  "task-uses-head": answer,
  "project-uses-head": answer,
  "standby-locks-head": answer,
});
const AUTH_FAILED = -25293;
const USER_CANCELED = -128;
const NO_INTERACTION = -25308;
const NO_DIALOG = -60008;

// Intent: INF-7345 - after a release signed by another team, the Keychain's
// default Allow hands an item's value once and keeps no trust, so Save read
// locked again after an Unlock that answered yes. Unlock answers yes only when
// Secrets' own silent reads then work.
describe("interactiveUnlock", () => {
  const unlock = async (interactive: Record<Slot, Answer>, silent: Record<Slot, Answer>) =>
    (await interactiveUnlock(custody(interactive).store, custody(silent).store)(true)).outcome;

  it("asks for every slot, so a rules item still untrusted keeps Secrets locked", async () => {
    const trusted = custody({ ...all("value"), "authority-head": USER_CANCELED });
    const silent = custody(all("value"));
    expect((await interactiveUnlock(trusted.store, silent.store)(true)).outcome).toBe(
      "refused-asks",
    );
    expect(trusted.reads).toEqual(SLOTS);
    expect(trusted.handed.every((bytes) => bytes.every((byte) => byte === 0))).toBe(true);
  });

  it("is unlocked once every slot answers and then reads silently, present or not", async () => {
    expect(await unlock(all("value"), all("value"))).toBe("opened");
    expect(await unlock(all("absent"), all("absent"))).toBe("opened");
    expect(await unlock({ ...all("absent"), root: AUTH_FAILED }, all("value"))).toBe(
      "refused-silently",
    );
  });

  it("stays locked when the dialog handed each value once but the silent reads still refuse", async () => {
    const silent = custody(all(AUTH_FAILED));
    expect((await interactiveUnlock(custody(all("value")).store, silent.store)(true)).outcome).toBe(
      "refused-asks",
    );
    expect(silent.reads).toEqual(SLOTS);
    // Always Allow on one dialog only: the other item still refuses a silent read.
    expect(await unlock(all("value"), { ...all("value"), "authority-head": AUTH_FAILED })).toBe(
      "refused-asks",
    );
  });
});

// Intent: INF-3869's review of INF-1659, the captain's choice and the review's
// second round - the app's own process touched the store silently first, so
// only a fresh Keychain process may show macOS's unlock dialog
// (docs/architecture.md, "The latch"), and it unlocks the custody's own file
// by its path, never whichever store a search finds; the in-process read after
// it only re-trusts the app with an item.
describe("darwinUnlock", () => {
  const custodyPath = "/Users/someone/Library/Keychains/login.keychain-db";
  /** A keychain file whose lock reads as given, recording each child it would start. */
  function file(
    state: KeychainLockState,
    unlock: HostKeychainUnlockOutcome = { kind: "unlocked" },
  ) {
    const order: string[] = [];
    const paths: string[] = [];
    const lines: string[] = [];
    const stand: KeychainFile = {
      status: async (path) => {
        order.push("status");
        paths.push(path);
        return state;
      },
      unlock: async (path) => {
        order.push("unlock");
        paths.push(path);
        return unlock;
      },
    };
    const press = (asked: Record<Slot, Answer>, silent: Record<Slot, Answer>) => {
      const asking = custody(asked).store;
      const quiet = custody(silent).store;
      const noting = (store: SecretCustody, name: string): SecretCustody => ({
        ...store,
        read: (slot) => {
          if (order.at(-1) !== name) order.push(name);
          return store.read(slot);
        },
      });
      return darwinUnlock(
        custodyPath,
        stand,
        interactiveUnlock(noting(asking, "asking reads"), noting(quiet, "silent reads")),
        (line) => lines.push(line),
      )();
    };
    return { order, paths, lines, press };
  }

  it("unlocks the custody's own file in a child first, then lets the in-process reads decide", async () => {
    const locked = file("locked");
    expect(await locked.press(all("value"), all("value"))).toBe("opened");
    expect(locked.order).toEqual(["status", "unlock", "asking reads", "silent reads"]);
    expect(locked.paths).toEqual([custodyPath, custodyPath]);
    // A lock the silent child could not read still gets the dialog.
    const unread = file("unknown");
    await unread.press(all("value"), all("value"));
    expect(unread.order).toEqual(["status", "unlock", "asking reads", "silent reads"]);
    // A file that unlocked but an item that still trusts another app stays locked.
    expect(await file("locked").press(all(USER_CANCELED), all(AUTH_FAILED))).toBe("refused-asks");
    // The child's own failure is not the reading: the person may have unlocked it elsewhere.
    const refused = file("locked", { kind: "failed", message: "no" });
    expect(await refused.press(all("value"), all("value"))).toBe("opened");
  });

  it("asks for no unlock dialog when the file is already open or missing", async () => {
    for (const state of ["unlocked", "absent"] as const) {
      const quiet = file(state);
      expect(await quiet.press(all("value"), all("value"))).toBe("opened");
      expect(quiet.order).toEqual(["status", "asking reads", "silent reads"]);
    }
  });

  // Intent: outside request #3145 - Secrets stayed locked on a Mac and nothing said why.
  it("logs one line per press with each status code, and never a value", async () => {
    const refused = file("unlocked");
    await refused.press(
      { ...all("absent"), root: AUTH_FAILED, "authority-head": "value" },
      { ...all("absent"), root: AUTH_FAILED, "authority-head": "value" },
    );
    expect(refused.lines).toEqual([
      "[secrets] unlock outcome=refused-silently keychain=unlocked child=- root=-25293/-25293 authority-head=0/0 task-uses-head=-25300/-25300 project-uses-head=-25300/-25300 standby-locks-head=-25300/-25300",
    ]);
    const cancelled = file("locked", { kind: "failed", code: USER_CANCELED, message: "no" });
    await cancelled.press(all("value"), all(NO_INTERACTION));
    expect(cancelled.lines).toEqual([
      "[secrets] unlock outcome=cancelled keychain=locked child=-128 root=-/-25308 authority-head=-/-25308 task-uses-head=-/-25308 project-uses-head=-/-25308 standby-locks-head=-/-25308",
    ]);
  });

  // Intent: outside request #3145 - the person was told to choose Always Allow
  // on dialogs macOS never showed. Every keychain state, every answer of the
  // unlocking child and every answer of three items are tried together, for
  // each three of the five; the other two are readable, since all five
  // together would be a million cases.
  it("names a dialog's button only after a dialog that had it, in every combination", async () => {
    type Item = { asked: Answer; silent: Answer; dialog: boolean };
    const items: Item[] = [
      { asked: "value", silent: "value", dialog: false },
      { asked: "absent", silent: "absent", dialog: false },
      // Always Allow, Allow alone, Deny, and a password macOS rejected.
      { asked: "value", silent: "value", dialog: true },
      { asked: "value", silent: AUTH_FAILED, dialog: true },
      { asked: USER_CANCELED, silent: AUTH_FAILED, dialog: true },
      { asked: AUTH_FAILED, silent: AUTH_FAILED, dialog: true },
      // Refused with nothing on screen.
      { asked: AUTH_FAILED, silent: AUTH_FAILED, dialog: false },
      { asked: NO_INTERACTION, silent: NO_INTERACTION, dialog: false },
      { asked: NO_DIALOG, silent: NO_INTERACTION, dialog: false },
    ];
    const failed = (code?: number): HostKeychainUnlockOutcome => ({
      kind: "failed",
      message: "no",
      ...(code === undefined ? {} : { code }),
    });
    const children: HostKeychainUnlockOutcome[] = [
      { kind: "unlocked" },
      failed(USER_CANCELED),
      failed(AUTH_FAILED),
      failed(NO_INTERACTION),
      failed(NO_DIALOG),
      failed(KEYCHAIN_READ_INCOMPLETE_CODE),
      failed(),
      { ...failed(), timedOut: true } as HostKeychainUnlockOutcome,
    ];
    const threes = SLOTS.flatMap((a, i) =>
      SLOTS.slice(i + 1).flatMap((b, j) => SLOTS.slice(i + j + 2).map((c) => [a, b, c] as const)),
    );
    const wrong: string[] = [];
    let cases = 0;
    for (const state of ["locked", "unlocked", "absent", "unknown"] as const)
      for (const child of state === "locked" || state === "unknown" ? children : [undefined])
        for (const [a, b, c] of threes)
          for (const first of items)
            for (const second of items)
              for (const third of items) {
                cases += 1;
                const slots = [first, second, third];
                const answers = (pick: "asked" | "silent") => ({
                  ...all("value"),
                  [a]: first[pick],
                  [b]: second[pick],
                  [c]: third[pick],
                });
                const run = file(state, child);
                const outcome = await run.press(answers("asked"), answers("silent"));
                const asked = run.order.includes("asking reads");
                const showed = asked && slots.some((item) => item.dialog);
                const readable = slots.every((item) => typeof item.silent !== "number");
                const words =
                  outcome === "opened" ? "" : SECRET_ASK_CARD_WORDS.stillLocked(outcome);
                const faults = [
                  /\b(Always )?Allow\b/.test(words) && !showed && "names a button nobody saw",
                  (outcome === "opened") !== readable && "opened and readable disagree",
                  asked &&
                    state === "locked" &&
                    child?.kind === "failed" &&
                    "asked for an item of a keychain that stayed locked",
                ].filter(Boolean);
                if (faults.length > 0 && wrong.length < 5)
                  wrong.push(
                    `${faults.join(", ")}: ${outcome} ${JSON.stringify([state, child, a, b, c, slots])}`,
                  );
              }
    expect(wrong).toEqual([]);
    expect(cases).toBe(18 * 10 * 9 ** 3);
  });
});
