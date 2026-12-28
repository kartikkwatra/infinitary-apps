import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { focusRails } from "./focusRails";
import { useShellStore } from "./store";
import { resetShell } from "./storeTestKit";

// The ask: an option to see the side panels in focus mode. The rule
// (docs/project-focus.md, "Focus mode"): the panels are closed exactly while
// focus is on, the choice to keep them is off, and no panel has been asked for
// since focus came on or since the captain last pressed the control.

const ACTIONS = [
  "focus",
  "a panel's command",
  "the control",
  "the saved choice changes elsewhere",
] as const;
type Action = (typeof ACTIONS)[number];
const LENGTH = 6;

let focusChanged: (on: boolean) => void = () => {};

beforeAll(() => {
  // The window's own page: no card overlay mark on it.
  vi.stubGlobal("document", {
    documentElement: { style: { setProperty: () => {} }, hasAttribute: () => false },
  });
  vi.stubGlobal("window", {
    infinitary: {
      settings: {
        getFocusMode: () => new Promise<boolean>(() => {}),
        onFocusMode: (push: (on: boolean) => void) => {
          focusChanged = push;
          return () => {};
        },
        getAppearance: async () => ({ theme: "light" }),
        setAppearance: async (appearance: unknown) => appearance,
      },
    },
  });
  focusRails.subscribe(() => {});
});

afterAll(async () => {
  // Every save the sequences queued settles before the window stand-in goes.
  await new Promise((done) => setTimeout(done));
  vi.unstubAllGlobals();
  resetShell();
});

it(`closes the panels by the rule after every order of up to ${LENGTH} actions`, () => {
  let sequences: Action[][] = [[]];
  let checked = 0;
  for (let length = 1; length <= LENGTH; length += 1) {
    sequences = sequences.flatMap((sequence) => ACTIONS.map((action) => [...sequence, action]));
    for (const sequence of sequences) {
      focusChanged(false);
      useShellStore.setState({ panelsInFocus: false });
      let on = false;
      let kept = false;
      let asked = false;
      for (const action of sequence) {
        if (action === "focus") {
          on = !on;
          asked = false;
          focusChanged(on);
        } else if (action === "a panel's command") {
          if (on) asked = true;
          focusRails.bring();
        } else if (action === "the control") {
          if (on) {
            kept = !(kept || asked);
            asked = false;
          }
          focusRails.toggle();
        } else {
          kept = !kept;
          useShellStore.setState({ panelsInFocus: kept });
        }
        const at = sequence.join(", ");
        expect(focusRails.closed(), at).toBe(on && !kept && !asked);
        expect(useShellStore.getState().panelsInFocus, at).toBe(kept);
      }
      checked += 1;
    }
  }
  expect(checked).toBe(5460);
});
