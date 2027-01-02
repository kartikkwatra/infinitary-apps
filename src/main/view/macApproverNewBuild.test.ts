import { join } from "node:path";
import { makeApproverKey } from "@core/secrets/approverKey";
import * as m from "@shared/i18n/messages.generated";
import { SECRET_DEVICE_WORDS, SECRET_MAC_WORDS, SECRETS_WORDS } from "@shared/secrets";
import { describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { INPUT, PAIRED, type Raised, setUp, world } from "../../../tests/helpers/macApproverWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { standInEnclave } from "../../../tests/helpers/standInEnclave";
import { standInKeychain } from "../../../tests/helpers/standInKeychain";
import { createDarwinSealedApproverKey } from "../host/darwinSealedApproverKey";
import { createDarwinSecretCustody, silentWhileLocked } from "../host/darwinSecretCustody";
import { darwinUnlock, interactiveUnlock } from "../host/nativeSecrets";
import { MacApprover, softwareSigner } from "./macApprover";

// Intent: INA-225 - on a Mac already listed as an approver, "the window offers
// Allow on secret-use cards again after our own build replaces the app, with no
// step on the first mate's computer"; "if the key still cannot be read, the
// window can replace it, and turning the switch off and on from the first
// mate's computer raises a new code card instead of waiting for ever".
describe("a Mac whose approval key macOS keeps from a new build", () => {
  const SERVICE = "Infinitary Secret Approvals";

  /** An enrolled Mac whose app was then replaced by another build, with a use waiting on a card. */
  async function replacedBuild(
    enclave?: ReturnType<typeof standInEnclave>,
    sealedFile = join(scratchDir("approver-sealed-"), "secret-approver-key.json"),
  ) {
    const w = world();
    await w.settings.put(INPUT);
    const keychain = standInKeychain();
    const api = silentWhileLocked(keychain.api);
    const custody = createDarwinSecretCustody(api, { service: SERVICE });
    const asking = createDarwinSecretCustody(api, { service: SERVICE, interactive: true });
    const sent: string[] = [];
    // The first build is from before the sealed copy; every later one keeps it.
    const started = (seals = true) =>
      new MacApprover({
        host: () => ({
          ...(enclave && seals
            ? { sealed: createDarwinSealedApproverKey(sealedFile, enclave.api, enclave.confirmed) }
            : {}),
          custody,
          authentication: { available: async () => true, confirm: async () => true },
          unlock: darwinUnlock(
            "/Users/someone/Library/Keychains/login.keychain-db",
            {
              status: async () => (keychain.state.locked ? "locked" : "unlocked"),
              unlock: async () => {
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
        paired: () => PAIRED,
        invoke: (channel, args) => {
          sent.push(channel);
          return w.invoke(channel, args);
        },
      });
    await (await setUp(w, started(false))).confirm();
    const [enrolled] = (await w.settings.view()).devices;
    keychain.state.caller = "new-team";
    const mac = started();
    const receipt = await w.ask();
    const use = w.cards.at(-1);
    await mac.refresh();
    const shown = () => (mac.shown([use]) as [Raised])[0];
    const labels = () => shown().actions.map(({ label }) => label);
    const press = (label: string) =>
      mac.act(use?.id ?? "", shown().actions.find((one) => one.label === label)?.id ?? "");
    const key = () => keychain.kept(SERVICE, "root")?.value;
    return { w, keychain, mac, receipt, enrolled, shown, labels, press, key, sent, started };
  }

  const allows = async ({
    w,
    receipt,
    press,
  }: Pick<Awaited<ReturnType<typeof replacedBuild>>, "w" | "receipt" | "press">) => {
    expect(await press(SECRETS_WORDS.once)).toEqual({});
    await vi.waitFor(async () => expect(await w.state(receipt.request)).toBe("completed"));
  };

  it("says macOS refused the key, and one Always Allow brings Allow back with the same key", async () => {
    const f = await replacedBuild();
    const before = f.key();
    expect(f.labels()).toEqual([m.secretsMacKeyUnlock(), SECRETS_WORDS.deny]);
    expect(f.shown().body).toContain("macOS did not let Infinitary read");
    expect(f.shown().body).not.toContain(SECRET_MAC_WORDS.notSetUp("MacBook Pro"));
    f.keychain.state.dialogs = ["always-allow"];
    expect(await f.press(m.secretsMacKeyUnlock())).toEqual({ refusal: m.secretsMacKeyRead() });
    expect(f.keychain.shown).toEqual(["root"]);
    expect(f.labels()).toEqual([SECRETS_WORDS.once, SECRETS_WORDS.deny]);
    expect(f.key()).toBe(before);
    expect((await f.w.settings.view()).devices).toEqual([f.enrolled]);
    await allows(f);
    expect(new Set(f.sent)).toEqual(
      new Set(["inf:secrets:approvals", "inf:secrets:enroll", "inf:secrets:decide"]),
    );
  });

  it("offers a new key only once the dialog left the old one unread, and the home replaces this Mac's approval by its code", async () => {
    const f = await replacedBuild();
    f.keychain.state.dialogs = ["allow"];
    expect(await f.press(m.secretsMacKeyUnlock())).toEqual({
      refusal: m.secretsMacKeyStillRefused(),
    });
    expect(f.labels()).toEqual([
      m.secretsMacKeyUnlock(),
      m.secretsMacKeyReplace(),
      SECRETS_WORDS.deny,
    ]);
    expect(await f.press(m.secretsMacKeyReplace())).toEqual({
      refusal: m.secretsMacKeyReplaced(),
    });
    // Until the code is confirmed the new key allows nothing.
    expect(f.labels()).toEqual([SECRETS_WORDS.deny]);
    const card = f.w.cards.at(-1);
    expect(card?.title).toBe(SECRET_DEVICE_WORDS.enrollTitle("Studio Mac"));
    const effect = card?.actions.find(({ label }) => label === SECRET_DEVICE_WORDS.confirm)?.effect;
    if (effect?.kind !== "host" || !effect.arg) throw new Error("No confirm action.");
    await f.w.settings.decide(effect.arg);
    const { devices } = await f.w.settings.view();
    expect(devices).toMatchObject([{ device: f.enrolled?.device, generation: 2, paired: PAIRED }]);
    expect(devices[0]?.code).not.toBe(f.enrolled?.code);
    // A changed approver ends the uses that waited, so the next ask is the one to allow.
    const receipt = await f.w.ask();
    await f.mac.refresh();
    const next = f.w.pass(SECRETS_WORDS.once);
    await allows({ w: f.w, receipt, press: () => f.mac.act(next.card, next.action) });
  });

  it("keeps the old key where the home is out of reach", async () => {
    const f = await replacedBuild();
    await f.press(m.secretsMacKeyUnlock());
    const before = f.key();
    f.w.invokeFails(true);
    expect(await f.press(m.secretsMacKeyReplace())).toEqual({
      refusal: m.secretsMacKeyNotReplaced({ home: "MacBook Pro" }),
    });
    expect(f.key()).toBe(before);
  });

  it("raises a new code card when the home turns the switch off and on, but never from a locked keychain", async () => {
    const f = await replacedBuild();
    const before = f.key();
    await f.w.settings.action({ kind: "forget-device", device: f.enrolled?.device ?? "" });
    const { question } = await f.w.settings.view();
    await f.w.settings.action({ kind: "answer", pass: question?.confirm.pass ?? "" });
    expect((await f.w.settings.view()).devices).toEqual([]);
    f.keychain.state.locked = true;
    await f.w.settings.action({ kind: "ask-phone", paired: PAIRED });
    await f.mac.refresh();
    expect(f.key()).toBe(before);
    expect((await f.w.settings.view()).phones).toMatchObject([{ state: "waiting" }]);
    f.keychain.state.locked = false;
    f.mac.front(true);
    await vi.waitFor(async () =>
      expect((await f.w.settings.view()).phones).toMatchObject([{ state: "comparing" }]),
    );
    expect(f.key()).not.toBe(before);
    expect(f.w.cards.at(-1)?.title).toBe(SECRET_DEVICE_WORDS.enrollTitle("Studio Mac"));
  });

  /** The next build of an app whose key was unlocked once in the build before, with a use waiting. */
  async function nextBuild() {
    const enclave = standInEnclave();
    const f = await replacedBuild(enclave);
    f.keychain.state.dialogs = ["always-allow"];
    await f.press(m.secretsMacKeyUnlock());
    f.keychain.state.caller = "build after that";
    const mac = f.started();
    await mac.refresh();
    const shown = () => (mac.shown([f.w.cards.at(-1)]) as [Raised])[0];
    const labels = () => shown().actions.map(({ label }) => label);
    const press = (label: string) =>
      mac.act(
        f.w.cards.at(-1)?.id ?? "",
        shown().actions.find((one) => one.label === label)?.id ?? "",
      );
    return { ...f, enclave, mac, labels, press };
  }

  it("after one Unlock, every later build allows with the same key and macOS asks for no item again", async () => {
    const f = await nextBuild();
    expect(f.keychain.kept(SERVICE, "root")?.trusted).toBe(false);
    expect(f.labels()).toEqual([SECRETS_WORDS.once, SECRETS_WORDS.deny]);
    await allows(f);
    expect(f.enclave.asked).toHaveLength(1);
    expect(f.keychain.shown).toEqual(["root"]);
    expect((await f.w.settings.view()).devices).toEqual([f.enrolled]);
  });

  it("offers Unlock approvals again where the Secure Enclave no longer opens the key", async () => {
    const f = await nextBuild();
    f.enclave.state.replaced = true;
    expect(await f.press(SECRETS_WORDS.once)).toEqual({ refusal: SECRET_MAC_WORDS.notConfirmed });
    await f.mac.refresh();
    expect(f.labels()).toEqual([m.secretsMacKeyUnlock(), SECRETS_WORDS.deny]);
  });

  // A home's move makes this Mac's Keychain key anew with no press here
  // (docs/secrets.md, "Approving devices in a move"), so the copy must follow it.
  it("seals the key the Keychain holds now, in place of an earlier one", async () => {
    const enclave = standInEnclave();
    const file = join(scratchDir("approver-sealed-"), "secret-approver-key.json");
    const sealed = createDarwinSealedApproverKey(file, enclave.api, enclave.confirmed);
    const custody = disposableCustody();
    const signer = () =>
      softwareSigner(
        custody,
        { available: async () => true, confirm: async () => true },
        undefined,
        { key: sealed, touchIdOnly: false },
      );
    const first = await signer().make();
    const second = await makeApproverKey(custody, first?.device);
    expect(second?.publicKey).not.toBe(first?.publicKey);
    await signer().read();
    expect(await sealed.read()).toEqual({ device: first?.device, publicKey: second?.publicKey });
  });
});
