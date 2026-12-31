import { PLATFORM_ATTRIBUTE } from "@shared/platform";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { interruptFromField } from "./interrupt";
import { useShellStore } from "./store";
import { resetShell } from "./storeTestKit";

/**
 * Intent: the approved plan's key, ⌃C in the message box, and "elsewhere
 * Ctrl+C does when nothing is selected" (docs/composer.md, "Interrupting your
 * first mate"). Fixture: the key events a held Ctrl+C and a selection give.
 * Failure: a held key ends the turn after the one it was pressed for, or
 * Ctrl+C on Linux and Windows interrupts instead of copying.
 */
describe("⌃C in the message box", () => {
  const interrupt = vi.fn(async () => ({ outcome: "interrupted" as const }));
  const on = (platform: string) =>
    vi.stubGlobal("document", {
      documentElement: {
        getAttribute: (name: string) => (name === PLATFORM_ATTRIBUTE ? platform : null),
        hasAttribute: () => false,
      },
    });
  const press = ({ repeat = false, selected = 0 } = {}) => {
    const field = { selectionStart: 0, selectionEnd: selected } as HTMLTextAreaElement;
    const preventDefault = vi.fn();
    const event = {
      target: field,
      nativeEvent: { key: "c", ctrlKey: true, repeat },
      preventDefault,
      stopPropagation: vi.fn(),
    } as unknown as React.KeyboardEvent;
    return { spent: interruptFromField(event, field), prevented: preventDefault.mock.calls.length };
  };
  const turn = (id: string) => useShellStore.setState({ firstmateTurn: { id, offered: true } });

  beforeEach(() => {
    vi.stubGlobal("window", { infinitary: { conversation: { interrupt } } });
    turn("turn-1");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    interrupt.mockClear();
    resetShell();
    useShellStore.setState({ firstmateTurn: undefined });
  });

  it("ends the turn it was pressed for, and held on, not the next one", () => {
    on("darwin");
    press();
    turn("turn-2");
    expect(press({ repeat: true })).toEqual({ spent: true, prevented: 1 });
    expect(interrupt.mock.calls).toEqual([["turn-1"]]);
  });

  it.each(["linux", "win32"])("leaves Ctrl+C to copy the words selected on %s", (platform) => {
    on(platform);
    expect(press({ selected: 4 })).toEqual({ spent: false, prevented: 0 });
    expect(interrupt).not.toHaveBeenCalled();
    expect(press().spent).toBe(true);
    expect(interrupt.mock.calls).toEqual([["turn-1"]]);
  });

  it("interrupts on a Mac with words selected, where ⌘C copies", () => {
    on("darwin");
    expect(press({ selected: 4 }).spent).toBe(true);
    expect(interrupt.mock.calls).toEqual([["turn-1"]]);
  });
});
