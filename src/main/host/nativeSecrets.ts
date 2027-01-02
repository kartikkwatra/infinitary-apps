import { join } from "node:path";
import type { HostCapabilities, HostKeychainUnlockOutcome } from "@core/host";
import { hostPlatform } from "@core/platform";
import type { SecretsStillLocked, SecretsUnlock } from "@shared/secretsUnlock";
import type { BuildFlavor } from "@shared/userDataFolders";
import type { MacApproverHost } from "../../core/secrets/approverKey";
import type { CustodySlot, SecretCustody } from "../../core/secrets/custody";
import type { StandbyLockHost } from "../../core/standby/lock";
import { accountKeychainPath } from "../runEnvironment";
import type { UserDataChoice } from "../userDataDir";
import { createDarwinFreshAuthentication, darwinConfirmed } from "./darwinFreshAuthentication";
import { createDarwinSealedApproverKey } from "./darwinSealedApproverKey";
import { createDarwinSecretCustody, loadDarwinCustodyApi } from "./darwinSecretCustody";
import { loadSecureEnclave } from "./darwinSecureEnclave";
import type { KeychainFile } from "./keychainProcess";
import { createLinuxFreshAuthentication, linuxDesktop } from "./linuxFreshAuthentication";
import { linuxSealedCustody } from "./linuxSealedCustody";
import { createLinuxSecretCustody, loadLibsecretApi } from "./linuxSecretCustody";
import { createWindowsFreshAuthentication, type WindowHandle } from "./windowsFreshAuthentication";
import { createWindowsHelloSigner, loadWindowsHelloApi } from "./windowsHelloKey";
import { createWindowsSecretCustody, loadWindowsCustodyApi } from "./windowsSecretCustody";

/**
 * Protected Secrets in the app itself (docs/secrets.md, "Native custody"):
 * the native custody, fresh confirmation and Unlock gesture the person's own
 * app hands its core, so the core builds the protected owner. Only a run on
 * the person's own data folder gets them; a run on an isolated or chosen
 * folder, and every platform but macOS, Linux and Windows, gets none and so
 * offers no Secrets at all.
 */

export type HostSecrets = NonNullable<HostCapabilities["secrets"]>;

/**
 * The name each flavor's custody items carry: the Keychain service on macOS,
 * the Secret Service item's store attribute on Linux, the start of each
 * Credential Manager item's name on Windows. One per flavor, so the local
 * dev bundle never reads the release's root; `pnpm dev` on the person's own
 * data is the release flavor and reads it, as the installed app does. Renaming one loses every
 * secret that flavor kept: its sealed files then sit beside no root.
 */
export const SECRETS_CUSTODY_NAMES: Readonly<Record<BuildFlavor, string>> = {
  release: "Infinitary Secrets",
  dev: "Infinitary Secrets (development)",
};

/**
 * The name this computer's own approval key is kept under when it approves
 * Secrets uses for another computer (docs/secrets.md, "Remote decisions"):
 * one per flavor, apart from that flavor's own Secrets, so approving never
 * reads them. A Mac keeps its key in its Keychain under it; a Windows PC's
 * Windows Hello key goes by it, and its Credential Manager item under it
 * keeps only the approval device id.
 */
export const SECRET_APPROVER_NAMES: Readonly<Record<BuildFlavor, string>> = {
  release: "Infinitary Secret Approvals",
  dev: "Infinitary Secret Approvals (development)",
};

/**
 * The name this computer's own lock is kept under when it keeps the first
 * mate's secrets with its copy (docs/devices.md, "Secrets on a computer that
 * keeps a copy"): one per flavor, apart from that flavor's own Secrets and
 * approvals, so neither ever reads the other.
 */
export const SECRET_STANDBY_NAMES: Readonly<Record<BuildFlavor, string>> = {
  release: "Infinitary Standby Secrets",
  dev: "Infinitary Standby Secrets (development)",
};

/**
 * This computer's lock for the secrets kept with its copy: on macOS, Linux
 * and Windows, only on the person's own data folder, as Secrets are, and only
 * where the computer can confirm the person. The work mode keeps it; the
 * first mate reads it when it starts here from the copy.
 */
export function nativeStandbyLock(input: {
  platform: NodeJS.Platform;
  flavor: BuildFlavor | undefined;
  /** Linux only: `sessionScreen`'s reading, made before the run opens a display of its own. */
  screen: () => Promise<boolean>;
  /** The window a Windows confirmation belongs to; absent in a run with no window. */
  window?: () => WindowHandle | undefined;
}): StandbyLockHost | undefined {
  if (!input.flavor) return undefined;
  const name = SECRET_STANDBY_NAMES[input.flavor];
  if (input.platform === "darwin") {
    const api = loadDarwinCustodyApi(accountKeychainPath());
    const authentication = createDarwinFreshAuthentication();
    if (!api || !authentication) return undefined;
    return { custody: createDarwinSecretCustody(api, { service: name }), authentication };
  }
  if (input.platform === "linux") {
    const api = loadLibsecretApi();
    const authentication = createLinuxFreshAuthentication();
    if (!authentication) return undefined;
    return {
      custody: linuxSealedCustody({
        name,
        standby: true,
        screen: input.screen,
        keyring: createLinuxSecretCustody(api, { store: name }),
      }),
      authentication,
    };
  }
  if (input.platform === "win32") {
    const api = loadWindowsCustodyApi();
    const authentication = createWindowsFreshAuthentication({ window: input.window });
    if (!api || !authentication) return undefined;
    return { custody: createWindowsSecretCustody(api, { name }), authentication };
  }
  return undefined;
}

/**
 * What a Mac approves with: its own custody for its key and its own fresh
 * confirmation; or what a Windows PC approves with: Windows Hello's signer.
 */
export type NativeApprover = MacApproverHost;

/**
 * This computer's approver, made when its window becomes a view of another
 * computer: only on macOS and Windows, only on the person's own data folder,
 * as Secrets are. A Mac's needs Touch ID or the password to confirm the
 * person; a Windows PC's key is Windows Hello's, and where Windows Hello is
 * not set up the PC keeps none and says so.
 */
export function nativeApprover(input: {
  platform: NodeJS.Platform;
  choice: UserDataChoice;
  /** A Mac's Keychain child (`DarwinSecretsHost`), for a window that can ask the person for its key. */
  keychainFile?: KeychainFile;
}): NativeApprover | undefined {
  if (input.choice.kind !== "flavor") return undefined;
  const name = SECRET_APPROVER_NAMES[input.choice.flavor];
  if (input.platform === "win32") {
    const hello = loadWindowsHelloApi();
    const custody = loadWindowsCustodyApi();
    if (!hello || !custody) return undefined;
    return {
      signer: createWindowsHelloSigner(hello, createWindowsSecretCustody(custody, { name }), name),
    };
  }
  if (input.platform !== "darwin") return undefined;
  const keychainPath = accountKeychainPath();
  const api = loadDarwinCustodyApi(keychainPath);
  const authentication = createDarwinFreshAuthentication();
  if (!api || !authentication) return undefined;
  const custody = createDarwinSecretCustody(api, { service: name });
  const asking = createDarwinSecretCustody(api, { service: name, interactive: true });
  const touchId = createDarwinFreshAuthentication({ touchIdOnly: true });
  const enclave = loadSecureEnclave();
  return {
    ...(enclave
      ? {
          sealed: createDarwinSealedApproverKey(
            join(input.choice.dir, "secret-approver-key.json"),
            enclave,
            darwinConfirmed,
          ),
        }
      : {}),
    ...(touchId ? { touchId } : {}),
    custody,
    authentication,
    ...(input.keychainFile
      ? {
          unlock: darwinUnlock(
            keychainPath,
            input.keychainFile,
            interactiveUnlock(asking, custody, ["root"]),
          ),
        }
      : {}),
  };
}

/** A disposable app brings its own custody and confirmation, including for its paired Mac. */
export function nativeApproverForView(
  override: HostSecrets | undefined,
  choice: UserDataChoice,
  keychainFile: KeychainFile,
): NativeApprover | undefined {
  const authentication = override?.authentication;
  if (authentication)
    return {
      custody: override.approver ?? override.custody,
      authentication,
      touchId: authentication,
    };
  return nativeApprover({ platform: hostPlatform(), choice, keychainFile });
}

/**
 * The custody a move reads or makes this computer's approval key in
 * (docs/devices.md, "Approving devices in a move"): a Mac's alone. A Windows
 * PC's key is Windows Hello's, which a move never makes, since making it asks
 * the person; such a move carries the other devices.
 */
export function approverCustodyForMoves(input: Parameters<typeof nativeApprover>[0]) {
  const approver = nativeApprover(input);
  return approver && "custody" in approver ? approver.custody : undefined;
}

export type DarwinSecretsHost = {
  /**
   * The custody's keychain file in fresh child processes
   * (`createElectronKeychainFile`), whose unlock can always show macOS's unlock
   * dialog: in the app's own process, what touched the store first decides that
   * (docs/architecture.md, "The latch").
   */
  keychainFile: KeychainFile;
  /** The keychain file custody opens: the account's own login keychain unless a check names another. */
  keychainPath?: string;
};

export type LinuxSecretsHost = {
  /** Whether this user's desktop session can show the store's prompt now (./sessionScreen.ts). */
  screen: () => Promise<boolean>;
};

export type WindowsSecretsHost = {
  /** The window Windows Hello's or the password's dialog belongs to; absent in a run with no window. */
  window?: () => WindowHandle | undefined;
};

/** What each platform composes for one custody name; undefined where its native store cannot load. */
export type NativeSecretsPlatforms = {
  darwin: (name: string, host: DarwinSecretsHost) => HostSecrets | undefined;
  linux: (name: string, host: LinuxSecretsHost) => HostSecrets | undefined;
  win32: (name: string, host: WindowsSecretsHost) => HostSecrets | undefined;
};

export function nativeSecrets(
  input: {
    platform: NodeJS.Platform;
    choice: UserDataChoice;
    keychainFile: KeychainFile;
    window?: () => WindowHandle | undefined;
    /** Linux only: whether the desktop session can show the store's prompt (`LinuxSecretsHost`). */
    screen?: () => Promise<boolean>;
  },
  platforms: NativeSecretsPlatforms = NATIVE_SECRETS,
): HostSecrets | undefined {
  if (input.choice.kind !== "flavor") return undefined;
  const name = SECRETS_CUSTODY_NAMES[input.choice.flavor];
  if (input.platform === "darwin")
    return platforms.darwin(name, { keychainFile: input.keychainFile });
  if (input.platform === "linux")
    return platforms.linux(name, { screen: input.screen ?? (async () => true) });
  if (input.platform === "win32") return platforms.win32(name, { window: input.window });
  return undefined;
}

const SEC_ITEM_NOT_FOUND = -25300;
const SEC_USER_CANCELED = -128;
const SEC_AUTH_FAILED = -25293;
/**
 * macOS could not show a dialog: errSecInteractionNotAllowed, outside the
 * logged-in session, and errAuthorizationInternal, behind a locked screen.
 */
const SEC_NO_DIALOG = new Set([-25308, -60008]);

/** Every item Secrets itself keeps in the Keychain. */
const SECRETS_SLOTS: readonly CustodySlot[] = [
  "root",
  "authority-head",
  "task-uses-head",
  "project-uses-head",
  "standby-locks-head",
];

/** What reading every slot came to. `codes` is each slot's OSStatus for the log, never a value. */
type ItemsReading = {
  outcome: Extract<SecretsUnlock, "opened" | "no-dialog" | "refused-asks" | "refused-silently">;
  codes: string;
};

/**
 * The re-trust read of the macOS Unlock gesture: one read of each slot in the
 * app's own process with the Keychain's dialog allowed (`mayAsk`), so the
 * person can trust this app with an item again (that dialog is not latched).
 * It waits until they answer. Only Always Allow re-trusts the app: the
 * dialog's default Allow hands the value once and changes nothing, and Secrets
 * opens with silent reads. So it is opened only when every slot then reads
 * silently too, present or not.
 *
 * A refusal counts as a shown dialog only on proof of one: macOS says the
 * person cancelled, or a value came once that a silent read is still refused.
 * errSecAuthFailed is no proof, since macOS also answers it with no dialog.
 */
export function interactiveUnlock(
  interactive: SecretCustody,
  silent: SecretCustody,
  slots: readonly CustodySlot[] = SECRETS_SLOTS,
): (mayAsk: boolean) => Promise<ItemsReading> {
  const statuses = async (custody: SecretCustody) => {
    const found: (number | undefined)[] = [];
    for (const slot of slots) {
      const read = await custody.read(slot);
      if (read.kind === "value") read.bytes.fill(0);
      found.push(
        read.kind === "value" ? 0 : read.kind === "absent" ? SEC_ITEM_NOT_FOUND : read.status,
      );
    }
    return found;
  };
  const answered = (status: number | undefined) => status === 0 || status === SEC_ITEM_NOT_FOUND;
  return async (mayAsk) => {
    const asked = mayAsk ? await statuses(interactive) : [];
    const quiet = await statuses(silent);
    const showed = asked.some(
      (status, at) => status === SEC_USER_CANCELED || (status === 0 && quiet[at] !== 0),
    );
    return {
      outcome:
        asked.every(answered) && quiet.every(answered)
          ? "opened"
          : showed
            ? "refused-asks"
            : asked.some((status) => status !== undefined && SEC_NO_DIALOG.has(status))
              ? "no-dialog"
              : "refused-silently",
      codes: slots
        .map((slot, at) => `${slot}=${mayAsk ? (asked[at] ?? "none") : "-"}/${quiet[at] ?? "none"}`)
        .join(" "),
    };
  };
}

/** Why the Keychain process left the file locked. A wrong password ends as errSecAuthFailed. */
function whyNotUnlocked(
  failed: Extract<HostKeychainUnlockOutcome, { kind: "failed" }>,
): SecretsStillLocked {
  if (failed.timedOut) return "timed-out";
  if (failed.code === SEC_USER_CANCELED || failed.code === SEC_AUTH_FAILED) return "cancelled";
  return failed.code !== undefined && SEC_NO_DIALOG.has(failed.code)
    ? "no-dialog"
    : "helper-failed";
}

/**
 * The macOS Unlock gesture: a fresh Keychain process unlocks the custody's own
 * keychain file by its path, with macOS's own dialog, then the slots' answers
 * decide. A silent child reads the lock first, so an open store asks nothing
 * and a missing file is not offered a dialog. The child's failure says why
 * only while the slots stay unread: the person may have unlocked it elsewhere.
 *
 * After a failed unlock of a store read as locked, the slots are read silently
 * only. A read with dialogs allowed can open the unlock dialog here too, inside
 * securityd's access list request, and an answer to it, or the end of the asking
 * process, can abort securityd and leave the login keychain locked.
 */
export function darwinUnlock(
  keychainPath: string,
  file: KeychainFile,
  readItems: (mayAsk: boolean) => Promise<ItemsReading>,
  log: (line: string) => void = (line) => console.info(line),
): () => Promise<SecretsUnlock> {
  return async () => {
    const state = await file.status(keychainPath);
    const unlock =
      state === "locked" || state === "unknown" ? await file.unlock(keychainPath) : undefined;
    const failed = unlock?.kind === "failed" ? unlock : undefined;
    const items = await readItems(!(failed && state === "locked"));
    const outcome =
      failed && items.outcome !== "opened" && items.outcome !== "refused-asks"
        ? whyNotUnlocked(failed)
        : items.outcome;
    const child = failed
      ? failed.timedOut
        ? "timeout"
        : (failed.code ?? "none")
      : unlock
        ? 0
        : "-";
    // i18n-exempt: a log line's fields, never shown
    log(`[secrets] unlock outcome=${outcome} keychain=${state} child=${child} ${items.codes}`);
    return outcome;
  };
}

/**
 * Each platform's real composition. Exported so a live check composes exactly
 * this under a check-only name instead of a copy (docs/secrets.md, "In the app").
 */
export const NATIVE_SECRETS: NativeSecretsPlatforms = {
  darwin: (name, host) => {
    // By its path, never the default keychain: a run outside the logged-in
    // session, such as a system job, can get the Mac's System Keychain
    // (docs/secrets.md). Unlock opens the same file, never whichever store a
    // search finds.
    const keychainPath = host.keychainPath ?? accountKeychainPath();
    const api = loadDarwinCustodyApi(keychainPath);
    if (!api) return undefined;
    const authentication = createDarwinFreshAuthentication();
    const custody = createDarwinSecretCustody(api, { service: name });
    return {
      custody,
      ...(authentication ? { authentication } : {}),
      unlock: darwinUnlock(
        keychainPath,
        host.keychainFile,
        interactiveUnlock(
          createDarwinSecretCustody(api, { service: name, interactive: true }),
          custody,
        ),
      ),
    };
  },
  linux: (name, host) => {
    const api = loadLibsecretApi();
    const keyring = createLinuxSecretCustody(api, { store: name });
    const custody = linuxSealedCustody({ name, screen: host.screen, standby: false, keyring });
    const authentication = createLinuxFreshAuthentication();
    return {
      custody,
      ...(authentication ? { authentication } : {}),
      unlock: async () => ((await keyring.unlock()) ? "opened" : "locked"),
      keyringPassword: keyring.keyringPassword,
      screen: host.screen,
      desktop: linuxDesktop(),
    };
  },
  // Credential Manager opens with the person's Windows session and has no
  // lock of its own, so there is no Unlock gesture (./windowsSecretCustody.ts).
  win32: (name, host) => {
    const api = loadWindowsCustodyApi();
    if (!api) return undefined;
    const authentication = createWindowsFreshAuthentication({ window: host.window });
    return {
      custody: createWindowsSecretCustody(api, { name }),
      ...(authentication ? { authentication } : {}),
    };
  },
};
