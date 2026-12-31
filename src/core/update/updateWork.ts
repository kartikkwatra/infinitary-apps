import type { UpdateStatus, UpdateWork } from "@shared/update";
import { UPDATE_SAVE_LIMIT_MS } from "@shared/workUpdate";

/**
 * How a save for an update ended; `let-go` only from a first mate older
 * than the cut at the save's limit (`UPDATE_SAVE_LIMIT_MS`), whose own
 * limit let its update go, read as Update later.
 */
export type UpdateSaveEnd = "saved" | "withdrawn" | "let-go";

/**
 * What an update of this computer's own copy asks of the crew's work here
 * (docs/alpha.md, "Saving work before an update"); the core's crew answers
 * it (`CrewUpdates.saveForUpdate`). An app with no crew of its own, such
 * as one controlling another computer, has none and saves nothing.
 */
export type CrewWorkForUpdate = {
  /**
   * Stops every turn running here where nothing is lost, telling `waiting`
   * which tasks' running work it waits for; past the save's limit it cuts
   * each turn still running. `withdrawn` once `signal` aborts first.
   */
  save: (options: {
    signal: AbortSignal;
    waiting: (tasks: string[], until?: number) => void;
  }) => Promise<UpdateSaveEnd>;
  /**
   * The save's limit is counted where the work is, which says when it
   * passes through `waiting`: until then, no deadline is shown.
   */
  limitThere?: boolean;
  /** The copy was not replaced: the work it stopped carries on. */
  release: () => void;
  /** The tasks whose turn an update stopped that have not started again, by title. */
  resuming: () => string[];
};

/**
 * The words the end of this program would lose, in any window it answers
 * (`UnsentWords`, docs/alpha.md, "Words not yet sent"): a dictation still
 * recording or becoming words, and words written and not yet sent.
 */
export type WordsForUpdate = {
  left: () => boolean;
  /** Calls `sent` each time no window holds any longer; answers its stop. */
  onSent: (sent: () => void) => () => void;
};

export type UpdateSaving = {
  status: () => UpdateWork | undefined;
  /**
   * Waits until no window holds words not yet sent, then saves the crew's
   * work for the update; false when Update later let the update go first.
   * Words begun while the work was saved are waited for too, the crew
   * carrying on meanwhile. Past its limit the save cuts what still runs and
   * is saved. An update that follows another computer (`followed`) waits
   * for no words here: it lets itself go and tries again by its own rule
   * (./appFollowsHome.ts).
   */
  save: (options?: { followed?: boolean }) => Promise<boolean>;
  /**
   * Asked right before this program ends, after the copy was replaced or
   * handed over: true while no window holds words, and otherwise once the
   * update waited and saved again; false when Update later let it go.
   */
  stillSaved: () => Promise<boolean>;
  /** Whether a window holds words not yet sent now. */
  wordsLeft: () => boolean;
  /** Update later: lets the update go while work is being saved; false when none is. */
  later: () => boolean;
  /** The update did not replace the copy after its work was saved: the work carries on. */
  release: () => void;
};

export function createUpdateSaving(
  work: CrewWorkForUpdate | undefined,
  now: () => number = Date.now,
  words?: WordsForUpdate,
): UpdateSaving {
  type Saving = {
    controller: AbortController;
    tasks: string[];
    until: number | undefined;
    /** Waiting for words not yet sent, with no crew's work held. */
    words: boolean;
  };
  let saving: Saving | undefined;
  // Saved and not let go: the copy is being replaced, and nothing resumes yet.
  let saved = false;
  const wordsLeft = () => words?.left() ?? false;

  /** Resolves true once no window holds words, false once Update later lets the update go. */
  function wordsSent(own: Saving): Promise<boolean> {
    const { signal } = own.controller;
    return new Promise((resolve) => {
      const settle = () => {
        if (!signal.aborted && wordsLeft()) return;
        stop?.();
        signal.removeEventListener("abort", settle);
        resolve(!signal.aborted);
      };
      const stop = words?.onSent(settle);
      signal.addEventListener("abort", settle);
      settle();
    });
  }

  async function saveWork(own: Saving): Promise<boolean> {
    if (!work) return true;
    // The crew counts the same limit from this same moment (`CrewUpdates.saveForUpdate`).
    own.until = work.limitThere ? undefined : now() + UPDATE_SAVE_LIMIT_MS;
    const outcome = await work.save({
      signal: own.controller.signal,
      waiting: (tasks, until) => {
        own.tasks = tasks;
        if (work.limitThere) own.until = until;
      },
    });
    return outcome === "saved";
  }

  function release(): void {
    saved = false;
    work?.release();
  }

  async function save(options?: { followed?: boolean }): Promise<boolean> {
    if (saving) return false;
    const held = () => !options?.followed && wordsLeft();
    const own: Saving = {
      controller: new AbortController(),
      tasks: [],
      until: undefined,
      words: false,
    };
    saving = own;
    try {
      for (;;) {
        if (held()) {
          own.words = true;
          own.tasks = [];
          own.until = undefined;
          if (!(await wordsSent(own))) return false;
          own.words = false;
        }
        saved = await saveWork(own);
        if (!saved || !held()) return saved;
        // Nobody knows how long the person writes: the crew carries on until they are done.
        release();
      }
    } finally {
      if (saving === own) saving = undefined;
    }
  }

  return {
    status: () => {
      if (saving)
        return {
          state: "saving",
          tasks: saving.tasks,
          ...(saving.until !== undefined ? { until: saving.until } : {}),
          ...(saving.words ? { words: true as const } : {}),
        };
      if (saved || !work) return undefined;
      const tasks = work.resuming();
      return tasks.length > 0 ? { state: "resuming", tasks } : undefined;
    },
    save,
    stillSaved: async () => {
      if (!wordsLeft()) return true;
      release();
      return save();
    },
    wordsLeft,
    later: () => {
      if (!saving) return false;
      saving.controller.abort();
      // Let go now: the status that answers Update later no longer saves.
      saving = undefined;
      return true;
    },
    release,
  };
}

export function withUpdateWork(status: UpdateStatus, saving: UpdateSaving): UpdateStatus {
  const work = saving.status();
  return { ...status, ...(work ? { work } : {}) };
}

/** The core's crew (`CrewUpdates`) as this computer's work for an update. */
export function crewWorkFor(updates: {
  saveForUpdate: CrewWorkForUpdate["save"];
  releaseUpdate: () => void;
  resumingAfterUpdate: () => string[];
}): CrewWorkForUpdate {
  return {
    save: (options) => updates.saveForUpdate(options),
    release: () => updates.releaseUpdate(),
    resuming: () => updates.resumingAfterUpdate(),
  };
}
