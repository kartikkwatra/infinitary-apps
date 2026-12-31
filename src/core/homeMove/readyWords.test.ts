import { inLanguage } from "@shared/i18n/current";
import { loadLanguage } from "@shared/i18n/load";
import { said } from "@shared/i18n/said";
import { beforeAll, describe, expect, it } from "vitest";
import { type TaskMoveOptions, taskMoveRefusal } from "./taskRefusal";
import { HOME_MOVE_WORDS } from "./words";

beforeAll(() => loadLanguage("de"));

const HANDLE = 'INF-1 "Fix the footer"';

describe("the Ready list's words", () => {
  it("keeps the English each line said before it came from the catalog", () => {
    const words = HOME_MOVE_WORDS;
    expect(words.notWork("Mac mini")).toBe(
      "Mac mini does not run work for your first mate, so your first mate cannot move there. Add it as a computer that runs work first.",
    );
    expect(words.outOfReach("Mac mini")).toBe(
      "Mac mini is out of reach or runs an older Infinitary that cannot take your first mate. Open Infinitary there and update it.",
    );
    expect(words.alreadyMoving).toBe("Your first mate is already moving.");
    expect(words.version("Mac mini", "0.8.1", "0.8.2")).toBe(
      "Mac mini runs Infinitary 0.8.1 and this computer runs 0.8.2. Update both to the same version first.",
    );
    expect(words.version("Mac mini", null, "0.8.2")).toBe(
      "Mac mini runs Infinitary of an unknown version and this computer runs 0.8.2. Update both to the same version first.",
    );
    expect(words.version("Mac mini", "0.8.1", null)).toBe(
      "Mac mini runs Infinitary 0.8.1 and this computer runs an unknown version. Update both to the same version first.",
    );
    expect(words.firstMateThere("Mac mini")).toBe(
      "A first mate of its own already runs on Mac mini. Quit Infinitary there first, or open it there as a window of this one.",
    );
    expect(words.noBackground("Mac mini")).toBe(
      "Mac mini cannot start your first mate in the background. Open Infinitary there once and try again.",
    );
    expect(words.noAddresses("Mac mini")).toBe(
      "Mac mini has no network address your other devices could reach it at.",
    );
    expect(words.taskStays(`${HANDLE} cannot move: its checks are running.`)).toBe(
      `${HANDLE} cannot move: its checks are running. Let it finish or stop it before moving your first mate.`,
    );
    expect(words.tasksMoveFirst(1, "Mac mini")).toBe(
      "One started task moves to Mac mini first, keeping its key, branch, files and record.",
    );
    expect(words.tasksMoveFirst(3, "Mac mini")).toBe(
      "3 started tasks move to Mac mini first, keeping their key, branch, files and record.",
    );
    expect(words.ownRecord("Mac mini")).toBe(
      "Mac mini keeps a first mate's record of its own. The move sets it aside there and deletes nothing.",
    );
    expect(words.signInAgain("Mac mini", ["Claude", "Codex", "GitHub"])).toBe(
      "You sign in to Claude, Codex and GitHub again on Mac mini. The move copies no sign-in, and your first mate there asks you for each one.",
    );
    expect(words.secrets("Mac mini")).toBe(
      "Your Secrets stay on this computer, sealed by its own keychain. Add them again on Mac mini after the move.",
    );
    expect(words.secretsGo("Mac mini")).toBe(
      "Your Secrets go along, sealed with Mac mini's own lock. Saved choices and approving devices start empty there, as after a restore.",
    );
    expect(words.integrations("Mac mini", ["Slack"])).toBe(
      "Slack is signed in on this computer only. Connect it again on Mac mini after the move.",
    );
    expect(words.integrations("Mac mini", ["Slack", "Notion"])).toBe(
      "Slack and Notion are signed in on this computer only. Connect them again on Mac mini after the move.",
    );
    expect(words.uncommitted("/code/website")).toBe(
      "/code/website has changes that are not committed. The move carries every commit and branch, and leaves these changes in the folder on this computer.",
    );
  });
});

describe("a started task's reason in the Ready list", () => {
  it("words a computer's refusal from its saved fact", () => {
    const read: TaskMoveOptions = {
      ok: true,
      from: "This computer",
      destinations: [
        {
          id: "mini",
          name: "Mac mini",
          unavailable: "Infinitary on Mac mini cannot take a started task yet. Update it first.",
          unavailableSaid: said("crewmateMoveNeedsUpdate", { computer: "Mac mini" }),
        },
      ],
    };
    expect(inLanguage("de", () => taskMoveRefusal(HANDLE, read, "mini"))).toEqual({
      movable: false,
      refusal: `${HANDLE} kann nicht umziehen: Infinitary auf Mac mini kann noch keine begonnene Aufgabe übernehmen. Aktualisiere es zuerst.`,
    });
    expect(taskMoveRefusal(HANDLE, read, "mini")).toEqual({
      movable: false,
      refusal: `${HANDLE} cannot move: Infinitary on Mac mini cannot take a started task yet. Update it first.`,
    });
  });

  it("words a task's own refusal from its saved fact", () => {
    const text = `${HANDLE} stays on Mac mini: Mac mini is out of reach. This computer holds none of its commits, so nothing could continue elsewhere. Wait for Mac mini to be back, or drop the task.`;
    const read: TaskMoveOptions = {
      ok: false,
      text,
      said: said("crewmateMoveNoCommits", { task: HANDLE, computer: "Mac mini" }),
    };
    expect(inLanguage("de", () => taskMoveRefusal(HANDLE, read, "mini"))).toEqual({
      movable: false,
      refusal: `${HANDLE} bleibt auf Mac mini: Mac mini ist außer Reichweite. Dieser Computer hat keinen ihrer Commits, deshalb könnte sie nirgendwo sonst weitermachen. Warte, bis Mac mini wieder da ist, oder gib die Aufgabe auf.`,
    });
    expect(taskMoveRefusal(HANDLE, read, "mini")).toEqual({ movable: false, refusal: text });
  });

  it("says a computer it may not move to cannot take it, and keeps one that stopped answering apart", () => {
    const read: TaskMoveOptions = {
      ok: true,
      from: "This computer",
      destinations: [
        {
          id: "studio",
          name: "Mac Studio",
          unavailable: "Mac Studio is out of reach.",
          unanswered: true,
        },
      ],
    };
    expect(inLanguage("de", () => taskMoveRefusal(HANDLE, read, "mini"))).toEqual({
      movable: false,
      refusal: `${HANDLE} kann nicht umziehen: der Computer kann sie nicht übernehmen.`,
    });
    expect(taskMoveRefusal(HANDLE, read, "studio")).toEqual({
      movable: false,
      refusal: `${HANDLE} cannot move: Mac Studio is out of reach.`,
      unanswered: true,
    });
  });

  it("shows a reason an older computer sent without its fact as it was given", () => {
    const read: TaskMoveOptions = {
      ok: true,
      from: "This computer",
      destinations: [{ id: "mini", name: "Mac mini", unavailable: "Mac mini is busy." }],
    };
    expect(inLanguage("de", () => taskMoveRefusal(HANDLE, read, "mini")).refusal).toBe(
      `${HANDLE} kann nicht umziehen: Mac mini is busy.`,
    );
  });

  it("moves a task the computer can take", () => {
    const read: TaskMoveOptions = {
      ok: true,
      from: "This computer",
      destinations: [{ id: "mini", name: "Mac mini" }],
    };
    expect(taskMoveRefusal(HANDLE, read, "mini")).toEqual({ movable: true });
  });
});
