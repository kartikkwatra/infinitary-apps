import * as m from "@shared/i18n/messages.generated";
import type { ResetAnswer } from "@shared/reset";
import { describe, expect, it } from "vitest";
import { answerResetCommand, RESET_USAGE, type ResetCommandSeams, resetCommand } from "./command";

/**
 * The reset command (docs/reset.md, "The reset command"): a reset that
 * starts with no window, which only the person at this computer can confirm,
 * so a shell an agent drives never wipes anything.
 */

function seams(overrides: Partial<ResetCommandSeams> = {}) {
  const steps: string[] = [];
  const base: ResetCommandSeams = {
    canConfirm: async () => true,
    holdFolder: async () => {
      steps.push("hold");
      return "held";
    },
    releaseFolder: () => steps.push("release"),
    reset: async (): Promise<ResetAnswer> => {
      steps.push("reset");
      return { outcome: "restarting" };
    },
    finish: async () => {
      steps.push("finish");
      return "done";
    },
  };
  return { steps, seams: { ...base, ...overrides } };
}

describe("the reset command", () => {
  it("is the word reset after the app's own arguments", () => {
    expect(resetCommand(["/app/Infinitary", "reset"], false)).toEqual([]);
    expect(resetCommand(["/app/Infinitary", "help"], false)).toBeNull();
  });

  it("confirms, lets the folder go, then wipes it and says it opens as just installed", async () => {
    const { steps, seams: s } = seams();
    expect(await answerResetCommand([], s)).toEqual({
      code: 0,
      out: `${m.resetCommandDone()}\n`,
      error: "",
    });
    expect(steps).toEqual(["hold", "reset", "release", "finish"]);
  });

  it("wipes nothing where the system cannot ask the person to confirm, and lets the folder go", async () => {
    for (const canConfirm of [async () => false, () => Promise.reject(new Error("none"))]) {
      const { steps, seams: s } = seams({ canConfirm });
      expect(await answerResetCommand([], s)).toMatchObject({
        code: 1,
        error: `${m.resetCommandNoConfirmation()}\n`,
      });
      expect(steps).toEqual(["hold", "release"]);
    }
  });

  it("asks nothing of the system while Infinitary runs on the folder", async () => {
    let asked = false;
    const { seams: s } = seams({
      holdFolder: async () => "running",
      canConfirm: async () => {
        asked = true;
        return true;
      },
    });
    expect(await answerResetCommand([], s)).toMatchObject({
      error: `${m.resetCommandRunning()}\n`,
    });
    expect(asked).toBe(false);
  });

  it("wipes nothing while Infinitary runs on the folder", async () => {
    const { steps, seams: s } = seams({ holdFolder: async () => "running" });
    expect(await answerResetCommand([], s)).toMatchObject({
      error: `${m.resetCommandRunning()}\n`,
    });
    expect(steps).toEqual([]);
  });

  // INF-19546 point 5, for outside issue #2897: a lock that failed is not Infinitary running.
  it("says why nothing could hold the folder, and wipes nothing", async () => {
    const { steps, seams: s } = seams({
      holdFolder: async () => ({ cannot: "/srv/tmp could not be written." }),
    });
    expect(await answerResetCommand([], s)).toEqual({
      code: 1,
      out: "",
      error: "/srv/tmp could not be written.\n",
    });
    expect(steps).toEqual([]);
  });

  it("wipes nothing when the person did not confirm, and lets the folder go", async () => {
    const { steps, seams: s } = seams({
      reset: async () => {
        steps.push("reset");
        return { outcome: "kept" };
      },
    });
    expect(await answerResetCommand([], s)).toMatchObject({ error: `${m.resetCommandKept()}\n` });
    expect(steps).toEqual(["hold", "reset", "release"]);
  });

  it("says the next start finishes it when another program holds the folder", async () => {
    const { seams: s } = seams({ finish: async () => "held" });
    expect(await answerResetCommand([], s)).toMatchObject({
      code: 1,
      error: `${m.resetHeldMessage()}. ${m.resetHeldDetail()}\n`,
    });
  });

  it("refuses extra words with its usage", async () => {
    const { steps, seams: s } = seams();
    expect(await answerResetCommand(["--yes"], s)).toEqual({
      code: 2,
      out: "",
      error: `${RESET_USAGE}\n`,
    });
    expect(steps).toEqual([]);
  });
});
