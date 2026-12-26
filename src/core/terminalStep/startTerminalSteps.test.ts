import type { CaptainAction } from "@shared/requiredActions";
import { describe, expect, it } from "vitest";
import { asAView } from "../askedFromAView";
import { startTerminalSteps } from "./startTerminalSteps";

// docs/required-actions.md, "Opening it": a computer that runs work says when
// its terminal started; one from before that request cannot, so its thread
// keeps hearing that it opened as the order goes.
async function linesBeforeItEnds(changes: string[]): Promise<string[]> {
  const action = {
    requirements: [{ action: { title: "Rebuild", terminal: { command: "true", on: ["dev-1"] } } }],
    generation: 2,
    state: "deferred",
    cardId: "card-rebuild",
    presentedGeneration: 2,
  } as unknown as CaptainAction;
  const said: string[] = [];
  const steps = startTerminalSteps({
    homeName: () => "Studio",
    tasks: {
      get: () => ({ key: "INF-7", status: "open", delivery: { captainAction: action } }),
      listOpen: () => [],
      delivery: {
        terminalComputers: { set: () => {} },
        captainActionReady: () => true,
        deferCaptainAction: () => true,
      },
    } as never,
    supervisor: {
      cards: { addMessage: (_card: string, _from: string, text: string) => said.push(text) },
      hostOps: { setTerminalSteps: () => {} },
    } as never,
    devices: { list: () => [{ id: "dev-1", name: "Build box", kind: "mac" }] as never },
    workDevices: {
      version: () => ({ changes }) as never,
      ask: () => new Promise(() => {}),
    },
    standIns: {},
    tell: () => {},
  });
  const press = JSON.stringify({ task: "task-1", generation: 2, on: ["dev-1"] });
  // Pressed in the window on Build box, which paired as a view from there.
  asAView(() => expect(steps.check(press, "task-1")).toBeUndefined(), { view: "dev-1" });
  void steps.start(press);
  await Promise.resolve();
  return said;
}

describe("a step sent to a computer that runs work", () => {
  it("waits for that computer's word, or says it opened at once for an older one", async () => {
    expect(await linesBeforeItEnds(["terminal-step", "terminal-step-opened"])).toEqual([]);
    expect(await linesBeforeItEnds(["terminal-step"])).toEqual([
      "Opened in your terminal on Build box. Nothing runs until you press Return there.",
    ]);
  });
});
