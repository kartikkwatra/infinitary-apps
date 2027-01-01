import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SECRETS_WORDS } from "@shared/secrets";
import { describe, expect, it } from "vitest";
import {
  type DisposableCustody,
  disposableCustody,
} from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { RECORD_ROOTS } from "../homeMove/record";
import { ProtectedAuthority } from "../secrets/authority";
import { sealLocks } from "../secrets/carriedLocks";
import { RootKeys } from "../secrets/custody";
import { httpSecretBroker } from "../secrets/httpBroker";
import { ProtectedSecrets } from "../secrets/protected";
import { openSecretHome } from "../secrets/recoveryHome";
import { SecretsSettings } from "../secrets/settings";
import { readStandbyHalf, readStandbyLock, StandbyLockKeeper } from "./lock";
import {
  makeHalf,
  makeLock,
  openKeyWith,
  readSealedSecrets,
  readStandbyLocks,
  SEALED_SECRETS_FILE,
  type SealedSecrets,
  STANDBY_LOCKS_FILE,
  sealKeyTo,
  writeSealedSecrets,
  writeStandbyLocks,
  writeTakenFile,
} from "./sealedSecrets";
import { StandbySecrets } from "./secrets";
import { STANDBY_WORDS } from "./words";

// Intent: piece 10 of INF-4207's approved plan (decision 10, "Secret values on
// a standby: yes, sealed, opened with that standby's own lock after the
// captain confirms on it"): each computer that keeps a copy receives the
// values sealed, opens them only with its own lock once the person confirmed
// there, a changed secret reaches it like any other change, and a first mate
// that starts there from the copy runs an approved use with no restore by
// hand. Native custody and the person's confirmation are stand-ins; the real
// owner, archive, sealing and record files run.
const TOKEN = "ya29.invented-standby-token";
const CHANGED = "ya29.invented-standby-token-changed";

type Computer = {
  id: string;
  /** Its own Secrets' custody, as the first mate there would use. */
  secretsCustody: DisposableCustody;
  /** Its own lock's custody, the work mode's and the first mate's alike. */
  lockCustody: DisposableCustody;
  confirms: number;
  confirmation: boolean;
  keeper: StandbyLockKeeper;
  /** Each `inf:standby:lock` the home asked of it. */
  asked: { request: string; ask: boolean; hybrid?: boolean; upgrade?: string }[];
};

function computer(id: string): Computer {
  const one: Computer = {
    id,
    secretsCustody: disposableCustody(),
    lockCustody: disposableCustody(),
    confirms: 0,
    confirmation: true,
    keeper: undefined as unknown as StandbyLockKeeper,
    asked: [],
  };
  one.keeper = new StandbyLockKeeper(
    {
      custody: one.lockCustody,
      authentication: {
        available: async () => true,
        confirm: async () => {
          one.confirms += 1;
          return one.confirmation;
        },
      },
    },
    () => {},
  );
  return one;
}

/** A first mate's Secrets on one computer, as Settings drives them, with a calendar broker that records what it sends. */
function home(custody: DisposableCustody, dir = scratchDir("standby-secrets-home-")) {
  const sent: string[] = [];
  const cards: { actions: { label: string; effect?: unknown }[] }[] = [];
  /** What hears Secrets change here, as the copies' sealing does in the app. */
  const hooks = { changed: () => {} };
  /** The person's answer to this computer's own confirmation, and each reason it asked. */
  const confirmation = { answer: true, reasons: [] as string[] };
  const settings = new SecretsSettings({
    open: (initialize) =>
      ProtectedSecrets.open({
        dir,
        custody,
        initialize,
        environment: () => ({}),
        authentication: {
          available: async () => true,
          confirm: async (reason) => {
            confirmation.reasons.push(reason);
            return confirmation.answer;
          },
        },
      }),
    raise: (card) => {
      cards.push(card);
    },
    withdraw: () => {},
    changed: () => hooks.changed(),
    taskTitle: () => "Plan the week",
  });
  settings.registerBroker(
    httpSecretBroker({
      id: "calendar",
      label: "Google Calendar",
      resolve: () => ({
        url: "https://www.googleapis.com/calendar/v3/calendars/primary/events",
        method: "GET",
        credentials: {
          token: {
            ref: "calendar",
            delivery: { kind: "header", name: "authorization", prefix: "Bearer " },
          },
        },
        operation: "Read planning calendar",
        read: true,
        result: "Calendar events to the integration owner",
      }),
      send: async (_url, init) => {
        sent.push(new Headers(init.headers).get("authorization") ?? "");
        return new Response(JSON.stringify({ items: [] }), {
          headers: { "content-type": "application/json" },
        });
      },
    }),
  );
  const put = async (value: string) => {
    const current = (await settings.view()).entries.find((entry) => entry.ref === "calendar");
    await settings.put({
      ref: "calendar",
      label: "Planning calendar",
      value,
      expectedVersion: current?.version ?? 0,
      expectedRevision: current?.revision ?? null,
      environment: "Personal",
    });
  };
  const use = async (id: string) => {
    const receipt = await settings.broker({
      id,
      reason: "Read my next planning meeting",
      broker: "calendar",
      input: { calendar: "primary" },
    });
    const effect = cards.at(-1)?.actions.find((a) => a.label === SECRETS_WORDS.once)?.effect as
      | { kind: string; op: string; arg?: string }
      | undefined;
    if (effect?.kind !== "host" || !effect.arg) throw new Error("No Allow once on the card.");
    await settings.decide(effect.arg);
    await settings.takeBrokerResult(receipt.request);
  };
  const choose = async (label: string) => {
    const action = cards
      .findLast((card) => card.actions.some((a) => a.label === label))
      ?.actions.find((a) => a.label === label);
    const effect = action?.effect as { kind: string; arg?: string } | undefined;
    if (effect?.kind !== "host" || !effect.arg) throw new Error(`No ${label} on a card.`);
    await settings.decide(effect.arg);
  };
  return { settings, sent, put, use, hooks, cards, choose, confirmation, dir };
}

/**
 * Secrets saved once by an older version, which keeps the rest of the record
 * and drops the list of locks it does not know (`Authority.standbyLocks`).
 */
async function savedByAnOlderVersion(custody: DisposableCustody, dir: string): Promise<void> {
  const opened = await openSecretHome(dir, custody);
  if (typeof opened === "string") throw new Error(opened);
  const keys = await RootKeys.open(opened.custody, { initialize: false, hasRecords: true });
  if (typeof keys === "string") throw new Error(keys);
  const record = await ProtectedAuthority.load(opened.dir, keys, opened.custody);
  if (typeof record === "string") throw new Error(record);
  const { standbyLocks: _dropped, ...older } = record.authority;
  expect(await record.save({ ...older, revision: older.revision + 1 })).toBe("stored");
  keys.destroy();
}

function standbySecrets(
  userData: string,
  settings: SecretsSettings,
  listed: Computer[],
  ownLock?: DisposableCustody,
  hybrid?: (deviceId: string) => boolean | undefined,
) {
  const byId = new Map(listed.map((each) => [each.id, each]));
  return new StandbySecrets({
    userData,
    secrets: settings,
    ownLock,
    speaks: () => true,
    ...(hybrid ? { hybrid } : {}),
    ask: (deviceId, _channel, args) => {
      const there = byId.get(deviceId);
      if (!there) throw new Error("out of reach");
      there.asked.push(...(args as Computer["asked"]));
      return there.keeper.answer(args);
    },
    listed: () => [...byId.keys()],
    changed: () => {},
    log: () => {},
    pollMs: 5,
  });
}

/** Until a computer's line says it keeps the secrets, as Settings reads it again. */
async function kept(standbys: StandbySecrets, deviceId: string): Promise<void> {
  while (standbys.state(deviceId) !== "kept") await new Promise((done) => setTimeout(done, 5));
}

/** The record as a copy holds it: every record root the stream carries, laid out the same. */
function copyRecord(from: string): string {
  const to = scratchDir("standby-secrets-copy-");
  for (const root of RECORD_ROOTS) {
    const source = join(from, ...root.split("/"));
    if (!existsSync(source)) continue;
    const target = join(to, ...root.split("/"));
    mkdirSync(join(target, ".."), { recursive: true });
    cpSync(source, target, { recursive: true });
  }
  return to;
}

/** A home with Secrets of its own that starts from the copy the old home sealed to it and to the laptop. */
async function startedWithOwn() {
  const mini = computer("mini");
  const laptop = computer("laptop");
  const oldHome = home(disposableCustody());
  const userData = scratchDir("standby-secrets-record-");
  await oldHome.put(TOKEN);
  const standbys = standbySecrets(userData, oldHome.settings, [mini, laptop]);
  await standbys.keep("mini");
  await kept(standbys, "mini");
  await standbys.keep("laptop");
  await kept(standbys, "laptop");
  standbys.dispose();

  const newHome = home(mini.secretsCustody);
  await newHome.put(CHANGED);
  const record = copyRecord(userData);
  const sealed = readSealedSecrets(record);
  const taken = standbySecrets(record, newHome.settings, [laptop], mini.lockCustody);
  newHome.hooks.changed = () => void taken.seal();
  await taken.adopt();
  return { mini, laptop, newHome, record, sealed, taken };
}

describe("Secrets on a computer that keeps a copy", () => {
  it("seals each change to the confirmed computer's lock alone, and a takeover there runs an approved use", async () => {
    const mini = computer("mini");
    const laptop = computer("laptop");
    const oldHome = home(disposableCustody());
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = standbySecrets(userData, oldHome.settings, [mini, laptop]);

    // Nothing is kept anywhere before the person confirms there.
    await standbys.seal();
    expect(readSealedSecrets(userData)).toBeUndefined();

    expect(await standbys.keep("mini")).toBe("asking");
    await kept(standbys, "mini");
    expect(mini.confirms).toBe(1);
    const first = readSealedSecrets(userData);
    expect(first?.keys.map((each) => each.device)).toEqual(["mini"]);
    expect(readStandbyLocks(userData).locks.map((each) => each.device)).toEqual(["mini"]);

    expect(laptop.confirms).toBe(0);
    expect(await readStandbyLock(laptop.lockCustody)).toBeUndefined();
    expect(standbys.state("laptop")).toBe("none");

    await oldHome.put(CHANGED);
    await standbys.seal();
    const changed = readSealedSecrets(userData);
    expect(changed?.archive).not.toBe(first?.archive);
    const held = await readStandbyLock(mini.lockCustody);
    if (!held || held === "unavailable") throw new Error("The mini kept no lock.");
    const key = changed && openKeyWith(held, changed);
    expect(key?.length).toBe(32);
    key?.fill(0);
    await standbys.seal();
    expect(readSealedSecrets(userData)?.at).toBe(changed?.at);
    standbys.dispose();

    const newRecord = copyRecord(userData);
    const newHome = home(mini.secretsCustody);
    const taken = standbySecrets(newRecord, newHome.settings, [laptop], mini.lockCustody);
    await taken.adopt();
    await newHome.use("after-takeover");
    expect(newHome.sent).toEqual([`Bearer ${CHANGED}`]);
    // Saved decisions start empty there, as after a restore.
    expect((await newHome.settings.view()).rules).toEqual([]);
    // It is the home now: its own lock left the list, and with no other lock nothing stays sealed.
    expect(readStandbyLocks(newRecord).locks).toEqual([]);
    expect(readSealedSecrets(newRecord)).toBeUndefined();
    taken.dispose();
  });

  it("a computer whose confirmation is refused keeps nothing", async () => {
    const mini = computer("mini");
    mini.confirmation = false;
    const oldHome = home(disposableCustody());
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = standbySecrets(userData, oldHome.settings, [mini]);
    expect(await standbys.keep("mini")).toBe("asking");
    while (standbys.state("mini") === "asking") await new Promise((done) => setTimeout(done, 5));
    expect(standbys.state("mini")).toBe("none");
    expect(await readStandbyLock(mini.lockCustody)).toBeUndefined();
    expect(readSealedSecrets(userData)).toBeUndefined();
    standbys.dispose();
  });

  it("a first mate that starts from a copy with Secrets of its own keeps both and asks on one card which to use", async () => {
    const { newHome, record, sealed, taken } = await startedWithOwn();
    expect(newHome.cards.at(-1)?.actions.map((action) => action.label)).toEqual([
      STANDBY_WORDS.whichCopy,
      STANDBY_WORDS.whichOwn,
    ]);
    await newHome.use("own-value");
    expect(newHome.sent).toEqual([`Bearer ${CHANGED}`]);
    await newHome.put(`${CHANGED}-again`);
    await taken.seal();
    await taken.sweep();
    expect(readSealedSecrets(record)).toEqual(sealed);
    taken.dispose();
  });

  it("choosing the copy's Secrets asks this computer's confirmation, and a refusal keeps both sets", async () => {
    const { newHome, record, sealed, taken } = await startedWithOwn();
    const asked = newHome.confirmation.reasons.length;
    newHome.confirmation.answer = false;
    await newHome.choose(STANDBY_WORDS.whichCopy);
    expect(newHome.confirmation.reasons.length).toBe(asked + 1);
    newHome.confirmation.answer = true;
    await newHome.use("own-value");
    expect(newHome.sent).toEqual([`Bearer ${CHANGED}`]);
    expect(readSealedSecrets(record)).toEqual(sealed);
    taken.dispose();
  });

  it("choosing the copy's Secrets takes them here and seals them for the other copies", async () => {
    const { newHome, record, sealed, taken } = await startedWithOwn();
    const asked = newHome.confirmation.reasons.length;
    await newHome.choose(STANDBY_WORDS.whichCopy);
    expect(newHome.confirmation.reasons.length).toBe(asked + 1);
    await taken.seal();
    await newHome.use("copy-value");
    expect(newHome.sent).toEqual([`Bearer ${TOKEN}`]);
    expect(readSealedSecrets(record)?.source).not.toBe(sealed?.source);
    expect(readSealedSecrets(record)?.keys.map((each) => each.device)).toEqual(["laptop"]);
    taken.dispose();
  });

  it("keeping this computer's Secrets seals them only to the locks its own Secrets hold, and a later start does not ask again", async () => {
    const { mini, laptop, newHome, record, sealed, taken } = await startedWithOwn();
    await newHome.choose(STANDBY_WORDS.whichOwn);
    await taken.seal();
    await newHome.use("own-value");
    expect(newHome.sent).toEqual([`Bearer ${CHANGED}`]);
    // Only the earlier home confirmed the laptop: it keeps no Secrets until Keep Secrets there again.
    expect(await newHome.settings.standbyLocks()).toEqual([]);
    expect(readSealedSecrets(record)).toBeUndefined();
    expect(taken.state("laptop")).toBe("none");
    taken.dispose();

    // The app stopped before that sealing reached the copy: the next start knows the choice.
    if (sealed) writeSealedSecrets(record, sealed);
    const asked = newHome.cards.length;
    const next = standbySecrets(record, newHome.settings, [laptop], mini.lockCustody);
    await next.adopt();
    expect(newHome.cards.length).toBe(asked);
    expect(readSealedSecrets(record)).toBeUndefined();
    next.dispose();
  });

  it("keeping this computer's Secrets while its lock's store is locked finishes at the next change once it opens", async () => {
    const { mini, newHome, record, sealed, taken } = await startedWithOwn();
    mini.lockCustody.state = "locked";
    await newHome.choose(STANDBY_WORDS.whichOwn);
    await taken.seal();
    expect(readSealedSecrets(record)).toEqual(sealed);
    mini.lockCustody.state = "open";
    await taken.seal();
    expect(readSealedSecrets(record)).toBeUndefined();
    expect(await newHome.settings.standbyLocks()).toEqual([]);
    await newHome.use("own-value");
    expect(newHome.sent).toEqual([`Bearer ${CHANGED}`]);
    taken.dispose();
  });

  it("a start whose own lock's store is locked leaves the copy's values sealed, and takes them at the next change once it opens", async () => {
    const mini = computer("mini");
    const laptop = computer("laptop");
    const oldHome = home(disposableCustody());
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = standbySecrets(userData, oldHome.settings, [mini, laptop]);
    await standbys.keep("mini");
    await kept(standbys, "mini");
    await standbys.keep("laptop");
    await kept(standbys, "laptop");
    standbys.dispose();

    const record = copyRecord(userData);
    const sealed = readSealedSecrets(record);
    const newHome = home(mini.secretsCustody);
    mini.lockCustody.state = "locked";
    const taken = standbySecrets(record, newHome.settings, [laptop], mini.lockCustody);
    newHome.hooks.changed = () => void taken.seal();
    await taken.adopt();
    await taken.sweep();
    await taken.seal();
    expect(readSealedSecrets(record)).toEqual(sealed);

    mini.lockCustody.state = "open";
    await taken.seal();
    await newHome.use("after-retry");
    expect(newHome.sent).toEqual([`Bearer ${TOKEN}`]);
    expect(readSealedSecrets(record)?.source).not.toBe(sealed?.source);
    expect(readSealedSecrets(record)?.keys.map((each) => each.device)).toEqual(["laptop"]);
    taken.dispose();
  });

  it("a taking that fails tries once, not again for the change it announced itself", async () => {
    const mini = computer("mini");
    const laptop = computer("laptop");
    const oldHome = home(disposableCustody());
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = standbySecrets(userData, oldHome.settings, [mini, laptop]);
    await standbys.keep("mini");
    await kept(standbys, "mini");
    await standbys.keep("laptop");
    await kept(standbys, "laptop");
    standbys.dispose();

    const record = copyRecord(userData);
    const sealed = readSealedSecrets(record);
    const newHome = home(mini.secretsCustody);
    // A use is under way here: the taking answers busy and, as Settings does, announces a change.
    let tries = 0;
    const taken = new StandbySecrets({
      userData: record,
      secrets: {
        sealedState: () => newHome.settings.sealedState(),
        sealForStandbys: (seal) => newHome.settings.sealForStandbys(seal),
        standbyLocks: () => newHome.settings.standbyLocks(),
        trustStandbyLocks: (file) => newHome.settings.trustStandbyLocks(file),
        saveStandbyLocks: (locks) => newHome.settings.saveStandbyLocks(locks),
        adoptStandby: async () => {
          tries += 1;
          newHome.hooks.changed();
          return "busy";
        },
        offer: (...args) => newHome.settings.offer(...args),
      },
      ownLock: mini.lockCustody,
      speaks: () => true,
      ask: (_deviceId, _channel, args) => laptop.keeper.answer(args),
      listed: () => ["laptop"],
      changed: () => {},
      log: () => {},
    });
    newHome.hooks.changed = () => void taken.seal();
    await taken.adopt();
    // The seal the taking's own change asked for runs before this sweep, and tries nothing again.
    await taken.sweep();
    expect(tries).toBe(1);
    // A change from outside the taking tries once more.
    await taken.seal();
    expect(tries).toBe(2);
    expect(readSealedSecrets(record)).toEqual(sealed);
    taken.dispose();
  });

  it("a home that took the copy's values but stopped before sealing again seals them at its next start", async () => {
    const mini = computer("mini");
    const laptop = computer("laptop");
    const oldHome = home(disposableCustody());
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = standbySecrets(userData, oldHome.settings, [mini, laptop]);
    await standbys.keep("mini");
    await kept(standbys, "mini");
    await standbys.keep("laptop");
    await kept(standbys, "laptop");
    standbys.dispose();

    const record = copyRecord(userData);
    const sealed = readSealedSecrets(record);
    const locks = readStandbyLocks(record);
    const newHome = home(mini.secretsCustody);
    const first = standbySecrets(record, newHome.settings, [laptop], mini.lockCustody);
    await first.adopt();
    first.dispose();
    // The app stopped before its sealing reached the file: the record still names the old home.
    writeSealedSecrets(record, sealed ?? null);
    writeStandbyLocks(record, locks);

    const next = standbySecrets(record, newHome.settings, [laptop], mini.lockCustody);
    await next.adopt();
    // It does not take them again, and seals its own for the laptop alone.
    const now = readSealedSecrets(record);
    expect(now?.source).not.toBe(sealed?.source);
    expect(now?.keys.map((each) => each.device)).toEqual(["laptop"]);
    await newHome.use("after-restart");
    expect(newHome.sent).toEqual([`Bearer ${TOKEN}`]);
    next.dispose();
  });

  it("a home that took one sealed file never takes a later one from the same home as already its own", async () => {
    const mini = computer("mini");
    const laptop = computer("laptop");
    const miniHome = home(mini.secretsCustody);
    const miniRecord = scratchDir("standby-secrets-record-");
    await miniHome.put(TOKEN);
    const sealing = standbySecrets(miniRecord, miniHome.settings, [laptop]);
    await sealing.keep("laptop");
    await kept(sealing, "laptop");

    const laptopRecord = copyRecord(miniRecord);
    const laptopHome = home(laptop.secretsCustody);
    const first = standbySecrets(laptopRecord, laptopHome.settings, [], laptop.lockCustody);
    await first.adopt();
    first.dispose();

    // The first mate moves back to the mini, whose own Secrets stayed there, and it
    // seals newer values to the laptop, which the laptop's copy takes as it stands.
    await miniHome.put(CHANGED);
    await sealing.seal();
    const newer = readSealedSecrets(miniRecord);
    sealing.dispose();
    for (const file of [SEALED_SECRETS_FILE, STANDBY_LOCKS_FILE])
      cpSync(join(miniRecord, file), join(laptopRecord, file));

    // The laptop takes over again: the newer file is not one it took, so it seals nothing over it.
    const again = standbySecrets(laptopRecord, laptopHome.settings, [], laptop.lockCustody);
    await again.adopt();
    await again.seal();
    expect(readSealedSecrets(laptopRecord)).toEqual(newer);
    again.dispose();
  });

  it("a computer whose lock is listed reads kept only once the values are sealed to it", async () => {
    const mini = computer("mini");
    const oldHome = home(disposableCustody());
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = new StandbySecrets({
      userData,
      secrets: {
        sealedState: () => oldHome.settings.sealedState(),
        sealForStandbys: async () => "unavailable",
        standbyLocks: () => oldHome.settings.standbyLocks(),
        trustStandbyLocks: (file) => oldHome.settings.trustStandbyLocks(file),
        saveStandbyLocks: (locks) => oldHome.settings.saveStandbyLocks(locks),
        adoptStandby: (files) => oldHome.settings.adoptStandby(files),
        offer: (...args) => oldHome.settings.offer(...args),
      },
      ownLock: undefined,
      speaks: () => true,
      ask: (_deviceId, _channel, args) => mini.keeper.answer(args),
      listed: () => ["mini"],
      changed: () => {},
      log: () => {},
      pollMs: 5,
    });
    await standbys.keep("mini");
    while (standbys.state("mini") === "asking") await new Promise((done) => setTimeout(done, 5));
    expect(readStandbyLocks(userData).locks.map((each) => each.device)).toEqual(["mini"]);
    expect(standbys.state("mini")).toBe("none");
    standbys.dispose();
  });
});

/** Until `done` holds, as a home's line or file changes after an order it did not wait for. */
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await done())) await new Promise((next) => setTimeout(next, 5));
}

/** A computer's two keychain items, as a takeover there would read them. */
async function halvesOf(one: Computer) {
  const held = await readStandbyLock(one.lockCustody);
  const half = await readStandbyHalf(one.lockCustody);
  if (!held || held === "unavailable") throw new Error(`${one.id} kept no lock.`);
  return { held, half: half && half !== "unavailable" ? half : undefined };
}

// Intent: INF-8542's approved plan, "Plan the hybrid seal for existing and new
// users": a new Keep Secrets asks the same one confirmation and seals hybrid
// from the first seal; an existing copy switches with no prompt, its
// confirmed lock never rewritten; a copy that does not list the change, or no
// longer does, is sealed X25519; a locked store is asked again on the next
// connection. Custody and confirmation are stand-ins; the real owner,
// archive, sealing, orders and record files run.
describe("the post-quantum half of a copy's lock", () => {
  it("a new Keep Secrets asks one confirmation and seals that copy's entry hybrid, which a takeover there opens", async () => {
    const mini = computer("mini");
    const oldHome = home(disposableCustody());
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = standbySecrets(userData, oldHome.settings, [mini], undefined, () => true);
    await standbys.keep("mini");
    await kept(standbys, "mini");
    expect(mini.confirms).toBe(1);
    const { held, half } = await halvesOf(mini);
    expect(readStandbyLocks(userData).locks[0]?.pq).toBe(half?.publicKey);
    const file = readSealedSecrets(userData);
    if (!file || !half) throw new Error("Nothing was sealed hybrid.");
    expect(file.keys[0]?.kem).toEqual(expect.any(String));
    expect(openKeyWith(held, file)).toBeUndefined();
    standbys.dispose();

    const newHome = home(mini.secretsCustody);
    const taken = standbySecrets(copyRecord(userData), newHome.settings, [], mini.lockCustody);
    await taken.adopt();
    await newHome.use("after-takeover");
    expect(newHome.sent).toEqual([`Bearer ${TOKEN}`]);
    taken.dispose();
  });

  /** A copy kept as a version from before kept it: X25519 alone, confirmed once. */
  async function keptBefore(hybrid: { now: boolean | undefined }) {
    const mini = computer("mini");
    const oldHome = home(disposableCustody());
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = standbySecrets(userData, oldHome.settings, [mini], undefined, () =>
      hybrid.now === undefined ? undefined : hybrid.now,
    );
    await standbys.keep("mini");
    await kept(standbys, "mini");
    const root = mini.lockCustody.slots.get("root");
    return { mini, oldHome, userData, standbys, root: root && Buffer.from(root) };
  }

  it("an existing copy that lists the change gives its half with no prompt, its lock untouched, and the file is sealed again hybrid", async () => {
    const hybrid = { now: false as boolean | undefined };
    const { mini, oldHome, userData, standbys, root } = await keptBefore(hybrid);
    const before = readSealedSecrets(userData);
    expect(before?.keys[0]?.kem).toBeUndefined();
    expect(mini.lockCustody.writes).toEqual(["root"]);

    // The copy updates, and the home hears it on its next connection.
    hybrid.now = true;
    await standbys.sweep();
    await until(() => readSealedSecrets(userData)?.keys[0]?.kem !== undefined);
    expect(mini.confirms).toBe(1);
    expect(mini.asked.at(-1)).toMatchObject({
      ask: false,
      upgrade: readStandbyLocks(userData).locks[0]?.key,
    });
    expect(mini.lockCustody.writes).toEqual(["root", "post-quantum"]);
    expect(mini.lockCustody.slots.get("root")?.equals(root ?? Buffer.alloc(0))).toBe(true);
    const after = readSealedSecrets(userData);
    expect(after?.made).not.toBe(before?.made);
    const { held, half } = await halvesOf(mini);
    const key = after && openKeyWith(held, after, half);
    expect(key?.length).toBe(32);
    key?.fill(0);
    // Asked once for this connection.
    const asked = mini.asked.length;
    await standbys.sweep();
    expect(mini.asked.length).toBe(asked);
    standbys.dispose();

    const newHome = home(mini.secretsCustody);
    const taken = standbySecrets(copyRecord(userData), newHome.settings, [], mini.lockCustody);
    await taken.adopt();
    await newHome.use("after-upgrade");
    expect(newHome.sent).toEqual([`Bearer ${TOKEN}`]);
    expect(oldHome.sent).toEqual([]);
    taken.dispose();
  });

  it("answers no half and writes nothing for an upgrade naming a lock the person did not confirm there", async () => {
    const mini = computer("mini");
    await mini.lockCustody.write("root", Buffer.from(JSON.stringify(makeLock())));
    const answer = await mini.keeper.answer([
      { request: randomUUID(), ask: false, upgrade: makeLock().publicKey },
    ]);
    expect(answer).toEqual({ state: "none", key: null });
    expect(mini.lockCustody.writes).toEqual(["root"]);
    expect(mini.confirms).toBe(0);
  });

  it("takes no half from an upgrade answer naming a lock other than the one the person confirmed", async () => {
    const hybrid = { now: false as boolean | undefined };
    const { mini, userData, standbys } = await keptBefore(hybrid);
    const confirmed = readStandbyLocks(userData).locks[0]?.key;
    // A copy answering from a lock the person never confirmed to this home.
    const other = makeLock().publicKey;
    const half = makeHalf()?.publicKey;
    mini.keeper.answer = async () => ({ state: "kept", key: other, pq: half });
    hybrid.now = true;
    await standbys.sweep();
    await until(() => mini.asked.some((each) => each.upgrade === confirmed));
    await standbys.seal();
    expect(readStandbyLocks(userData).locks).toEqual([
      expect.objectContaining({ device: "mini", key: confirmed }),
    ]);
    expect(readStandbyLocks(userData).locks[0]?.pq).toBeUndefined();
    expect(readSealedSecrets(userData)?.keys[0]?.kem).toBeUndefined();
    standbys.dispose();
  });

  it("asks nothing of a copy that does not list the change, whose entry stays X25519", async () => {
    const hybrid = { now: false as boolean | undefined };
    const { mini, userData, standbys } = await keptBefore(hybrid);
    await standbys.sweep();
    await standbys.seal();
    expect(mini.asked.every((each) => !each.upgrade && !each.hybrid)).toBe(true);
    expect(readStandbyLocks(userData).locks[0]?.pq).toBeUndefined();
    expect(readSealedSecrets(userData)?.keys[0]?.kem).toBeUndefined();
    standbys.dispose();
  });

  it("a copy that no longer lists the change is sealed X25519 again on its next connection, and keeps its half while away", async () => {
    const hybrid = { now: true as boolean | undefined };
    const { mini, userData, standbys } = await keptBefore(hybrid);
    expect(readSealedSecrets(userData)?.keys[0]?.kem).toEqual(expect.any(String));

    hybrid.now = undefined;
    await standbys.sweep();
    expect(readStandbyLocks(userData).locks[0]?.pq).toEqual(expect.any(String));

    // It comes back downgraded.
    hybrid.now = false;
    await standbys.sweep();
    expect(readStandbyLocks(userData).locks[0]?.pq).toBeUndefined();
    const file = readSealedSecrets(userData);
    expect(file?.keys[0]?.kem).toBeUndefined();
    const { held } = await halvesOf(mini);
    const key = file && openKeyWith(held, file);
    expect(key?.length).toBe(32);
    key?.fill(0);
    standbys.dispose();
  });

  it("leaves the copies' lock file alone on a sweep that changes nothing, once a lock carries its half", async () => {
    const { userData, standbys } = await keptBefore({ now: true });
    expect(readStandbyLocks(userData).locks[0]?.pq).toEqual(expect.any(String));
    const path = join(userData, STANDBY_LOCKS_FILE);
    // Spaced out as this app never writes it, so any rewrite shows.
    const spaced = JSON.stringify(JSON.parse(readFileSync(path, "utf8")), null, 2);
    writeFileSync(path, spaced);
    await standbys.sweep();
    expect(readFileSync(path, "utf8")).toBe(spaced);
    standbys.dispose();
  });

  it("a copy whose store is locked gives no half, and is asked again on its next connection", async () => {
    const hybrid = { now: false as boolean | undefined };
    const { mini, userData, standbys } = await keptBefore(hybrid);
    const before = readSealedSecrets(userData);
    mini.lockCustody.state = "locked";
    hybrid.now = true;
    await standbys.sweep();
    await until(() => mini.asked.some((each) => each.upgrade));
    await standbys.seal();
    expect(readSealedSecrets(userData)).toEqual(before);
    mini.lockCustody.state = "open";
    // Still the same connection: not asked again.
    await standbys.sweep();
    expect(mini.asked.filter((each) => each.upgrade)).toHaveLength(1);

    hybrid.now = undefined;
    await standbys.sweep();
    hybrid.now = true;
    await standbys.sweep();
    await until(() => readSealedSecrets(userData)?.keys[0]?.kem !== undefined);
    expect(mini.confirms).toBe(1);
    expect(mini.lockCustody.writes).toEqual(["root", "post-quantum"]);
    standbys.dispose();
  });
});

// Intent: INF-7303, the captain's choice "Protect the list: no new prompts,
// but one way in stays": the home seals Secrets for copies only to locks the
// captain confirmed, kept in Secrets' own protected record, so a program that
// writes the data folder can neither add a lock nor swap one; locks kept
// before the update are trusted once.
describe("which locks the copies' Secrets are sealed to", () => {
  /** A lock a program running as the captain made, with its private half in hand. */
  function planted(userData: string, device: string) {
    const lock = makeLock();
    const locks = readStandbyLocks(userData).locks.filter((each) => each.device !== device);
    writeStandbyLocks(userData, { locks: [...locks, { device, key: lock.publicKey, at: 1 }] });
    return lock;
  }

  it("never seals to a lock written into the record's file, whether added or swapped for a confirmed one", async () => {
    const mini = computer("mini");
    const laptop = computer("laptop");
    const oldHome = home(disposableCustody());
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = standbySecrets(userData, oldHome.settings, [mini, laptop]);
    await standbys.keep("mini");
    await kept(standbys, "mini");
    const confirmed = readStandbyLocks(userData).locks;

    const swapped = planted(userData, "mini");
    const added = planted(userData, "laptop");
    await oldHome.put(CHANGED);
    await standbys.seal();
    await standbys.sweep();

    const sealed = readSealedSecrets(userData);
    if (!sealed) throw new Error("Nothing was sealed for the copies.");
    expect(sealed.keys.map(({ device, key }) => ({ device, key }))).toEqual(
      confirmed.map(({ device, key }) => ({ device, key })),
    );
    expect(openKeyWith(swapped, sealed)).toBeUndefined();
    expect(openKeyWith(added, sealed)).toBeUndefined();
    const held = await readStandbyLock(mini.lockCustody);
    if (!held || held === "unavailable") throw new Error("The mini kept no lock.");
    const key = openKeyWith(held, sealed);
    expect(key?.length).toBe(32);
    key?.fill(0);
    // The record's file says again what Secrets hold.
    expect(readStandbyLocks(userData).locks).toEqual(confirmed);
    expect(standbys.state("laptop")).toBe("none");
    standbys.dispose();
  });

  it("a takeover seals again to the locks the earlier home's Secrets held, not to the record's file", async () => {
    const mini = computer("mini");
    const laptop = computer("laptop");
    const oldHome = home(disposableCustody());
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = standbySecrets(userData, oldHome.settings, [mini, laptop]);
    await standbys.keep("mini");
    await kept(standbys, "mini");
    await standbys.keep("laptop");
    await kept(standbys, "laptop");
    const laptopKey = readStandbyLocks(userData).locks.find((each) => each.device === "laptop");
    standbys.dispose();

    const record = copyRecord(userData);
    const swapped = planted(record, "laptop");
    const added = planted(record, "studio");
    const newHome = home(mini.secretsCustody);
    const taken = standbySecrets(record, newHome.settings, [laptop], mini.lockCustody);
    await taken.adopt();
    await newHome.use("after-takeover");
    expect(newHome.sent).toEqual([`Bearer ${TOKEN}`]);

    const sealed = readSealedSecrets(record);
    if (!sealed) throw new Error("The new home sealed nothing for the laptop.");
    expect(sealed.keys.map(({ device, key }) => ({ device, key }))).toEqual([
      { device: "laptop", key: laptopKey?.key },
    ]);
    expect(openKeyWith(swapped, sealed)).toBeUndefined();
    expect(openKeyWith(added, sealed)).toBeUndefined();
    expect(await newHome.settings.standbyLocks()).toEqual([laptopKey]);
    taken.dispose();
  });

  it("trusts the locks kept before the update once, and a later change to the file seals to nothing new", async () => {
    const mini = computer("mini");
    const custody = disposableCustody();
    const oldHome = home(custody);
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const before = standbySecrets(userData, oldHome.settings, [mini]);
    await before.keep("mini");
    await kept(before, "mini");
    before.dispose();
    const confirmed = readStandbyLocks(userData).locks;

    // Every record from before the update holds no list, and no version from
    // before it made the marks.
    await savedByAnOlderVersion(custody, oldHome.dir);
    custody.slots.delete("standby-locks-head");

    const after = home(custody, oldHome.dir);
    expect(await after.settings.standbyLocks()).toBe("unset");
    expect(await after.settings.sealForStandbys(() => "sealed")).toBe("unavailable");
    const updated = standbySecrets(userData, after.settings, [mini]);
    await after.put(CHANGED);
    await updated.seal();
    expect(await after.settings.standbyLocks()).toEqual(confirmed);
    expect(readSealedSecrets(userData)?.keys.map((each) => each.key)).toEqual(
      confirmed.map((each) => each.key),
    );

    const swapped = planted(userData, "mini");
    await updated.seal();
    const sealed = readSealedSecrets(userData);
    if (!sealed) throw new Error("Nothing was sealed for the copies.");
    expect(openKeyWith(swapped, sealed)).toBeUndefined();
    expect(sealed.keys.map((each) => each.key)).toEqual(confirmed.map((each) => each.key));
    updated.dispose();
  });

  // Intent, for the next five: INF-23208, "after an older version of
  // Infinitary saves the Secrets authority record and drops the confirmed list
  // of locks, the next seal on a newer version does not trust the plain file
  // in the data folder again without the person confirming it".
  it("after an older version saved the record, seals only to the locks confirmed before it, and a changed one is confirmed again", async () => {
    const [mini, laptop, studio] = [computer("mini"), computer("laptop"), computer("studio")];
    const custody = disposableCustody();
    const before = home(custody);
    const userData = scratchDir("standby-secrets-record-");
    await before.put(TOKEN);
    const first = standbySecrets(userData, before.settings, [mini, laptop, studio]);
    await first.keep("mini");
    await kept(first, "mini");
    await first.keep("laptop");
    await kept(first, "laptop");
    first.dispose();
    const laptopLock = readStandbyLocks(userData).locks.find((each) => each.device === "laptop");

    await savedByAnOlderVersion(custody, before.dir);
    const swapped = planted(userData, "mini");
    const added = planted(userData, "studio");
    const after = home(custody, before.dir);
    const updated = standbySecrets(userData, after.settings, [mini, laptop, studio]);
    await after.put(CHANGED);
    await updated.seal();

    const sealed = readSealedSecrets(userData);
    if (!sealed) throw new Error("Nothing was sealed for the copies.");
    expect(sealed.keys.map(({ device, key }) => ({ device, key }))).toEqual([
      { device: "laptop", key: laptopLock?.key },
    ]);
    expect(openKeyWith(swapped, sealed)).toBeUndefined();
    expect(openKeyWith(added, sealed)).toBeUndefined();
    expect(readStandbyLocks(userData).locks).toEqual([laptopLock]);
    expect(laptop.confirms).toBe(1);

    expect(updated.state("mini")).toBe("none");
    await updated.keep("mini");
    await kept(updated, "mini");
    expect(mini.confirms).toBe(2);
    updated.dispose();
  });

  it("a home that confirmed no copy takes none from the file after an older version saved the record", async () => {
    const mini = computer("mini");
    const custody = disposableCustody();
    const before = home(custody);
    const userData = scratchDir("standby-secrets-record-");
    await before.put(TOKEN);
    const first = standbySecrets(userData, before.settings, [mini]);
    await first.seal();
    first.dispose();

    await savedByAnOlderVersion(custody, before.dir);
    planted(userData, "mini");
    const after = home(custody, before.dir);
    const updated = standbySecrets(userData, after.settings, [mini]);
    await updated.seal();
    expect(readSealedSecrets(userData)).toBeUndefined();
    expect(await after.settings.standbyLocks()).toEqual([]);
    updated.dispose();
  });

  it("a confirmed lock stays with no new confirmation when an older version dropped its half or a program swapped it", async () => {
    const mini = computer("mini");
    const custody = disposableCustody();
    const userData = scratchDir("standby-secrets-record-");
    let now = home(custody);
    await now.put(TOKEN);
    const first = standbySecrets(userData, now.settings, [mini], undefined, () => true);
    await first.keep("mini");
    await kept(first, "mini");
    first.dispose();
    const [lock] = readStandbyLocks(userData).locks;
    const swapped = makeHalf()?.publicKey;
    if (!lock?.pq || !swapped) throw new Error("The mini kept no half.");
    const { pq: _half, ...bare } = lock;

    for (const [written, trusted] of [
      [lock, lock],
      [bare, bare],
      [{ ...bare, pq: swapped }, bare],
    ] as const) {
      await savedByAnOlderVersion(custody, now.dir);
      writeStandbyLocks(userData, { locks: [written] });
      now = home(custody, now.dir);
      const updated = standbySecrets(userData, now.settings, [mini], undefined, () => true);
      await updated.seal();
      expect(await now.settings.standbyLocks()).toEqual([trusted]);
      await updated.sweep();
      await until(() => readStandbyLocks(userData).locks[0]?.pq === lock.pq);
      updated.dispose();
    }
    expect(mini.confirms).toBe(1);
  });

  it("trusts and saves no lock while the keychain refuses the marks, and seals again once it answers", async () => {
    const [mini, laptop] = [computer("mini"), computer("laptop")];
    const custody = disposableCustody();
    const { read, write } = custody;
    let refused: "reads" | "writes" | undefined;
    custody.read = async (slot) =>
      refused === "reads" && slot === "standby-locks-head" ? { kind: "locked" } : read(slot);
    custody.write = async (slot, bytes) =>
      refused === "writes" && slot === "standby-locks-head" ? "locked" : write(slot, bytes);
    const before = home(custody);
    const userData = scratchDir("standby-secrets-record-");
    await before.put(TOKEN);
    const first = standbySecrets(userData, before.settings, [mini, laptop]);
    await first.keep("mini");
    await kept(first, "mini");
    const confirmed = readStandbyLocks(userData).locks;
    refused = "writes";
    await first.keep("laptop");
    await until(() => first.state("laptop") !== "asking");
    expect(await before.settings.standbyLocks()).toEqual(confirmed);
    first.dispose();

    refused = "reads";
    await savedByAnOlderVersion(custody, before.dir);
    const sealed = readSealedSecrets(userData);
    planted(userData, "laptop");
    const after = home(custody, before.dir);
    const updated = standbySecrets(userData, after.settings, [mini, laptop]);
    await after.put(CHANGED);
    await updated.seal();
    expect(await after.settings.standbyLocks()).toBe("unset");
    expect(readSealedSecrets(userData)).toEqual(sealed);

    refused = undefined;
    await updated.seal();
    expect(await after.settings.standbyLocks()).toEqual(confirmed);
    expect(readSealedSecrets(userData)?.keys.map((each) => each.device)).toEqual(["mini"]);
    updated.dispose();
  });

  it("marks the most locks a home keeps, each with a half, within what one Windows credential holds", async () => {
    const custody = disposableCustody();
    const { put, settings } = home(custody);
    await put(TOKEN);
    const { publicKey: key } = makeLock();
    const pq = makeHalf()?.publicKey;
    if (!pq) throw new Error("No half was made.");
    const locks = Array.from({ length: 64 }, (_, at) => ({
      device: `computer-${at}`,
      key,
      pq,
      at,
    }));
    expect(await settings.saveStandbyLocks(locks)).toBe(true);
    // CRED_MAX_CREDENTIAL_BLOB_SIZE, 5 * 512 bytes.
    expect(custody.slots.get("standby-locks-head")?.length).toBeLessThanOrEqual(2560);
  });

  it("a forged file and taken marker on a first mate started from a copy add no lock to its list", async () => {
    const { mini, laptop, newHome, record, taken } = await startedWithOwn();
    await newHome.choose(STANDBY_WORDS.whichOwn);
    await taken.seal();
    taken.dispose();
    // This computer's own Secrets confirm the laptop themselves.
    const again = standbySecrets(record, newHome.settings, [laptop], mini.lockCustody);
    await again.keep("laptop");
    await kept(again, "laptop");
    again.dispose();
    const confirmed = await newHome.settings.standbyLocks();
    expect(Array.isArray(confirmed) && confirmed.map((each) => each.device)).toEqual(["laptop"]);

    // A program that writes the data folder seals a file of its own to this
    // computer's public lock, naming its own lock, and marks it taken.
    const own = await readStandbyLock(mini.lockCustody);
    if (!own || own === "unavailable") throw new Error("The mini kept no lock.");
    const mallory = makeLock();
    const elsewhere = home(disposableCustody());
    await elsewhere.put("ya29.invented-forged-token");
    const forged = await elsewhere.settings.sealForStandbys(
      (files, source): SealedSecrets => ({
        format: 1,
        source,
        made: "f".repeat(64),
        at: 1,
        archive: files.archive.toString("base64"),
        keys: [sealKeyTo({ device: "mini", key: own.publicKey }, files.archive, files.key)],
        locks: sealLocks(files, [{ device: "studio", key: mallory.publicKey, at: 1 }]),
      }),
    );
    if (forged === "unavailable") throw new Error("Nothing was forged.");
    writeSealedSecrets(record, forged);
    writeTakenFile(record, forged);

    const next = standbySecrets(record, newHome.settings, [laptop], mini.lockCustody);
    await next.adopt();
    await newHome.put(`${CHANGED}-again`);
    await next.seal();
    const locks = await newHome.settings.standbyLocks();
    expect(Array.isArray(locks) && locks.map((each) => each.device)).toEqual(["laptop"]);
    const sealed = readSealedSecrets(record);
    if (!sealed) throw new Error("Nothing was sealed for the copies.");
    expect(sealed.keys.map((each) => each.device)).toEqual(["laptop"]);
    expect(openKeyWith(mallory, sealed)).toBeUndefined();
    next.dispose();
  });

  it("a lock save the keychain may have half written retires the owner and asks for a restart", async () => {
    const mini = computer("mini");
    const laptop = computer("laptop");
    const custody = disposableCustody();
    const oldHome = home(custody);
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const standbys = standbySecrets(userData, oldHome.settings, [mini, laptop]);
    await standbys.keep("mini");
    await kept(standbys, "mini");
    const write = custody.write;
    custody.write = async (slot, bytes) => {
      if (slot === "authority-head") throw new Error("the keychain did not answer");
      return write(slot, bytes);
    };
    await standbys.keep("laptop");
    await until(() => standbys.state("laptop") !== "asking");
    expect(standbys.state("laptop")).toBe("none");
    expect((await oldHome.settings.view()).restart).toBe(true);
    standbys.dispose();
  });

  it("a computer that leaves the list while its home cannot save gets no value sealed after", async () => {
    const mini = computer("mini");
    const laptop = computer("laptop");
    const custody = disposableCustody();
    const oldHome = home(custody);
    const userData = scratchDir("standby-secrets-record-");
    await oldHome.put(TOKEN);
    const listed = ["mini", "laptop"];
    const byId = new Map([mini, laptop].map((each) => [each.id, each]));
    const standbys = new StandbySecrets({
      userData,
      secrets: oldHome.settings,
      ownLock: undefined,
      speaks: () => true,
      ask: (deviceId, _channel, args) => {
        const there = byId.get(deviceId);
        if (!there) throw new Error("out of reach");
        return there.keeper.answer(args);
      },
      listed: () => [...listed],
      changed: () => {},
      log: () => {},
      pollMs: 5,
    });
    await standbys.keep("mini");
    await kept(standbys, "mini");
    await standbys.keep("laptop");
    await kept(standbys, "laptop");

    custody.state = "locked";
    listed.splice(listed.indexOf("laptop"), 1);
    await standbys.sweep();
    custody.state = "open";
    await oldHome.put(CHANGED);
    await standbys.seal();
    const sealed = readSealedSecrets(userData);
    if (!sealed) throw new Error("Nothing was sealed for the copies.");
    expect(sealed.keys.map((each) => each.device)).toEqual(["mini"]);
    const locks = await oldHome.settings.standbyLocks();
    expect(Array.isArray(locks) && locks.map((each) => each.device)).toEqual(["mini"]);
    standbys.dispose();
  });

  // Formal verification, bounded check. The rule: Secrets for the copies are
  // sealed only to the locks each computer confirmed itself, whatever a
  // program running as the captain writes to the data folder, however often
  // the first mate starts again, and however often an older version saves
  // Secrets in between. A confirmed lock leaves only where the file's own
  // entry for it was swapped or emptied by the first seal after such a save.
  // The home is one a takeover reached, with Secrets and a lock of its own.
  // Bound: every sequence of up to three steps from six (259 sequences), each
  // followed by a value change and a seal, run one after another on that home
  // from a confirmed laptop.
  it("seals only to confirmed locks after every sequence of up to three writes to the data folder, starts and saves by an older version", async () => {
    const started = await startedWithOwn();
    const { mini, laptop, record, taken } = started;
    let { newHome } = started;
    await newHome.choose(STANDBY_WORDS.whichOwn);
    await taken.seal();
    taken.dispose();
    let standbys = standbySecrets(record, newHome.settings, [laptop], mini.lockCustody);
    await standbys.keep("laptop");
    await kept(standbys, "laptop");
    const own = await readStandbyLock(mini.lockCustody);
    const laptopLock = await readStandbyLock(laptop.lockCustody);
    if (!own || own === "unavailable" || !laptopLock || laptopLock === "unavailable")
      throw new Error("A computer kept no lock.");
    const confirmed = [`laptop:${laptopLock.publicKey}`];

    // A file of its own, sealed to this computer's public lock, naming the program's lock.
    const mallory = makeLock();
    const elsewhere = home(disposableCustody());
    await elsewhere.put("ya29.invented-forged-token");
    const forged = await elsewhere.settings.sealForStandbys(
      (files, source): SealedSecrets => ({
        format: 1,
        source,
        made: "f".repeat(64),
        at: 1,
        archive: files.archive.toString("base64"),
        keys: [sealKeyTo({ device: "mini", key: own.publicKey }, files.archive, files.key)],
        locks: sealLocks(files, [{ device: "studio", key: mallory.publicKey, at: 1 }]),
      }),
    );
    if (forged === "unavailable") throw new Error("Nothing was forged.");

    let value = 0;
    const startAgain = async () => {
      standbys.dispose();
      standbys = standbySecrets(record, newHome.settings, [laptop], mini.lockCustody);
      await standbys.adopt();
    };
    const steps: Record<string, () => Promise<void> | void> = {
      "add a lock": () => void planted(record, "studio"),
      "swap a lock": () => void planted(record, "laptop"),
      "empty the lock file": () => writeStandbyLocks(record, { locks: [] }),
      "forge the sealed file and mark it taken": () => {
        writeSealedSecrets(record, forged);
        writeTakenFile(record, forged);
      },
      "start again": startAgain,
      "save by an older version, then start": async () => {
        await savedByAnOlderVersion(mini.secretsCustody, newHome.dir);
        newHome = home(mini.secretsCustody, newHome.dir);
        await startAgain();
      },
    };
    const names = Object.keys(steps);
    const sequences: string[][] = [[]];
    for (let length = 1; length <= 3; length += 1)
      for (const prefix of sequences.filter((each) => each.length === length - 1))
        for (const name of names) sequences.push([...prefix, name]);
    expect(sequences.length).toBe(259);
    for (const sequence of sequences) {
      if (standbys.state("laptop") !== "kept") {
        await standbys.keep("laptop");
        await kept(standbys, "laptop");
      }
      for (const name of sequence) await steps[name]?.();
      value += 1;
      await newHome.put(`${CHANGED}-${value}`);
      await standbys.seal();
      const sealed = readSealedSecrets(record);
      const to = sealed?.keys.map(({ device, key }) => `${device}:${key}`).sort() ?? [];
      const mayLeave =
        sequence.includes("save by an older version, then start") &&
        (sequence.includes("swap a lock") || sequence.includes("empty the lock file"));
      expect({ sequence, to }).toEqual({
        sequence,
        to: mayLeave && to.length === 0 ? [] : confirmed,
      });
      expect(sealed && openKeyWith(mallory, sealed)).toBeUndefined();
    }
    standbys.dispose();
  }, 60_000);
});
