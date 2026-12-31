import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createMacUpdateChecker, type MacUpdateDriver } from "./macUpdates";
import { releaseSource } from "./releaseSource";
import { UnsentWords } from "./unsentWords";
import { buildDownloadUrl, buildUpdateTarget } from "./updateChannels";
import { createUpdateChecker, type InstalledUpdateChecker } from "./updateChecker";
import { type CrewWorkForUpdate, createUpdateSaving } from "./updateWork";

// Intent: outside issue #3530, "an app update the person started never replaces or
// restarts the app while a dictation is still recording or its words are not yet safe, so the
// spoken message is not lost".
//
// Rule: an update the person started never begins to replace the app's copy, and never ends the
// app, while a window holds a dictation or words not yet sent; once none does it goes on, unless
// Update later let it go. The crew's work carries on while the update waits for words.
//
// Bounded check: every order of one press, up to two stretches of words in a window, each end of
// the crew's save, each end of the replacement and at most one Update later, on the real Mac
// checker and the real checker Linux and Windows share. The crew, the Mac driver and the
// installer are stand-ins that keep the real ones' promises: a save an Update later cuts ends
// withdrawn, the driver asks before it stages and again before it quits (src/main/host/
// macUpdates.ts), and an installer asks before it replaces and again before it ends the app
// (linuxInstall.test.ts and windowsInstall.test.ts hold the real ones to it). Not reached: a
// failed save or installer, two windows at once, and the app's own shutdown after the last ask.

const STEPS = [
  "press",
  "words begin",
  "words sent",
  "crew saved",
  "copy replaced",
  "Update later",
] as const;
type Step = (typeof STEPS)[number];
const STRETCHES = 2;

const VERSION = "0.6.3";

type Computer = {
  words: UnsentWords;
  /** Notes what the update did, which unsent words must not be there for. */
  act: (what: "replaces the copy" | "ends the app") => void;
  /** Waits until the walk ends the replacement. */
  replaced: () => Promise<void>;
};
type System = {
  name: string;
  checker: (computer: Computer, work: CrewWorkForUpdate) => InstalledUpdateChecker;
};

const mac: System = {
  name: "the Mac's own update",
  checker: ({ words, act, replaced }, work) => {
    const driver: MacUpdateDriver = {
      installation: { kind: "direct" },
      check: async () => ({ version: VERSION, releaseUrl: releaseSource.releaseUrl(VERSION) }),
      download: async () => {},
      install: async (_version, stillWanted) => {
        if (stillWanted?.() === false) return "unstaged";
        act("replaces the copy");
        await replaced();
        if (stillWanted?.() === false) return "staged";
        act("ends the app");
      },
    };
    return createMacUpdateChecker({
      currentVersion: "0.6.2",
      dataRoot,
      driver,
      releasesUrl: releaseSource.releasesUrl,
      openExternal: () => {},
      saving: createUpdateSaving(work, Date.now, words),
    });
  },
};

const RELEASE = buildUpdateTarget({
  version: VERSION,
  assetName: `Infinitary-${VERSION}-universal.zip`,
  sha256: "a".repeat(64),
  sourceCommit: "c".repeat(40),
});
const builds = {
  schemaVersion: 1,
  channels: {
    stable: {
      version: VERSION,
      releaseUrl: RELEASE.releaseUrl,
      sourceCommit: RELEASE.sourceCommit,
      systems: {
        linux: {
          x64: {
            deb: {
              url: buildDownloadUrl(VERSION, `infinitary-${VERSION}-linux-amd64.deb`),
              sha256: "b".repeat(64),
            },
          },
        },
      },
    },
  },
};
const linux: System = {
  name: "the update Linux and Windows share",
  checker: ({ words, act, replaced }, work) =>
    createUpdateChecker({
      currentVersion: "0.6.2",
      channel: () => "stable",
      linux: { chip: "x64", package: "deb" },
      buildsUrl: "https://builds.example.invalid/infinitary-builds.json",
      fetchImpl: (async () => Response.json(builds)) as typeof fetch,
      openExternal: () => {},
      installLinux: async (_plan, beforeReplace, beforeEnd) => {
        await beforeReplace?.();
        act("replaces the copy");
        await replaced();
        await beforeEnd?.();
        act("ends the app");
      },
      saving: createUpdateSaving(work, Date.now, words),
    }),
};

let dataRoot = "";

/** Every answer a step sets off is in memory, so it lands within a few turns of the promise queue. */
const settle = async () => {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
};

/** One update on one computer, walked step by step. */
function computer(system: System) {
  const words = new UnsentWords();
  const broken: string[] = [];
  let holding = false;
  let stretches = 0;
  let ended = false;
  let pressed: Promise<unknown> | undefined;
  let answer: { ok: boolean; later?: true } | undefined;
  let letGo = false;
  /** Update later was pressed with nothing left to let go, so it is not tried again. */
  let laterTooLate = false;
  let endSave: (() => void) | undefined;
  let endReplacement: (() => void) | undefined;
  let crewHeld = false;
  const work: CrewWorkForUpdate = {
    save: ({ signal }) =>
      new Promise((resolve) => {
        const end = (outcome: "saved" | "withdrawn") => {
          endSave = undefined;
          crewHeld = outcome === "saved";
          resolve(outcome);
        };
        endSave = () => end("saved");
        signal.addEventListener("abort", () => end("withdrawn"), { once: true });
      }),
    release: () => {
      crewHeld = false;
    },
    resuming: () => [],
  };
  const updates = system.checker(
    {
      words,
      act: (what) => {
        if (holding) broken.push(`${what} over unsent words`);
        if (what === "ends the app") ended = true;
      },
      replaced: () =>
        new Promise((resolve) => {
          endReplacement = () => {
            endReplacement = undefined;
            resolve();
          };
        }),
    },
    work,
  );
  const waits = async () => (await updates.getStatus()).work;
  const next = (): Step[] => {
    if (answer) return [];
    return [
      ...(pressed ? [] : ["press" as const]),
      ...(holding
        ? ["words sent" as const]
        : stretches < STRETCHES
          ? ["words begin" as const]
          : []),
      ...(endSave ? ["crew saved" as const] : []),
      ...(endReplacement ? ["copy replaced" as const] : []),
      ...(pressed && !letGo && !laterTooLate ? ["Update later" as const] : []),
    ];
  };
  const take = async (step: Step) => {
    if (step === "press") {
      pressed = updates.install().then((said) => {
        answer = said as typeof answer;
      });
      // The press reads the release source and its saved channel first.
      await vi.waitFor(async () => expect((await waits())?.state).toBe("saving"), { interval: 1 });
    } else if (step === "words begin" || step === "words sent") {
      holding = step === "words begin";
      if (holding) stretches += 1;
      words.say("window", holding);
    } else if (step === "crew saved") endSave?.();
    else if (step === "copy replaced") endReplacement?.();
    else {
      const waited = (await waits())?.state === "saving";
      await updates.later?.();
      if (waited) letGo = true;
      else laterTooLate = true;
    }
    await settle();
    if ((await waits())?.words && crewHeld) broken.push("holds the crew while it waits for words");
  };
  return {
    take,
    next,
    broken,
    facts: () => ({ ended, answer, letGo, crewHeld }),
  };
}

/** Takes these steps on a fresh computer. */
async function walk(system: System, path: readonly Step[]) {
  const at = computer(system);
  for (const step of path) await at.take(step);
  return at;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each([mac, linux])("$name and words not yet sent", (system) => {
  it("replaces and ends nothing over them, and goes on once they are sent, in every order", async () => {
    dataRoot = scratchDir("inf-update-words-");
    let orders = 0;
    const waited = new Set<Step>();
    const explore = async (path: Step[]): Promise<void> => {
      const at = await walk(system, path);
      const after = path.join(", ");
      if (at.broken.length > 0)
        expect.fail(`The update ${at.broken.join(" and ")}\nafter ${after}`);
      const steps = at.next();
      if (steps.length === 0) {
        orders += 1;
        const { ended, answer, letGo, crewHeld } = at.facts();
        // It ended the app, or Update later let it go; nothing else stops it.
        expect({ ended, ok: answer?.ok }, after).toEqual({ ended: !letGo, ok: !letGo });
        if (letGo) expect(crewHeld, after).toBe(false);
        return;
      }
      for (const step of steps) {
        if (path.at(-1) === "words begin") waited.add(step);
        await explore([...path, step]);
      }
    };
    await explore([]);
    // Words begin at every point of the update: before the press, in the save and in the replacement.
    expect([...waited].sort()).toEqual(
      ["Update later", "copy replaced", "crew saved", "press", "words sent"].sort(),
    );
    expect(orders).toBeGreaterThan(100);
  }, 60_000);
});
