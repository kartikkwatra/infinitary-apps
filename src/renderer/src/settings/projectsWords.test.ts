import type { BatchHold } from "@shared/batches";
import { checksLead } from "@shared/checkListWords";
import { namedCheck } from "@shared/checkNames";
import { englishOf } from "@shared/i18n/said";
import { AUTOMATIC_COMPUTER } from "@shared/placement";
import type { RepoView } from "@shared/repos";
import { describe, expect, it } from "vitest";
import {
  BATCH_HOLD_WORDS,
  heldChecksList,
  PROJECT_ROW_WORDS,
  projectRowWords,
} from "./projectsWords";

// INF-1495, the captain's approved direction A: a closed project row says only
// what differs from a new project. The rows below are the shapes the captain's
// own Settings -> Projects showed when they asked for a cleaner tab.
const FOLDER = "/Users/kunchen/Library/Application Support/infinitary/fleet";

const cloned: RepoView = {
  id: "repo-infinitary",
  name: "infinitary",
  path: `${FOLDER}/infinitary`,
  setupKind: "clone",
  kind: "project",
  origin: "https://github.com/infinitary-labs/infinitary.git",
  host: { kind: "github", name: "github.com" },
  delivery: "direct-pr",
  autonomy: false,
  rigor: "standard",
  runsOn: AUTOMATIC_COMPUTER,
};

describe("projectRowWords", () => {
  it("says nothing for a project set up the way a new cloned one is", () => {
    expect(projectRowWords(cloned, FOLDER, "automatically")).toEqual([]);
    expect(projectRowWords({ ...cloned, rigor: null }, FOLDER, null)).toEqual([]);
  });

  it("names each way a project differs, in the row's order", () => {
    const infra = {
      ...cloned,
      path: `${FOLDER}/infinitary-infra`,
      delivery: "local-only" as const,
      autonomy: true,
      rigor: "reviewed" as const,
      runsOn: "device-mini",
    };
    expect(projectRowWords(infra, FOLDER, "on Mac mini")).toEqual([
      PROJECT_ROW_WORDS.localMerge,
      PROJECT_ROW_WORDS.mergesOnItsOwn,
      PROJECT_ROW_WORDS.careful,
      PROJECT_ROW_WORDS.runs("on Mac mini"),
    ]);
    expect(projectRowWords({ ...cloned, rigor: "quick" }, FOLDER, null)).toEqual([
      PROJECT_ROW_WORDS.quick,
    ]);
    // INF-2114: Require pull request checks off is a way the project differs.
    expect(projectRowWords({ ...cloned, noChecks: { at: 1 } }, FOLDER, null)).toEqual([
      PROJECT_ROW_WORDS.noChecks,
    ]);
    // A plain Git host runs no checks at all, so its row has nothing to say about them.
    const plain = { ...cloned, host: { kind: "git" as const, name: "git.example.org" } };
    expect(projectRowWords({ ...plain, noChecks: { at: 1 } }, FOLDER, null)).toEqual([]);
  });

  // The approved plan on INF-18770: a container is the choice that differs from a new project.
  it("says which container a project's commands run in, and nothing for a working copy", () => {
    expect(projectRowWords({ ...cloned, runsIn: "container" }, FOLDER, null)).toEqual([
      "commands in Apple container",
    ]);
    expect(projectRowWords({ ...cloned, runsIn: null }, FOLDER, null)).toEqual([]);
  });

  it("calls a project outside the projects folder linked, and one beside it by name is not inside", () => {
    expect(projectRowWords({ ...cloned, path: "/Users/kunchen/code/notes" }, FOLDER, null)).toEqual(
      [PROJECT_ROW_WORDS.linked],
    );
    expect(projectRowWords({ ...cloned, path: `${FOLDER}-old/infinitary` }, FOLDER, null)).toEqual([
      PROJECT_ROW_WORDS.linked,
    ]);
    // Until the folder is read, nothing is called linked.
    expect(projectRowWords({ ...cloned, path: "/Users/kunchen/code/notes" }, null, null)).toEqual(
      [],
    );
  });

  it("reads the personal workspace as building in place and nothing else", () => {
    const personal = {
      ...cloned,
      kind: "personal" as const,
      path: `${FOLDER}/personal`,
      origin: null,
      delivery: "local-only" as const,
      autonomy: true,
      runsOn: null,
    };
    expect(projectRowWords(personal, FOLDER, null)).toEqual([PROJECT_ROW_WORDS.personal]);
  });
});

// Intent: a defect found while fixing #1941: Settings titled a batch held because the host never
// confirmed its merge "a project setting blocks the merge" and said "the merge was refused". It
// says the merge was not confirmed; a merge the host did refuse keeps the host's words.
describe("a held batch whose merge the host never confirmed, in Settings", () => {
  const HEAD = "9f1e2d3c4b5a69788796a5b4c3d2e1f0a9b8c7d6";

  it("says the merge was not confirmed, never refused or blocked by a setting", () => {
    const hold = {
      at: 2_000,
      head: HEAD,
      reason: "merge-way" as const,
      checks: [],
      detail:
        "GitHub did not confirm the merge and the pull request is still open there. Nothing was sent again: Try again sends a new merge.",
      unconfirmed: true as const,
    };
    expect(BATCH_HOLD_WORDS.heldTitle("setting", true)).toBe(
      "Batch held: its merge was not confirmed",
    );
    expect(BATCH_HOLD_WORDS.summary(hold, "12:03 PM", 2)).toBe(
      "Held since 12:03 PM: its checks passed, but the merge was not confirmed where the project lives, and the pull request is still open there. Nothing was sent again: Try again sends a new merge.",
    );
  });

  it("keeps the host's own words for a merge it refused", () => {
    const hold = {
      at: 2_000,
      head: HEAD,
      reason: "merge-way" as const,
      checks: [],
      detail: "Commits must have verified signatures.",
    };
    expect(BATCH_HOLD_WORDS.summary(hold, "12:03 PM", 2)).toBe(
      "Held since 12:03 PM: the merge was refused where the project lives: Commits must have verified signatures.",
    );
  });
});

// Intent: INF-23273, "Hold the batch and name the check that skipped", and the project's rule that
// a line never lists check names (`namedCheck`): the fold under it does.
describe("a batch held for what did not run on its newly named branch, in Settings", () => {
  const holdFor = (...names: string[]): BatchHold => ({
    at: 2_000,
    head: "9f1e2d3c4b5a69788796a5b4c3d2e1f0a9b8c7d6",
    reason: "checks",
    checks: names.map((name) => `${name} (skipped)`),
    notRun: names,
    notStarted: { checks: names, branch: "acme/batch-3f9c21d7", before: "infinitary-batch/" },
  });
  const summary = (...names: string[]) =>
    BATCH_HOLD_WORDS.summary(holdFor(...names), "12:03 PM", 2);

  it("names the one check, its branch and the earlier name", () => {
    expect(summary("Browser tests (Linux)")).toBe(
      "Held since 12:03 PM: Browser tests (Linux) did not run on this batch's branch, acme/batch-3f9c21d7. The last batch's branch started with infinitary-batch/, so a rule may still name that. Add the new name to the rule, then try again.",
    );
  });

  it("only counts several", () => {
    expect(summary("Build (Linux)", "Browser tests (Linux)", "Unit tests (Linux)")).toBe(
      "Held since 12:03 PM: 3 checks did not run on this batch's branch, acme/batch-3f9c21d7. The last batch's branch started with infinitary-batch/, so a rule may still name that. Add the new name to the rule, then try again.",
    );
  });

  it("says beside several that they did not pass, never that they failed", () => {
    const red = heldChecksList(
      holdFor("Build (Linux)", "Browser tests (Linux)", "Unit tests (Linux)"),
    );
    expect(red).toEqual({
      failed: [],
      cancelled: [],
      unknown: [
        "Build (Linux) (skipped)",
        "Browser tests (Linux) (skipped)",
        "Unit tests (Linux) (skipped)",
      ],
    });
    expect(red && englishOf(checksLead(namedCheck(red)))).toBe("3 checks did not pass");
  });
});
