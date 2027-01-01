import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { mkdir, open, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { LOCAL_DOOR_FOLDER } from "@shared/connection";
import { PAIRING_LINK_ALSO_MAX } from "@shared/devices";
import {
  HOME_ABANDON_ORDER,
  HOME_ARRIVE_ORDER,
  HOME_ARRIVE_STEPS_ORDER,
  HOME_DIAL_ORDER,
  HOME_HOLDS_ORDER,
  HOME_LOCK_ORDER,
  HOME_MOVE_MANIFEST,
  HOME_MOVE_MANIFEST_LINES,
  HOME_PACK_ORDER,
  HOME_PROGRAMS_ORDER,
  HOME_REACH_ORDER,
  HOME_READY_ORDER,
  HOME_RECEIVE_ORDER,
  type HomeArriveStep,
  type HomeDialAnswer,
  type HomeDialAsk,
  type HomeMoveFacts,
  type HomeMoveManifestHead,
  type HomeMoveOrderChannel,
  type HomeProgramAsk,
  type HomeReachAnswer,
  homeMoveIdSchema,
  homeMoveOrders,
  type RecordFile,
} from "@shared/homeMove";
import type { z } from "zod";
import { readLocalDoor } from "../connection/localDoor";
import { HOME_NUMBER_FILE, readHomeNumber, writeHomeNumber } from "../devices/homeNumber";
import { writePrivate } from "../devices/identity";
import { PairingAdded } from "../devices/pairingAdded";
import { ADDED_ADDRESSES_FILE } from "../devices/pairingRecords";
import { pathRulesOf } from "../folderMove/pathRules";
import { rewriteDatabases } from "../folderMove/rewrite";
import { hostEnv } from "../hostEnv";
import { findProgram } from "../integrations/providers/mcp/program";
import { pathExists } from "../plainFs";
import { removeTreeSync } from "../removeWhole";
import type { SecretCustody } from "../secrets/custody";
import { keepHalf, keepStandbyLock, readStandbyLock } from "../standby/lock";
import { git, placeMovedPushes } from "../workspace/git";
import { initRepository } from "../workspace/objectFormat";
import {
  ARRIVED_FILE,
  ARRIVING_FILE,
  type Arriving,
  keepArriving,
  mayBeWrittenOn,
  mayHaveOpened,
  movesIn,
  OPENED_FILE,
  readArriving,
} from "./arrivingState";
import { endCopyingGit } from "./copyingGit";
import {
  finishHandOver,
  HANDED_OVER_FILE,
  handOverWork,
  madeSinceOf,
  UNHEARD_FILE,
} from "./handOver";
import {
  HandOverJournal,
  type HandOverStep,
  HandOverStepLog,
  undoHandOver,
} from "./handOverJournal";
import { heldFile, heldIn } from "./heldFile";
import { forgetMoved, keepMovedToTell } from "./movedToTell";
import {
  type ManifestReader,
  PACK_BYTES,
  ReceivedList,
  readManifest,
  receivedBytes,
  splitPack,
  turnTaker,
  unpackBytes,
} from "./packs";
import {
  ARRIVING_FILES,
  DATABASE_ROOT,
  firstMateLivesIn,
  hashFile,
  landingOf,
  MOVED_AWAY_DIR,
  removePlaced,
  restoreAside,
  setAsideRecord,
  setPlacedAside,
  signInStays,
} from "./record";
import { keepSignInsToAsk, SIGN_IN_AGAIN_FILE } from "./signInAgain";
import { type FreeBytes, freeAt, oneDisk } from "./space";
import { clearCutWrites, setFileAside, setProjectAside } from "./undoPlaced";

export { ARRIVED_FILE, ARRIVING_FILE, arriveNeeds, arriveUnderWay } from "./arrivingState";
export { HOME_ARRIVING_DIR } from "./record";

/**
 * The hand-over's step log (`HandOverStepLog`): a line for each step before
 * it is taken, then one marking each step an undo took back, so an undo a
 * stop cut short, or one that finished before `arriving.json` said so, run
 * again takes back only what is left; taking a step back twice could remove
 * a working copy the first undo put back. A hand-over of thousands of tasks
 * notes over a hundred thousand steps, which rewritten whole in
 * `arriving.json` for each held the move for hours. While the log is there it
 * holds every step; without it the steps are those `arriving.json` keeps, as
 * an earlier version or an undo that left some noted them, and an undo starts
 * the log from those. Earlier versions gave this name to the log only their
 * undo kept, and read it before `arriving.json`, so they take back a
 * hand-over noted here too.
 */
export const HAND_OVER_STEPS_FILE = "hand-over-undo.jsonl";
/** The lock this computer made for the move, which the move's abandon removes: its public half. */
const LOCK_MADE_FILE = "lock-made.json";
/** How many files of one pack are written at once. */
const WRITES_AT_ONCE = 16;
/** What the destination kept whole of the move as it arrived (`ReceivedList`). */
const RECEIVED_FILE = "received.db";
/** What the destination's data folder holds of its own beside the record, set aside with it. */
const ALSO_ASIDE = ["joined", "default-workspace"] as const;
const ADDED_ADDRESS_PATH = `devices/${ADDED_ADDRESSES_FILE}`;
/** What a move writes in the data folder file by file, beside the record it places whole. */
const WRITTEN_ALONE = [
  SIGN_IN_AGAIN_FILE,
  `devices/${HOME_NUMBER_FILE}`,
  ADDED_ADDRESS_PATH,
] as const;
/** Kept once this computer undid a move with nobody asking (`undoOwed`), for the old home's next ask of it. */
const UNDONE_FILE = "undone.json";
/**
 * How long an undo that is not done waits before this computer tries it
 * again with nobody asking. An old home in reach asks every two seconds, so
 * this is for one that is off or gone.
 */
const UNDO_AGAIN_MS = 15_000;
// i18n-exempt: a refusal's cause, crossing to a home that words the refusal itself
const CUT_SHORT = "The move was cut short here and is undone. Move your first mate again.";
/**
 * How an arrive is refused while the undo goes on. The old home tells it by
 * these words from why the move failed, so changing them makes two versions
 * misread each other.
 */
// i18n-exempt: a refusal another version of the app reads
export const STILL_UNDOING =
  "This computer is still putting back the work it took over, and tries again when asked.";

/** How an undo ended: done, or with something left, and what the system would not let go of. */
type Undone = { done: true } | { done: false; held?: string };
/** As `inf:home:abandon` answers. */
type Abandoned = z.infer<(typeof homeMoveOrders)[typeof HOME_ABANDON_ORDER]["response"]>;

export type IncomingHomeMoveOptions = {
  remoteAccessSignal?: () => AbortSignal;
  /** The data folder the first mate's record lands in: the app's own, beside the work folder. */
  homeData: string;
  /**
   * Where each move's files wait until the first mate starts here, and its
   * arrival is kept after: `HOME_ARRIVING_DIR` in the work folder, which
   * stays this computer's own, so nothing is written outside the app's folders.
   */
  arrivingDir: string;
  /** This user's home folder, where a project kept under the old one's lands at the same place. */
  homeDir: string;
  /** Claude's own folder here, where the first mate's Claude conversations land; none without one. */
  claudeDir: string | null;
  appVersion: string | null;
  /** Where a first mate here answers its devices. */
  addresses: () => string[];
  /** Whether this computer can start a first mate in the background. */
  background: boolean;
  /** Whether a first mate started here could update itself; undefined says nothing. */
  selfUpdate?: () => Promise<boolean | undefined>;
  /**
   * Listens at `addresses` for the old home's reach check
   * (`home-move-reach`), and stops before an arrive places anything.
   */
  reach: { answer: (signal?: AbortSignal) => Promise<HomeReachAnswer>; close: () => void };
  /**
   * This computer's side of your devices' check of another computer a first
   * mate moves to (`inf:home:dial`, `answerDial`); absent where it cannot dial.
   */
  dial?: (ask: HomeDialAsk, signal?: AbortSignal) => Promise<HomeDialAnswer>;
  /** Reads a disk's free space; `statfsFree` unless a test stands in a disk of known room. */
  free?: FreeBytes;
  /** Starts the first mate here in the background; answers whether it started. */
  startHome: () => Promise<boolean>;
  /** How long an undo not done waits for its next try; `UNDO_AGAIN_MS` unless a test shortens it. */
  undoAgainMs?: number;
  /**
   * Start at login for a first mate here, read and set as its own computer's
   * Settings does; absent where nothing here can start one at login.
   */
  homeAtLogin?: HomeAtLogin;
  /**
   * The environment a local server the integrations run starts with here;
   * `hostEnv` unless a test stands in its own search path and home folder.
   */
  env?: () => NodeJS.ProcessEnv;
  /**
   * This computer's own lock for the first mate's Secrets, the custody a
   * copy's lock lives in (docs/devices.md, "Secrets in a move"); absent, no
   * Secrets cross to it.
   */
  lock?: SecretCustody;
  /**
   * The work service this arrive runs in, whose work the first mate takes
   * over (docs/devices.md, "The work already there"); absent, the record is
   * placed beside it and the service runs on.
   */
  handOver?: HandOverHost;
  log: (line: string) => void;
};

export type HomeAtLogin = { get: () => boolean; set: (on: boolean) => Promise<void> };

/** What the arrive asks of the work service whose work it hands over. */
export type HandOverHost = {
  workDir: string;
  /** The service's device id, as the first mate's record lists it; null when it has none. */
  deviceId: () => string | null;
  /** Stops each conversation and sign-in it holds where nothing is lost; none loads again until `resume`. */
  stop: () => Promise<void>;
  /** The arrive was undone: it takes its own work up again. */
  resume: () => void;
  /**
   * The first mate started on what it handed over, and the move's old home
   * heard it, or it was a takeover: it lets go of the rest and ends.
   */
  finished: () => void;
  /** A test's look before each step the hand-over takes (`HandOverJournal`). */
  beforeStep?: (index: number, step: HandOverStep) => void;
  /** A test's look before each step an undo takes back; a throw stands in for the app ending there. */
  beforeUndo?: (step: HandOverStep) => void;
};

/** Whether the data folder keeps Secrets of its own, sealed by this computer's keychain. */
function keepsSecrets(homeData: string): boolean {
  try {
    return readdirSync(join(homeData, "secrets")).length > 0;
  } catch {
    return false;
  }
}

/** As `inf:home:arrive` answers: an arrival is only kept once its first mate started. */
type Arrived = { addresses: string[]; started: true };

/**
 * A computer that runs work taking the first mate in (docs/devices.md,
 * "Moving the first mate"): it says what it has before a move, keeps each
 * piece of the record the old home sends in a folder of the move's own, and
 * at the commit checks every file, puts the record in place as its own data
 * folder's with the next home number, clones each project from its bundle,
 * and starts the first mate in the background. An order asked again after
 * it was answered answers the same.
 */
export class IncomingHomeMove {
  /** Each arrive running now, by move: asked again, it answers the same one. */
  private readonly arriving = new Map<string, Promise<Arrived>>();
  /** Where each running arrive stands, by move, as `inf:home:arrive-steps` answers it. */
  private readonly steps = new Map<string, HomeArriveStep>();
  /** Each move's abandon while it runs, so a re-ask or an arrive never settles it twice. */
  private readonly abandoning = new Map<string, Promise<Abandoned>>();
  /** Each move's undo while it runs, whoever asked: a second ask waits for it. */
  private readonly undoing = new Map<string, Promise<Undone>>();
  /** The next try at the undos nobody may ask after (`watchUndos`). */
  private undoTimer: NodeJS.Timeout | undefined;
  private drained = false;
  /** The takeovers among the arrives: each project is cloned again from where it lives. */
  private readonly fromCopy = new Set<string>();
  /** Takeovers laying out their files here, which no move may take from or remove. */
  private readonly layingOut = new Set<string>();
  /** Each move's list of what arrived whole, open while its files arrive. */
  private readonly received = new Map<string, ReceivedList>();
  /** This process's own mark on what it noted arrived whole (`ReceivedList`). */
  private readonly run = randomUUID();
  /**
   * For each move asking what this computer holds, the folders earlier
   * unfinished moves left, read at its first ask, each with its list of
   * what arrived whole there, whose notes go as their files are taken or removed.
   */
  private readonly earlier = new Map<string, { dir: string; list: ReceivedList }[]>();

  constructor(private readonly options: IncomingHomeMoveOptions) {}

  answer(channel: HomeMoveOrderChannel, args: unknown): Promise<unknown> {
    const signal = this.options.remoteAccessSignal?.();
    signal?.throwIfAborted();
    switch (channel) {
      case HOME_READY_ORDER:
        homeMoveOrders[HOME_READY_ORDER].request.parse(args);
        return this.facts();
      case HOME_REACH_ORDER:
        homeMoveOrders[HOME_REACH_ORDER].request.parse(args);
        return this.options.reach.answer(signal);
      case HOME_PROGRAMS_ORDER: {
        const [programs] = homeMoveOrders[HOME_PROGRAMS_ORDER].request.parse(args);
        return Promise.resolve(this.programs(programs));
      }
      case HOME_DIAL_ORDER: {
        const [ask] = homeMoveOrders[HOME_DIAL_ORDER].request.parse(args);
        if (!this.options.dial)
          return Promise.reject(new Error("This computer cannot dial for a move's check."));
        return this.options.dial(ask, signal);
      }
      case HOME_RECEIVE_ORDER:
        return this.receive(homeMoveOrders[HOME_RECEIVE_ORDER].request.parse(args)[0]);
      case HOME_PACK_ORDER:
        return this.pack(homeMoveOrders[HOME_PACK_ORDER].request.parse(args)[0]);
      case HOME_HOLDS_ORDER:
        return this.holds(homeMoveOrders[HOME_HOLDS_ORDER].request.parse(args)[0]);
      case HOME_ARRIVE_ORDER:
        return this.arrive({
          ...homeMoveOrders[HOME_ARRIVE_ORDER].request.parse(args)[0],
          ...(signal ? { signal } : {}),
        });
      case HOME_ABANDON_ORDER: {
        const [{ move, cancelled }] = homeMoveOrders[HOME_ABANDON_ORDER].request.parse(args);
        return this.abandon(move, cancelled === true, signal);
      }
      case HOME_LOCK_ORDER: {
        const [{ move, hybrid }] = homeMoveOrders[HOME_LOCK_ORDER].request.parse(args);
        return this.lock(move, hybrid === true);
      }
      case HOME_ARRIVE_STEPS_ORDER: {
        const [{ move }] = homeMoveOrders[HOME_ARRIVE_STEPS_ORDER].request.parse(args);
        return Promise.resolve(this.steps.get(move) ?? null);
      }
    }
  }

  /**
   * Which local servers' programs are not here (`inf:home:programs`), each
   * found as the first mate here would start it: from the home folder, on
   * the search path its command sets or this computer's own.
   */
  private programs(programs: readonly HomeProgramAsk[]): { missing: number[] } {
    const env = (this.options.env ?? hostEnv)();
    const missing: number[] = [];
    programs.forEach(({ program, path }, index) => {
      const own = path === undefined ? env : { ...env, PATH: path };
      const cwd = env.HOME ?? this.options.homeDir;
      if (!("found" in findProgram(program, { cwd, env: own }))) missing.push(index);
    });
    return { missing };
  }

  async drain(): Promise<void> {
    this.drained = true;
    clearTimeout(this.undoTimer);
    await Promise.allSettled([
      ...this.arriving.values(),
      ...this.abandoning.values(),
      ...this.undoing.values(),
    ]);
  }

  /**
   * The lock the first mate's Secrets cross sealed to (docs/devices.md,
   * "Secrets in a move"): this computer's own, or one made now when it keeps
   * none, whose public half alone leaves. The person here is not asked: the
   * captain confirms on the computer the Secrets leave. A lock made for a
   * move is noted in its folder, so the move's abandon removes it. A
   * `hybrid` ask answers the lock's ML-KEM half too, kept in its own item
   * (docs/devices.md, "The post-quantum half").
   */
  private async lock(move: string, hybrid: boolean): Promise<{ key: string | null; pq?: string }> {
    const custody = this.options.lock;
    const dir = this.dirOf(move);
    if (!custody || existsSync(join(dir, ARRIVED_FILE))) return { key: null };
    const held = await keepStandbyLock(custody);
    if (held === "unavailable") return { key: null };
    const { key } = held;
    if (held.made) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writePrivate(join(dir, LOCK_MADE_FILE), `${JSON.stringify({ key })}\n`);
    }
    const half = hybrid ? await keepHalf(custody) : undefined;
    return { key, ...(half && half !== "unavailable" ? { pq: half.publicKey } : {}) };
  }

  /** A lock made for a move that did not finish goes, while it is still the one made then. */
  private async dropLockMade(move: string): Promise<void> {
    const file = join(this.dirOf(move), LOCK_MADE_FILE);
    const custody = this.options.lock;
    if (!custody || !existsSync(file)) return;
    try {
      const { key } = JSON.parse(readFileSync(file, "utf8")) as { key?: unknown };
      const held = await readStandbyLock(custody);
      // Its half was made after it, so it goes too.
      if (held && held !== "unavailable" && held.publicKey === key) {
        await custody.remove?.("root");
        await custody.remove?.("post-quantum");
      }
    } catch (caught) {
      // i18n-exempt: a line of the work log, not shown
      this.options.log(`could not remove the lock made for a move: ${String(caught)}`);
    }
  }

  /**
   * Takes over from the copy kept here (docs/devices.md, "Taking over"): an
   * arrive of files this computer laid out itself in the takeover's own
   * folder, whose projects carry no bundle and are cloned again from where
   * they live. As for a move, anything that fails is undone before it answers.
   */
  takeOver(order: {
    move: string;
    homeNumber: number;
    manifestSha256: string;
    signal?: AbortSignal;
  }): Promise<Arrived> {
    this.fromCopy.add(order.move);
    return this.arrive(order).finally(() => {
      this.fromCopy.delete(order.move);
      this.layingOut.delete(order.move);
    });
  }

  /** Whether a first mate answers at this computer's local door now. */
  firstMateRunning(): Promise<boolean> {
    return firstMateAnswers(join(this.options.homeData, LOCAL_DOOR_FOLDER));
  }

  /**
   * A takeover cut short by a restart, taken up again at start: one that
   * arrived, or whose first mate started or starts again here, answers its
   * addresses and the home number it took; any other is undone, its set-aside folders put back and its
   * files dropped, and answers null.
   */
  async recover(
    move: string,
    signal?: AbortSignal,
  ): Promise<{ addresses: string[]; homeNumber: number } | null> {
    signal?.throwIfAborted();
    const dir = this.dirOf(move);
    const arrivedFile = join(dir, ARRIVED_FILE);
    const settled = existsSync(arrivedFile)
      ? (JSON.parse(readFileSync(arrivedFile, "utf8")) as Arrived)
      : await this.settleStarting(move, false, signal);
    if (settled)
      return {
        addresses: settled.addresses,
        homeNumber: readHomeNumber(join(this.options.homeData, "devices")),
      };
    signal?.throwIfAborted();
    if (!(await this.undo(move)).done) return null;
    this.closeReceived(move);
    rmSync(dir, { recursive: true, force: true });
    return null;
  }

  /**
   * Where a takeover lays out its files before it arrives; from this ask on,
   * until its arrive ends, the folder is the takeover's alone.
   */
  filesOf(move: string): string {
    this.layingOut.add(move);
    return join(this.dirOf(move), ARRIVING_FILES);
  }

  /**
   * Drops what arrived of a move that did not finish, undoing an arrive cut
   * short first. Refused while its arrive runs, and once it arrived: the
   * first mate is then in place here, and the old home must not start again.
   * An arrive cut short while the first mate started is settled first: a
   * first mate running here keeps the move.
   */
  private abandon(move: string, cancelled = false, signal?: AbortSignal): Promise<Abandoned> {
    const running = this.abandoning.get(move);
    if (running) return running;
    const abandoned = this.abandonOnce(move, signal)
      .then((answer) => {
        // The captain cancelled: what earlier unfinished moves left goes too.
        if (!signal?.aborted && answer.dropped && cancelled) void this.dropUnfinished(move);
        return answer;
      })
      .finally(() => {
        this.abandoning.delete(move);
        this.watchUndos();
      });
    this.abandoning.set(move, abandoned);
    return abandoned;
  }

  private async abandonOnce(move: string, signal?: AbortSignal): Promise<Abandoned> {
    const dir = this.dirOf(move);
    if (this.arriving.has(move) || existsSync(join(dir, ARRIVED_FILE))) return { dropped: false };
    if (await this.settleStarting(move, true, signal)) return { dropped: false };
    signal?.throwIfAborted();
    const undone = await this.undo(move);
    if (!undone.done)
      return { dropped: false, ...(undone.held ? { held: { path: undone.held } } : {}) };
    await this.dropLockMade(move);
    this.closeReceived(move);
    this.closeEarlier(move);
    rmSync(dir, { recursive: true, force: true });
    // Read from the disk, not from this undo: an earlier ask, or this computer alone, may have done it.
    const kept = join(this.options.homeData, MOVED_AWAY_DIR, move);
    return { dropped: true, kept: (await pathExists(kept)) ? { dir: kept } : null };
  }

  /**
   * Tries each undo this computer still owes again after a while, until none
   * is left. The app here starts no first mate meanwhile (`arrivingHere`), so
   * an undo never waits for an old home that may be off or gone.
   */
  watchUndos(): void {
    if (this.drained || this.undoTimer || !this.owed().length) return;
    this.undoTimer = setTimeout(() => {
      this.undoTimer = undefined;
      void this.undoOwed().finally(() => this.watchUndos());
    }, this.options.undoAgainMs ?? UNDO_AGAIN_MS);
    this.undoTimer.unref();
  }

  /**
   * The moves here that can only be undone: an undo began, or a restart cut
   * their arrive short before it started the first mate. One that may have
   * started it is its old home's to settle (`settleStarting`). One whose mark
   * cannot be read is owed too: its undo refuses by naming the mark, so no
   * later move is placed over it, and goes on once the mark reads again.
   */
  private owed(): string[] {
    return this.moves().filter((move) => {
      const dir = this.dirOf(move);
      if (this.arriving.has(move) || existsSync(join(dir, ARRIVED_FILE))) return false;
      if (!existsSync(join(dir, ARRIVING_FILE))) return false;
      const state = this.stateOf(move);
      return !state || state.undoing === true || !state.starting;
    });
  }

  private async undoOwed(): Promise<void> {
    for (const move of this.owed())
      try {
        const alone = this.stateOf(move)?.takeover === true;
        if (!(await this.undo(move)).done) continue;
        // No old home asks after a takeover; a move's is told the next time it asks.
        if (alone) await rm(this.dirOf(move), { recursive: true, force: true });
        else writePrivate(join(this.dirOf(move), UNDONE_FILE), "{}\n");
      } catch (caught) {
        // i18n-exempt: a line of the work log, never shown
        this.options.log(`could not undo a move yet: ${String(caught)}`);
      }
  }

  /** Each move that ever left a folder here. */
  private moves(): string[] {
    return movesIn(this.options.arrivingDir);
  }

  /** How far `move`'s arrive went, or null where its mark is gone or cannot be read. */
  private stateOf(move: string): Arriving | null {
    try {
      return readArriving(this.dirOf(move));
    } catch {
      return null;
    }
  }

  /**
   * An arrive cut short, by a restart, after it began to start the first
   * mate: a first mate already answering here is left as it is, and one not
   * answering is started again. A first mate running here is the move
   * arrived; one that cannot start is left for the undo. Answers the
   * arrival, or null. `fromMove` says an old home asks after it, as for
   * `arrived`.
   */
  private async settleStarting(
    move: string,
    fromMove: boolean,
    signal?: AbortSignal,
  ): Promise<Arrived | null> {
    signal?.throwIfAborted();
    const dir = this.dirOf(move);
    if (!existsSync(join(dir, ARRIVING_FILE))) return null;
    const state = readArriving(dir);
    // Once an undo began, the record here may be half gone: no first mate starts on it again.
    if (!state.starting || state.undoing || !state.addresses?.length) return null;
    this.steps.set(move, { phase: "starting" });
    let started = await firstMateAnswers(join(this.options.homeData, LOCAL_DOOR_FOLDER));
    try {
      if (!started) {
        // The stop may have come between the note and the setting itself.
        if (state.login?.asked !== undefined) await this.setAtLogin(state.login.asked);
        const from = this.manifestOf(move)?.head.name;
        if (state.login && from) this.tellMoved(from);
        started = await this.options.startHome();
      }
    } catch (caught) {
      this.options.log(`could not start the first mate here: ${String(caught)}`);
    }
    if (!started) return null;
    return this.arrived(
      move,
      { addresses: state.addresses, started: true },
      state.handOver !== undefined,
      fromMove ? readHomeNumber(join(this.options.homeData, "devices")) : null,
    );
  }

  /**
   * Sets Start at login for the first mate here. One the system refuses is
   * logged and never undoes the move; Activity then says what it really is.
   */
  private async setAtLogin(on: boolean): Promise<void> {
    const atLogin = this.options.homeAtLogin;
    if (!atLogin) return;
    try {
      if (atLogin.get() !== on) await atLogin.set(on);
    } catch (caught) {
      // i18n-exempt: a line of the work log, never shown
      this.options.log(`could not set start at login here: ${String(caught)}`);
    }
  }

  /** Leaves the new first mate what its first Activity line says of the move. */
  private tellMoved(from: string): void {
    const atLogin = this.options.homeAtLogin;
    if (atLogin) keepMovedToTell(this.options.homeData, { from, atLogin: atLogin.get() });
  }

  /**
   * Keeps the arrival, which every later ask of the move answers, and drops
   * the files that crossed. A hand-over takes its last step at once for a
   * takeover, whose `oldHome` is null, and for a move only once its old home,
   * at that number, heard the arrival (`oldHomeHeard`): the old home may be
   * asleep, and only this service answers its arrive again.
   */
  private arrived(
    move: string,
    arrived: Arrived,
    handedOver: boolean,
    oldHome: number | null,
  ): Arrived {
    const dir = this.dirOf(move);
    if (handedOver) writePrivate(join(dir, HANDED_OVER_FILE), "{}\n");
    // Before the arrival: a restart between the two never takes the last step unheard.
    if (handedOver && oldHome !== null)
      writePrivate(join(dir, UNHEARD_FILE), `${JSON.stringify({ homeNumber: oldHome })}\n`);
    // On the drive before the mark goes: from then on only this says where the first mate is.
    writePrivate(join(dir, ARRIVED_FILE), `${JSON.stringify(arrived)}\n`, { flush: true });
    for (const file of [ARRIVING_FILE, OPENED_FILE, HAND_OVER_STEPS_FILE])
      rmSync(join(dir, file), { force: true });
    rmSync(join(dir, ARRIVING_FILES), { recursive: true, force: true });
    this.closeReceived(move);
    this.closeEarlier(move);
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(join(dir, `${RECEIVED_FILE}${suffix}`), { force: true });
    // The move arrived: what earlier unfinished moves left can serve no other.
    void this.dropUnfinished(move);
    if (handedOver && oldHome === null) this.finishHandOver(move);
    return arrived;
  }

  /**
   * The work service this arrive runs in hands its work to the first mate
   * (docs/devices.md, "The work already there"): its conversations stop
   * first, then its sign-ins, tasks and working copies move over, each step
   * noted in its step log (`HAND_OVER_STEPS_FILE`) before it is taken.
   */
  private async handOver(move: string, state: Arriving, keep: () => void): Promise<void> {
    const host = this.options.handOver;
    const deviceId = host?.deviceId();
    if (!host || !deviceId) return;
    const stepLog = new HandOverStepLog(join(this.dirOf(move), HAND_OVER_STEPS_FILE));
    // A step log no hand-over names is left from one already settled.
    rmSync(stepLog.path, { force: true });
    state.handOver = { steps: [] };
    keep();
    await host.stop();
    // The steps stay out of `state`: each later `keep` rewrites `arriving.json` whole.
    const journal = new HandOverJournal(
      [],
      stepLog,
      madeSinceOf(this.options.homeData, move),
      host.beforeStep,
    );
    const handed = await handOverWork({
      workDir: host.workDir,
      homeData: this.options.homeData,
      deviceId,
      move,
      journal,
      log: this.options.log,
    });
    const copies = handed.tasks.map((task) => task.copy);
    this.options.log(
      // i18n-exempt: a line of the work log, never shown
      `handed this computer's work to the first mate: ${Object.keys(handed.accounts).length} account(s), ${handed.forges.moved.length} host sign-in(s), ${handed.web.profiles.length} browser profile(s), ${handed.tasks.length} task(s), ${copies.filter((how) => how === "linked").length} working copies re-linked, ${copies.filter((how) => how === "unpacked").length} unpacked anew, ${copies.filter((how) => how === "clone").length} left on their clone`,
    );
  }

  /**
   * The hand-over's last step once the first mate started and, for a move,
   * its old home heard it (`finishHandOver`), taken again by
   * `finishHandOvers` after a restart cut it short.
   */
  private finishHandOver(move: string): void {
    const host = this.options.handOver;
    if (!host) return;
    const marker = join(this.dirOf(move), HANDED_OVER_FILE);
    if (!existsSync(marker)) return;
    try {
      finishHandOver(host.workDir, this.options.homeData, move);
      rmSync(marker, { force: true });
    } catch (caught) {
      // i18n-exempt: a line of the work log, never shown
      this.options.log(`could not finish handing this computer's work over: ${String(caught)}`);
    }
    host.finished();
  }

  /**
   * At the service's start, before it loads any work of its own: a
   * hand-over a restart cut short is taken back, unless the first mate may
   * already run on it (`starting`), which holds the service's own work until
   * the move settles (`settleStarting`, then `arrived` or `undo`). A move
   * that arrived holds it until its old home heard (`oldHomeHeard`). Answers
   * whether it holds.
   */
  holdsHandOver(): boolean {
    let holds = false;
    for (const move of this.moves()) {
      const dir = this.dirOf(move);
      if (existsSync(join(dir, ARRIVED_FILE))) {
        if (existsSync(join(dir, UNHEARD_FILE))) holds = true;
        continue;
      }
      const state = this.stateOf(move);
      if (!state?.handOver) continue;
      if (state.starting && !state.undoing) {
        holds = true;
        continue;
      }
      if (!state.undoing) {
        state.undoing = true;
        keepArriving(dir, state);
      }
      state.written ??= mayHaveOpened(state, existsSync(join(dir, OPENED_FILE)));
      // The rest of the arrive waits for the old home's next ask, which undoes it, or for `watchUndos`.
      const back = this.takeBackHandOver(move, state);
      if (!back) {
        holds = true;
        continue;
      }
      const { left } = back;
      if (left.length) {
        // What it could not take back is tried again at the next start; meanwhile the work stays handed over.
        state.handOver = { ...state.handOver, steps: left };
        holds = true;
      } else delete state.handOver;
      keepArriving(dir, state);
      rmSync(join(dir, HAND_OVER_STEPS_FILE), { force: true });
      // i18n-exempt: a line of the work log, never shown
      this.options.log(
        left.length
          ? `could not take back ${left.length} step(s) of a hand-over a restart cut short: ${move}`
          : `took back a hand-over a restart cut short: ${move}`,
      );
    }
    return holds;
  }

  /**
   * Takes the hand-over's steps back, newest first, each marked in its step
   * log once it is back (`HAND_OVER_STEPS_FILE`), which starts from the
   * steps `state` keeps when there is none. What a first mate may have
   * written since goes aside first (`mayBeWrittenOn`). Answers the steps it
   * could not take back, with what kept the first of them, or null, taking
   * nothing back, when the log cannot be read.
   */
  private takeBackHandOver(
    move: string,
    state: Arriving,
  ): { left: HandOverStep[]; held: string | null } | null {
    const log = new HandOverStepLog(join(this.dirOf(move), HAND_OVER_STEPS_FILE));
    if (!existsSync(log.path)) log.start(state.handOver?.steps ?? []);
    const steps = log.read();
    if (!steps) {
      // i18n-exempt: a line of the work log, never shown
      this.options.log(`could not read how far an undo of a move's hand-over went: ${move}`);
      return null;
    }
    let held: string | null = null;
    const left = undoHandOver(
      steps,
      madeSinceOf(this.options.homeData, move),
      this.options.log,
      0,
      {
        before: this.options.handOver?.beforeUndo,
        undone: (step) => log.undone(step),
        failed: (caught) => {
          held ??= heldIn(caught);
        },
        keepMade: mayBeWrittenOn(state),
      },
    );
    return { left, held };
  }

  /**
   * Whether a move here handed this computer's work over, finishing what a
   * restart cut short; the service then ends. One whose old home has not
   * heard it yet waits for `oldHomeHeard`.
   */
  finishHandOvers(): boolean {
    const handed = this.moves().filter(
      (name) =>
        existsSync(join(this.dirOf(name), HANDED_OVER_FILE)) &&
        existsSync(join(this.dirOf(name), ARRIVED_FILE)) &&
        !existsSync(join(this.dirOf(name), UNHEARD_FILE)),
    );
    for (const move of handed) this.finishHandOver(move);
    return handed.length > 0;
  }

  /**
   * The old home heard where the first mate runs now (docs/devices.md, "The
   * work already there"): this service heard a home number at or above
   * `homeNumber`, which only the move's `inf:home:moved` or a later start
   * tells it, or, with none, the old home dropped it. Each arrival waiting
   * for that takes the hand-over's last step, and the service then ends.
   * Answers whether one did.
   */
  oldHomeHeard(homeNumber?: number): boolean {
    let heard = false;
    for (const move of this.moves()) {
      const unheard = join(this.dirOf(move), UNHEARD_FILE);
      if (!existsSync(unheard)) continue;
      if (homeNumber !== undefined && homeNumber < numberUnheard(unheard)) continue;
      rmSync(unheard, { force: true });
      this.finishHandOver(move);
      heard = true;
    }
    return heard;
  }

  /**
   * The moves whose folders here were left by a move that never reached the
   * stop (docs/devices.md, "What an earlier move left"): neither arrived nor
   * arriving, with no list of files, which the old home sends only after it
   * stopped, with no order of theirs being answered, and no takeover laying
   * out its files there (`filesOf`). A move that reached
   * the stop is left for its own old home, since only this computer's answer
   * to it decides whether the first mate starts again there.
   */
  private unfinished(except: string): string[] {
    return this.moves().filter((name) => {
      if (name === except || !homeMoveIdSchema.safeParse(name).success) return false;
      if (
        this.arriving.has(name) ||
        this.abandoning.has(name) ||
        this.fromCopy.has(name) ||
        this.layingOut.has(name)
      )
        return false;
      const dir = this.dirOf(name);
      if (existsSync(join(dir, ARRIVED_FILE)) || existsSync(join(dir, ARRIVING_FILE))) return false;
      const files = join(dir, ARRIVING_FILES);
      return (
        !existsSync(join(files, HOME_MOVE_MANIFEST_LINES)) &&
        !existsSync(join(files, HOME_MOVE_MANIFEST))
      );
    });
  }

  /** What earlier unfinished moves left here, by what each noted arriving whole. */
  private leftBytes(): number {
    let bytes = 0;
    for (const move of this.unfinished(""))
      bytes += receivedBytes(join(this.dirOf(move), RECEIVED_FILE));
    return bytes;
  }

  /**
   * Removes every folder an earlier unfinished move left, once `move`
   * arrived or the captain cancelled it. A lock made for such a move stays:
   * it is this computer's lock now, which a later move or the copy kept here
   * may have sealed Secrets to.
   * The files go off the event loop's thread, since a folder may hold a
   * million of them.
   */
  private async dropUnfinished(move: string): Promise<void> {
    for (const earlier of this.unfinished(move)) {
      try {
        this.closeReceived(earlier);
        for (const [asking, lists] of this.earlier)
          if (lists.some((each) => each.dir === this.dirOf(earlier))) this.closeEarlier(asking);
        await rm(this.dirOf(earlier), { recursive: true, force: true });
        // i18n-exempt: a line of the work log, not shown
        this.options.log(`removed what an earlier move left: ${earlier}`);
      } catch (caught) {
        // i18n-exempt: a line of the work log, not shown
        this.options.log(`could not remove what an earlier move left: ${String(caught)}`);
      }
    }
  }

  private closeEarlier(move: string): void {
    for (const { list } of this.earlier.get(move) ?? []) list.close();
    this.earlier.delete(move);
  }

  /**
   * Which of these files this move lacks (`inf:home:holds`): one it kept
   * whole already is not lacking, nor one an earlier unfinished move left
   * with the same path, size and SHA-256, which is renamed into this move's
   * files. Any other copy an earlier move left of that path is removed, so
   * what is left there only ever counts what a later move may still use.
   */
  private async holds(order: { move: string; files: RecordFile[] }): Promise<{ lacks: number[] }> {
    const dir = this.dirOf(order.move);
    if (existsSync(join(dir, ARRIVED_FILE))) return { lacks: [] };
    const received = this.receivedOf(order.move);
    let earlier = this.earlier.get(order.move);
    if (!earlier) {
      earlier = [];
      for (const move of this.unfinished(order.move))
        try {
          earlier.push({
            dir: this.dirOf(move),
            list: new ReceivedList(join(this.dirOf(move), RECEIVED_FILE), this.run),
          });
        } catch (caught) {
          // Its list will not open: this move takes nothing from it, and sends those files.
          // i18n-exempt: a line of the work log, not shown
          this.options.log(`could not read what an earlier move left: ${String(caught)}`);
        }
      this.earlier.set(order.move, earlier);
    }
    const left = earlier;
    const at = (root: string, path: string) => join(root, ARRIVING_FILES, ...path.split("/"));
    const sized = (file: string, size: number) => {
      try {
        return statSync(file).size === size;
      } catch {
        return false;
      }
    };
    const lacks: number[] = [];
    const holdsOne = async (file: RecordFile): Promise<boolean> => {
      const mine = at(dir, file.path);
      if (sized(mine, file.size)) {
        if (received.holds(file)) return true;
        if ((await hashFile(mine)) === file.sha256) {
          received.keep([file]);
          return true;
        }
      }
      let taken = false;
      for (const other of left) {
        const there = at(other.dir, file.path);
        if (!existsSync(there)) continue;
        if (!taken && sized(there, file.size) && (await hashFile(there)) === file.sha256) {
          received.forget([file.path]);
          await mkdir(dirname(mine), { recursive: true, mode: 0o700 });
          renameSync(there, mine);
          received.keep([file]);
          taken = true;
        } else await rm(there, { force: true });
        other.list.forget([file.path]);
      }
      return taken;
    };
    // A few at once: each hash waits on the disk, not the processor.
    let next = 0;
    const asker = async () => {
      for (let index = next++; index < order.files.length; index = next++)
        if (!(await holdsOne(order.files[index] as RecordFile))) lacks.push(index);
    };
    await Promise.all(Array.from({ length: WRITES_AT_ONCE }, asker));
    return { lacks: lacks.sort((a, b) => a - b) };
  }

  /**
   * Undoes an arrive that stopped part way, from what it kept of how far it
   * went. Not done, keeping the move's folder, when a git still copies a
   * project here, a step of the hand-over could not be taken back, or the
   * system would not let go of a file, which it then names: the next undo
   * tries the rest again.
   */
  private undo(move: string): Promise<Undone> {
    const running = this.undoing.get(move);
    if (running) return running;
    const undone = this.undoOnce(move).finally(() => this.undoing.delete(move));
    this.undoing.set(move, undone);
    return undone;
  }

  private async undoOnce(move: string): Promise<Undone> {
    const dir = this.dirOf(move);
    if (!existsSync(join(dir, ARRIVING_FILE))) return { done: true };
    const state = readArriving(dir);
    const keep = () => keepArriving(dir, state);
    // Written before the look: a start that opens the record now is told so (`openArriving`).
    if (!state.undoing) {
      state.undoing = true;
      keep();
    }
    if (state.written === undefined) {
      state.written = mayHaveOpened(state, await pathExists(join(dir, OPENED_FILE)));
      keep();
    }
    let at: string | null;
    try {
      const left = await this.takeBack(move, state, keep);
      if (left === "none") return { done: true };
      if (left === "some") return { done: false };
      at = left.held;
    } catch (caught) {
      at = heldIn(caught);
      if (!at) throw caught;
      // i18n-exempt: a line of the work log, never shown
      this.options.log(`could not undo a move yet: ${move}: ${String(caught)}`);
    }
    const held = await heldFile(at, state.held);
    if (state.held !== held) {
      state.held = held;
      keep();
    }
    return { done: false, held };
  }

  /**
   * Takes everything back, each part kept as gone before the next, so an
   * undo cut short anywhere goes on where it stopped and never touches what
   * is already this computer's own again. Answers what is left.
   */
  private async takeBack(
    move: string,
    state: Arriving,
    keep: () => void,
  ): Promise<"none" | "some" | { held: string }> {
    const dir = this.dirOf(move);
    const { homeData, homeDir, claudeDir } = this.options;
    // Before anything is taken back: a git still writing in a project's folder keeps it from going.
    if (state.copying && (await endCopyingGit(state.copying)) === "running") {
      // i18n-exempt: a line of the work log, never shown
      this.options.log(`could not end the git still copying a project of a move: ${move}`);
      return "some";
    }
    if (state.login) {
      void this.setAtLogin(state.login.was);
      forgetMoved(homeData);
    }
    // What a first mate wrote here is nowhere else; what only the move wrote, the old home still has.
    const written = mayBeWrittenOn(state);
    // Its database first: one a first mate still has open stays, and then so does all it works on.
    if (state.aside && written) setPlacedAside(homeData, move, [DATABASE_ROOT]);
    // The hand-over moved files into the placed record's folders: they go
    // back before what was placed is removed.
    if (state.handOver) {
      const back = this.takeBackHandOver(move, state);
      if (!back) return "some";
      if (back.left.length) {
        // The record's folders may hold all that is left of what those steps
        // moved, sessions included: they stay, with the steps, for the next undo.
        state.handOver = { ...state.handOver, steps: back.left };
        keep();
        rmSync(join(dir, HAND_OVER_STEPS_FILE), { force: true });
        // i18n-exempt: a line of the work log, never shown
        this.options.log(
          `could not take back ${back.left.length} step(s) of a move's hand-over: ${move}`,
        );
        return back.held ? { held: back.held } : "some";
      }
      delete state.handOver;
      keep();
      this.options.handOver?.resume();
    }
    if (state.aside) {
      const added = state.addingAddress ? [ADDED_ADDRESS_PATH] : [];
      if (written) {
        setPlacedAside(homeData, move);
        setPlacedAside(homeData, move, added);
      } else removePlaced(homeData, added);
      for (const file of this.manifestOf(move)?.files() ?? []) {
        if (!file.path.startsWith("claude/")) continue;
        const landing = landingOf(file.path, homeData, claudeDir ?? join(homeDir, ".claude"));
        if (!landing) continue;
        if (written) await setFileAside(homeData, move, file.path, landing);
        else rmSync(landing, { force: true });
      }
      for (const clone of state.clones)
        if (written) await setProjectAside(homeData, move, clone);
        else removeTreeSync(clone);
      const numberFile = join(homeData, "devices", HOME_NUMBER_FILE);
      if (state.homeNumber === null) rmSync(numberFile, { force: true });
      else writeHomeNumber(join(homeData, "devices"), state.homeNumber);
      await clearCutWrites(homeData, move, WRITTEN_ALONE, written);
      // From here on what stands at the record's places is this computer's own.
      state.aside = false;
      keep();
    }
    restoreAside(homeData, move, [...ALSO_ASIDE, ADDED_ADDRESS_PATH]);
    rmSync(join(dir, ARRIVING_FILE), { force: true });
    rmSync(join(dir, HAND_OVER_STEPS_FILE), { force: true });
    rmSync(join(dir, OPENED_FILE), { force: true });
    this.options.log(`undid a move that did not finish: ${move}`);
    return "none";
  }

  private dirOf(move: string): string {
    return join(this.options.arrivingDir, move);
  }

  /** The move's manifest, as a move sends it or as a takeover lays it out; null before it arrived. */
  private manifestOf(move: string): ManifestReader | null {
    const files = join(this.dirOf(move), ARRIVING_FILES);
    return readManifest(join(files, HOME_MOVE_MANIFEST_LINES), join(files, HOME_MOVE_MANIFEST));
  }

  private receivedOf(move: string): ReceivedList {
    let list = this.received.get(move);
    if (!list) {
      const dir = this.dirOf(move);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      list = new ReceivedList(join(dir, RECEIVED_FILE), this.run);
      this.received.set(move, list);
    }
    return list;
  }

  /** Closes the move's list before its folder goes: Windows refuses to remove an open file. */
  private closeReceived(move: string): void {
    this.received.get(move)?.close();
    this.received.delete(move);
  }

  /**
   * Bytes of the record crossing (`inf:home:pack`): whole small files, each
   * checked against its size and SHA-256 before any of them is written, or
   * one piece of a larger file, checked whole once its last piece is in.
   * Each file kept whole is noted with the hash it was checked against.
   */
  private async pack(order: {
    move: string;
    files?: RecordFile[];
    piece?: { path: string; size: number; offset: number; sha256?: string };
    deflated: boolean;
    data: string;
  }): Promise<{ kept: number }> {
    const dir = this.dirOf(order.move);
    if (existsSync(join(dir, ARRIVED_FILE))) return { kept: order.files?.length ?? 1 };
    const bytes = await unpackBytes(order);
    const at = (path: string) => join(dir, ARRIVING_FILES, ...path.split("/"));
    const received = this.receivedOf(order.move);
    if (order.files) {
      const parts = splitPack(order.files, bytes);
      received.forget(order.files.map((file) => file.path));
      for (const folder of new Set(order.files.map((file) => dirname(at(file.path)))))
        await mkdir(folder, { recursive: true, mode: 0o700 });
      // A few writes at once: each waits on the disk, not the processor.
      let next = 0;
      const writer = async () => {
        for (let index = next++; index < parts.length; index = next++) {
          const file = order.files?.[index] as RecordFile;
          await writeFile(at(file.path), parts[index] as Buffer, { mode: 0o600 });
        }
      };
      await Promise.all(Array.from({ length: WRITES_AT_ONCE }, writer));
      received.keep(order.files);
      return { kept: order.files.length };
    }
    const piece = order.piece as NonNullable<typeof order.piece>;
    if (bytes.length > PACK_BYTES || piece.offset + bytes.length > piece.size)
      throw new Error("The piece runs past its file.");
    const file = at(piece.path);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    if (piece.offset === 0) received.forget([piece.path]);
    // The first piece starts the file over: a file sent again after it changed is whole again.
    const handle = await open(file, piece.offset === 0 ? "w" : "r+", 0o600);
    try {
      if (bytes.length) await handle.write(bytes, 0, bytes.length, piece.offset);
      if (piece.offset + bytes.length >= piece.size) await handle.truncate(piece.size);
    } finally {
      await handle.close();
    }
    if (piece.offset + bytes.length < piece.size) return { kept: 0 };
    if (!piece.sha256 || (await hashFile(file)) !== piece.sha256)
      throw new Error(`${piece.path} did not arrive whole.`);
    received.keep([{ path: piece.path, size: piece.size, sha256: piece.sha256 }]);
    return { kept: 1 };
  }

  /**
   * Whether a file the manifest names is here whole: by what its arrival
   * noted, with its size on disk, or read again when nothing noted it, as a
   * takeover's laid-out files are.
   */
  private async whole(move: string, files: string, file: RecordFile): Promise<boolean> {
    const at = join(files, ...file.path.split("/"));
    if (!existsSync(at) || statSync(at).size !== file.size) return false;
    if (this.received.get(move)?.holds(file)) return true;
    return (await hashFile(at)) === file.sha256;
  }

  private async facts(): Promise<HomeMoveFacts> {
    const { homeData, arrivingDir, free } = this.options;
    const selfUpdate = await this.options.selfUpdate?.();
    return {
      appVersion: this.options.appVersion,
      freeBytes: freeAt(homeData, free),
      ...(oneDisk(arrivingDir, homeData) ? {} : { holdingFreeBytes: freeAt(arrivingDir, free) }),
      addresses: this.options.addresses().slice(0, 9),
      ownRecord: firstMateLivesIn(homeData),
      firstMateRunning: await this.firstMateRunning(),
      background: this.options.background,
      ...(selfUpdate === undefined ? {} : { selfUpdate }),
      secrets: { lock: this.options.lock !== undefined, own: keepsSecrets(homeData) },
      leftBytes: this.leftBytes(),
      ...(this.options.homeAtLogin ? { canStartAtLogin: true as const } : {}),
    };
  }

  private async receive(piece: {
    move: string;
    path: string;
    size: number;
    sha256: string;
    offset: number;
    data: string;
  }): Promise<{ complete: boolean }> {
    const dir = this.dirOf(piece.move);
    if (existsSync(join(dir, ARRIVED_FILE))) return { complete: true };
    const file = join(dir, ARRIVING_FILES, ...piece.path.split("/"));
    const bytes = Buffer.from(piece.data, "base64");
    if (piece.offset + bytes.length > piece.size) throw new Error("The piece runs past its file.");
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    // The first piece starts the file over: a file sent again after it changed is whole again.
    const handle = await open(file, piece.offset === 0 ? "w" : "r+", 0o600);
    try {
      if (bytes.length) await handle.write(bytes, 0, bytes.length, piece.offset);
      if (piece.offset + bytes.length >= piece.size) await handle.truncate(piece.size);
    } finally {
      await handle.close();
    }
    if (piece.offset + bytes.length < piece.size) return { complete: false };
    const sha = await hashFile(file);
    if (sha !== piece.sha256) throw new Error(`${piece.path} did not arrive whole.`);
    return { complete: true };
  }

  private arrive(order: {
    move: string;
    homeNumber: number;
    manifestSha256: string;
    signal?: AbortSignal;
  }): Promise<Arrived> {
    const running = this.arriving.get(order.move);
    if (running) return running;
    // The first mate started here listens at the same addresses.
    this.options.reach.close();
    // An arrive asked while its abandon runs waits for it, and then answers from what it left.
    const abandoning = this.abandoning.get(order.move);
    const arrived = (abandoning ? abandoning.catch(() => {}) : Promise.resolve())
      .then(() => this.arriveOnce(order))
      .finally(() => {
        this.arriving.delete(order.move);
        this.steps.delete(order.move);
        this.watchUndos();
      });
    this.arriving.set(order.move, arrived);
    return arrived;
  }

  /**
   * Puts the record in place and starts the first mate, or leaves this
   * computer as it was: anything that fails after its own record went aside
   * is undone before the refusal answers, and an arrive cut short by a
   * restart is undone when the old home asks again.
   */
  private async arriveOnce(order: {
    move: string;
    homeNumber: number;
    manifestSha256: string;
    signal?: AbortSignal;
  }): Promise<Arrived> {
    const signal = order.signal;
    signal?.throwIfAborted();
    const dir = this.dirOf(order.move);
    const arrivedFile = join(dir, ARRIVED_FILE);
    if (existsSync(arrivedFile))
      return this.arrivedAgain(
        order.move,
        JSON.parse(readFileSync(arrivedFile, "utf8")) as Arrived,
        signal,
      );
    if (existsSync(join(dir, ARRIVING_FILE))) {
      const settled = await this.settleStarting(order.move, !this.fromCopy.has(order.move), signal);
      if (settled) return settled;
      signal?.throwIfAborted();
      if (!(await this.undo(order.move)).done) throw new Error(STILL_UNDOING);
      throw new Error(CUT_SHORT);
    }
    if (await pathExists(join(dir, UNDONE_FILE))) throw new Error(CUT_SHORT);
    const files = join(dir, ARRIVING_FILES);
    const linesFile = join(files, HOME_MOVE_MANIFEST_LINES);
    const manifestFile = existsSync(linesFile) ? linesFile : join(files, HOME_MOVE_MANIFEST);
    if (!existsSync(manifestFile) || (await hashFile(manifestFile)) !== order.manifestSha256)
      throw new Error("The move's list of files did not arrive whole.");
    const reader = this.manifestOf(order.move) as ManifestReader;
    const manifest = reader.head;
    // A takeover's files were laid out here, and a move's noted as they arrived.
    if (existsSync(join(dir, RECEIVED_FILE))) this.receivedOf(order.move);
    const turn = turnTaker();
    // The list is counted first, so each step after says how far it is of all.
    let total = 0;
    for (const _file of reader.files()) {
      total += 1;
      await turn();
    }
    const step: HomeArriveStep = { phase: "check", done: 0, total };
    this.steps.set(order.move, step);
    for (const file of reader.files()) {
      // No sign-in is placed below, and a start may have cleared one from here (`clearArrivingSignIns`).
      if (!signInStays(file.path) && !(await this.whole(order.move, files, file)))
        throw new Error(`${file.path} did not arrive whole.`);
      step.done = (step.done ?? 0) + 1;
      await turn();
      signal?.throwIfAborted();
    }
    // What an earlier move left here is not this computer's own record: that one goes back first.
    for (const earlier of this.owed())
      if (earlier !== order.move && !(await this.undo(earlier)).done)
        throw new Error("This computer is still putting back what an earlier move changed.");
    const { homeData, homeDir, claudeDir } = this.options;
    const ownAddresses = this.options.addresses();
    const checked = manifest.checkedAddress;
    const addresses = [...new Set(checked ? [checked.at, ...ownAddresses] : ownAddresses)].slice(
      0,
      PAIRING_LINK_ALSO_MAX + 1,
    );
    if (!addresses.length) throw new Error("This computer has no address its devices could reach.");
    const state: Arriving = {
      aside: false,
      homeNumber: existsSync(join(homeData, "devices", HOME_NUMBER_FILE))
        ? readHomeNumber(join(homeData, "devices"))
        : null,
      clones: [],
      addresses,
      guarded: true,
      ...(this.fromCopy.has(order.move) ? { takeover: true as const } : {}),
    };
    const keep = () => keepArriving(dir, state);
    // From the arrival mark onward, finish or undo this local install even if reach closes.
    signal?.throwIfAborted();
    keep();
    try {
      // What this data folder held of a first mate of its own, the window's
      // own grant to another home and its local-only repository go aside:
      // nothing here is deleted.
      setAsideRecord(
        homeData,
        order.move,
        checked ? [...ALSO_ASIDE, ADDED_ADDRESS_PATH] : ALSO_ASIDE,
      );
      state.aside = true;
      keep();
      const placing: HomeArriveStep = { phase: "place", done: 0, total };
      this.steps.set(order.move, placing);
      for (const file of reader.files()) {
        placing.done = (placing.done ?? 0) + 1;
        if (signInStays(file.path)) continue;
        const landing = landingOf(file.path, homeData, claudeDir ?? join(homeDir, ".claude"));
        if (!landing || (file.path.startsWith("claude/") && !claudeDir)) continue;
        place(join(files, ...file.path.split("/")), landing);
        await turn();
      }
      // The old home's paths in its own form: a Windows home's on Linux or a Mac, or back (#1550).
      const fromSep = pathRulesOf(manifest.from.userData).sep;
      rewriteDatabases(homeData, [manifest.from.userData], homeData, fromSep);
      // The new home asks for each sign-in the old one had: none crossed.
      if (manifest.signIns) keepSignInsToAsk(homeData, manifest.name, manifest.signIns);
      for (const [index, project] of manifest.projects.entries()) {
        this.steps.set(order.move, {
          phase: "clone",
          done: index + 1,
          total: manifest.projects.length,
        });
        const to = await this.cloneProject(
          project,
          manifest,
          files,
          (clone) => {
            state.clones.push(clone);
            keep();
          },
          (pid) => {
            state.copying = { pid, at: Date.now() };
            keep();
          },
          this.fromCopy.has(order.move),
        );
        if (to !== project.path) rewriteDatabases(homeData, [project.path], to, fromSep);
      }
      const devices = join(homeData, "devices");
      writeHomeNumber(devices, order.homeNumber);
      if (checked && !ownAddresses.includes(checked.at)) {
        state.addingAddress = true;
        keep();
        // Install the route before the new first mate reads its pairing records. The old home
        // checked it with our joined key before handing over its first mate key.
        const added = new PairingAdded(
          devices,
          (file, value) => writePrivate(join(devices, file), `${JSON.stringify(value, null, 2)}\n`),
          this.options.log,
        );
        added.add(checked.at, checked.by, Date.now(), ownAddresses);
      }
      await this.handOver(order.move, state, keep);
      state.starting = true;
      const atLogin = this.options.homeAtLogin;
      // A takeover asks nothing of Start at login, and is no move to tell.
      if (atLogin && !this.fromCopy.has(order.move))
        state.login = {
          was: atLogin.get(),
          ...(manifest.startAtLogin === undefined ? {} : { asked: manifest.startAtLogin }),
        };
      keep();
      // Before the start: a first mate that runs already has its Start at login, and reads the
      // note its first Activity line comes from.
      if (state.login?.asked !== undefined) await this.setAtLogin(state.login.asked);
      if (state.login) this.tellMoved(manifest.name);
      await this.startHere(order.move);
    } catch (caught) {
      await this.undo(order.move);
      throw caught;
    }
    this.options.log(`the first mate moved here from ${manifest.name}`);
    return this.arrived(
      order.move,
      { addresses, started: true },
      state.handOver !== undefined,
      this.fromCopy.has(order.move) ? null : order.homeNumber,
    );
  }

  /**
   * An arrive asked again once it arrived, such as by an old home that slept
   * through the answer while this computer restarted: a first mate not
   * answering here is started again, since an arrival is only answered while
   * its first mate runs.
   */
  private async arrivedAgain(
    move: string,
    arrived: Arrived,
    signal?: AbortSignal,
  ): Promise<Arrived> {
    if (await this.firstMateRunning()) return arrived;
    signal?.throwIfAborted();
    await this.startHere(move);
    return arrived;
  }

  /** Starts the first mate here, or refuses the arrive; a start that throws is logged. */
  private async startHere(move: string): Promise<void> {
    this.steps.set(move, { phase: "starting" });
    let started = false;
    try {
      started = await this.options.startHome();
    } catch (caught) {
      this.options.log(`could not start the first mate here: ${String(caught)}`);
    }
    if (!started) throw new Error("This computer could not start the first mate.");
  }

  /** Where a project lands here: the same place under this home folder or data folder, else beside the others. */
  private landingOfProject(path: string, manifest: HomeMoveManifestHead): string {
    const { homeData, homeDir } = this.options;
    // The old home's paths read with its own rules, which may not be this computer's (#1550).
    const from = pathRulesOf(manifest.from.userData);
    const inside = (root: string) => {
      const rel = from.relative(root, path);
      return rel && !rel.startsWith("..") && !from.isAbsolute(rel) ? rel : null;
    };
    const underData = inside(manifest.from.userData);
    if (underData) return join(homeData, ...underData.split(from.sep));
    const underHome = inside(manifest.from.homeDir);
    if (underHome) return join(homeDir, ...underHome.split(from.sep));
    return join(homeData, "fleet", from.basename(path));
  }

  private async cloneProject(
    project: HomeMoveManifestHead["projects"][number],
    manifest: HomeMoveManifestHead,
    files: string,
    made: (clone: string) => void,
    copying: (pid: number) => void,
    fromRemotes = false,
  ): Promise<string> {
    let to = this.landingOfProject(project.path, manifest);
    // A folder already there is never written over: the project lands beside it.
    for (let n = 2; existsSync(to); n++)
      to = `${this.landingOfProject(project.path, manifest)}-${n}`;
    made(to);
    mkdirSync(dirname(to), { recursive: true });
    if (project.bundle) {
      const bundle = join(files, ...project.bundle.split("/"));
      await git(dirname(to), ["clone", bundle, to], {
        timeoutMs: 30 * 60_000,
        onStart: copying,
      });
      // Remove the clone's synthetic origin before restoring refs/remotes/origin/*.
      // Otherwise remote removal deletes the very tracking refs we just fetched.
      await git(to, ["remote", "remove", "origin"]);
      // No cleanup: nothing waits for one, and it could still be writing in this folder when a later
      // step fails and the undo removes it. The project's next fetch asks for it.
      await git(
        to,
        ["fetch", "--no-auto-maintenance", "--update-head-ok", bundle, "+refs/*:refs/*"],
        { timeoutMs: 30 * 60_000, onStart: copying },
      );
    } else if (
      fromRemotes &&
      project.remotes[0] &&
      (await cloned(project.remotes[0], to, copying))
    ) {
      // Taking over: cloned again from where it lives, with this computer's own sign-in.
    } else {
      if (fromRemotes && project.remotes.length)
        this.options.log(`could not clone ${project.path} again; it starts empty`);
      mkdirSync(to, { recursive: true });
      if (project.objectFormat || project.remotes.length)
        await initRepository(to, project.objectFormat, "project");
    }
    for (const remote of project.remotes)
      await git(to, ["remote", "add", remote.name, remote.url]).catch(() =>
        git(to, ["remote", "set-url", remote.name, remote.url]),
      );
    // Where each remote pushes, so a project set to push to a fork still does here.
    await placeMovedPushes(to, project.remotes);
    // A bundle carries each remote's HEAD as the commit it named, never as the branch:
    // name the branch again, as the old home had it, or the new home reads no default branch.
    if (project.bundle)
      for (const remote of project.remotes) {
        const ref = `refs/remotes/${remote.name}/HEAD`;
        if (remote.head)
          await git(to, ["symbolic-ref", ref, `refs/remotes/${remote.name}/${remote.head}`]).catch(
            () => "",
          );
        // From a home that sends no `head`, a plain commit left here would stay for good; with it
        // gone, the next `git fetch` (git 2.48 or later) names the branch again.
        else if (!(await git(to, ["symbolic-ref", "--quiet", ref]).catch(() => "")))
          await git(to, ["update-ref", "--no-deref", "-d", ref]).catch(() => "");
      }
    return to;
  }
}

/** Clones a project again from one of its remotes; false when it could not, leaving nothing. */
async function cloned(
  remote: { name: string; url: string },
  to: string,
  copying: (pid: number) => void,
): Promise<boolean> {
  try {
    await git(dirname(to), ["clone", "--origin", remote.name, remote.url, to], {
      timeoutMs: 30 * 60_000,
      onStart: copying,
    });
    return true;
  } catch {
    rmSync(to, { recursive: true, force: true });
    return false;
  }
}

/** Puts one arrived file in place, across disks when it must. */
function place(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  try {
    renameSync(from, to);
  } catch {
    copyFileSync(from, to);
  }
}

/**
 * The move's number an arrival waits for its old home to hear
 * (`UNHEARD_FILE`); one that cannot be read waits for the old home to drop
 * this computer instead.
 */
function numberUnheard(file: string): number {
  let read: { homeNumber?: unknown } | null;
  try {
    read = JSON.parse(readFileSync(file, "utf8")) as { homeNumber?: unknown } | null;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
  return typeof read?.homeNumber === "number" ? read.homeNumber : Number.POSITIVE_INFINITY;
}

/** Whether a first mate answers at this data folder's local door now. */
async function firstMateAnswers(doorDir: string): Promise<boolean> {
  const door = readLocalDoor(doorDir);
  if (!door) return false;
  const [host, port] = door.address.split(":");
  return new Promise((resolve) => {
    const socket = connect({ host, port: Number(port) });
    const done = (answers: boolean) => {
      socket.destroy();
      resolve(answers);
    };
    socket.setTimeout(1_000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}
