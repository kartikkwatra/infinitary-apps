import {
  type HomeFollower,
  type HomeUpdate,
  type HomeUpdateStops,
  homeUpdateOf,
} from "@shared/homeUpdate";
import * as m from "@shared/i18n/messages.generated";
import type { UpdateChannel, UpdateStatus } from "@shared/update";
import type { UpdateChecker } from "./updateChecker";

/**
 * An update a paired view started, run by the program that installs this
 * computer's copy: the first mate's own, or the window opened beside a first
 * mate a command started (docs/view.md, "Updating the first mate's
 * computer"). It runs the updater's own install unchanged, so the crew's work
 * is saved first and Update later lets it go, and keeps how it ended for the
 * next reading, since nobody waits on the install's own answer.
 */
export class AskedInstall {
  private problem: string | null = null;
  private from: string | undefined;
  private running = false;

  constructor(private readonly updates: UpdateChecker) {}

  /** Starts the offered update for `from`; one already under way goes on. */
  start(from?: string): void {
    if (this.running) return;
    this.running = true;
    this.problem = null;
    this.from = from;
    void this.updates
      .install()
      .then(
        (result) => {
          // Update later is no failure: the update waits, and the work carries on.
          if (!result.ok && !result.later) this.problem = result.problem;
        },
        (error: unknown) => {
          this.problem = error instanceof Error ? error.message : String(error);
        },
      )
      .finally(() => {
        this.running = false;
        this.from = undefined;
      });
  }

  /** Whether an update this started is still under way. */
  underWay(): boolean {
    return this.running;
  }

  /** Update later, as the update notice's own button. */
  later(): Promise<UpdateStatus> {
    return this.updates.later?.() ?? this.updates.getStatus();
  }

  /** The updater's status, with who started the update under way and how a failed one ended. */
  async status(): Promise<UpdateStatus> {
    const status = await this.updates.getStatus();
    // An update that moved on since, such as one started at this computer, ends the failed one's story.
    if (!this.running && movedOn(status)) this.problem = null;
    return {
      ...status,
      ...(this.running && this.from ? { askedFrom: this.from } : {}),
      ...(this.problem && !this.running && status.phase !== "error"
        ? { phase: "error" as const, problem: this.problem }
        : {}),
    };
  }
}

/**
 * The updater is downloading, installing or saving work: an update under way since.
 * A check, a staged copy and an error are where a failed update rests, so they keep its story.
 */
function movedOn(status: UpdateStatus): boolean {
  return (
    status.phase === "downloading" || status.phase === "installing" || status.work !== undefined
  );
}

/** The window opened beside a first mate a command started, which installs this Mac's copy. */
export type UpdatingWindow = {
  open: () => boolean;
  /** Asks the window one step of its own update; rejects when it is gone. */
  ask: (step: "status" | "install" | "later" | "check", from?: string) => Promise<UpdateStatus>;
  /** Asks the window to follow another channel; rejects when it is gone or refuses. */
  channel: (next: UpdateChannel) => Promise<UpdateStatus>;
  /** Whether the open window answers a check and a channel change: one from before never does. */
  checks: () => boolean;
  /** Opens the window beside the first mate, where this computer can. */
  start?: () => void;
};

export type HomeUpdatesOptions = {
  updates: UpdateChecker;
  /**
   * Present where the window installs the update (a Mac whose first mate a
   * command started): every step is asked of it, and it is opened first
   * when it is closed.
   */
  window?: UpdatingWindow;
  /** What an update would stop here now. */
  stops: () => HomeUpdateStops;
  /** Every computer that follows this computer's version, the asking view's own marked. */
  followers?: (asker?: string) => HomeFollower[];
  /** Tells this computer's own window that a view started the update (`inf:update:asked`). */
  asked?: (from: string) => void;
  /** How long a window that was opened has to say it is here. */
  windowWaitMs?: number;
  /** How often the opened window is looked for meanwhile. */
  windowEveryMs?: number;
};

/** How long an opened window has to say it is here before the update says it did not start. */
const WINDOW_WAIT_MS = 60_000;
const WINDOW_EVERY_MS = 500;

/**
 * This computer's own update, as any paired view reads, starts and lets it
 * go (`inf:home-update:*`). It offers only what the Version row here offers:
 * a copy that updates through Homebrew, an unconfirmed one, or one whose
 * installer asks for a password says why and offers nothing from afar.
 */
export function createHomeUpdates(options: HomeUpdatesOptions): {
  status: (asker?: string) => Promise<HomeUpdate>;
  install: (from?: string) => Promise<HomeUpdate>;
  later: () => Promise<HomeUpdate>;
  /** Reads the release source now, as this computer's own Check for updates does. */
  check: (asker?: string) => Promise<HomeUpdate>;
  /** Sets this computer's update channel, as its own Update channel row does. */
  channel: (next: UpdateChannel, asker?: string) => Promise<HomeUpdate>;
  /** This first mate's own update status, naming the view that started one under way. */
  own: () => Promise<UpdateStatus>;
} {
  const asked = new AskedInstall(options.updates);
  const window = options.window;
  /** The window is being opened to install the update for this view. */
  let starting: string | null = null;
  let problem: string | null = null;

  const read = async (): Promise<UpdateStatus> => {
    if (!window) return asked.status();
    // A closed window cannot say how its update stands: this first mate reads the same
    // installation and channel, and nothing is under way without the window.
    if (!window.open()) return options.updates.getStatus();
    try {
      return await window.ask("status");
    } catch {
      return options.updates.getStatus();
    }
  };

  /** The open window is from before it took a channel change, so none is made from afar. */
  const windowTooOld = () => window?.open() === true && !window.checks();

  const said = (status: UpdateStatus, asker?: string): HomeUpdate => {
    const install = status.install;
    const fromAfar = install !== undefined && !install.asksPassword;
    const at = homeUpdateOf(status, options.stops(), {
      fromAfar,
      why:
        install?.asksPassword === true
          ? m.viewHomeUpdateAsksPassword()
          : (status.problem ??
            (status.nixConfiguration ? m.updateNixConfiguration() : m.viewHomeUpdateAtComputer())),
      starting: starting !== null || asked.underWay(),
      problem,
    });
    const followers = options.followers?.(asker);
    // One line run once at that computer lets it install with no password, and Update from here.
    return {
      ...at,
      ...(install?.asksPassword === true && status.passwordFree?.on === false
        ? { passwordLine: status.passwordFree.line }
        : {}),
      ...(followers ? { followers } : {}),
      ...(windowTooOld() ? { channelChoice: false } : {}),
    };
  };

  const status = async (asker?: string) => said(await read(), asker);

  /** Opens the window and waits for it to say it is here; false when it did not come. */
  const windowHere = async (target: UpdatingWindow): Promise<boolean> => {
    if (target.open()) return true;
    if (!target.start) return false;
    target.start();
    const until = Date.now() + (options.windowWaitMs ?? WINDOW_WAIT_MS);
    while (Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, options.windowEveryMs ?? WINDOW_EVERY_MS));
      if (target.open()) return true;
    }
    return false;
  };

  const install = async (from?: string): Promise<HomeUpdate> => {
    const before = said(await read());
    // Only what the Version row here offers, and nothing twice.
    if (before.step !== "offered" && before.step !== "failed") return before;
    if (before.offered === null) return before;
    problem = null;
    if (!window) {
      asked.start(from);
      if (from) options.asked?.(from);
      return status();
    }
    if (window.open()) {
      await window.ask("install", from).catch(() => {});
      return status();
    }
    if (starting !== null) return before;
    starting = from ?? "";
    void windowHere(window)
      .then(async (here) => {
        if (!here) {
          problem = m.viewHomeUpdateNoWindow();
          return;
        }
        await window.ask("install", from);
      })
      .catch((error: unknown) => {
        problem = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        starting = null;
      });
    return status();
  };

  const later = async (): Promise<HomeUpdate> => {
    if (!window) return said(await asked.later());
    if (window.open()) return said(await window.ask("later").catch(() => read()));
    return status();
  };

  // An open window installs the copy from its own reading of the releases and the channel, so it
  // is the one asked: a check or a channel change made only here would leave it offering the old.
  const check = async (asker?: string): Promise<HomeUpdate> => {
    if (window?.open() && window.checks()) return said(await window.ask("check"), asker);
    const checked = await options.updates.checkNow();
    return window ? said(checked, asker) : status(asker);
  };

  const channel = async (next: UpdateChannel, asker?: string): Promise<HomeUpdate> => {
    const current = await read();
    // Only where this computer's own Update channel row offers the choice.
    if (
      current.channelChoice !== true ||
      current.channelLock !== undefined ||
      !options.updates.setChannel ||
      windowTooOld()
    )
      return status(asker);
    // The window first, since it refuses a change while it installs; then the updater here,
    // which answers for this computer once the window closes.
    if (window?.open()) await window.channel(next);
    await options.updates.setChannel(next);
    return status(asker);
  };

  return { status, install, later, check, channel, own: () => asked.status() };
}
