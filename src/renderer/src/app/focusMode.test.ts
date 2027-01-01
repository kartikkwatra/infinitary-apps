import { afterEach, expect, it, vi } from "vitest";
import { windowReads } from "../plugins/reads/oneTime";
import { focusMode } from "./focusMode";

afterEach(() => vi.unstubAllGlobals());

// The ask: while focus is on, notes are held (docs/project-focus.md, "Focus
// mode"). A window whose first read was lost must not stay with focus off.
it("reads focus mode again when the link comes back", async () => {
  const getFocusMode = vi
    .fn<() => Promise<boolean>>()
    .mockRejectedValueOnce(new Error("The connection went mid-request."))
    .mockResolvedValue(true);
  vi.stubGlobal("window", {
    infinitary: { settings: { getFocusMode, onFocusMode: () => () => {} } },
  });
  focusMode.subscribe(() => {});
  await windowReads.welcome(false);
  expect(focusMode.isOn()).toBe(true);
});

it("shows a press at once, and goes back with the reason when it is refused", async () => {
  let refuse = (_: Error) => {};
  const setFocusMode = vi.fn(
    () =>
      new Promise<boolean>((_, reject) => {
        refuse = reject;
      }),
  );
  vi.stubGlobal("window", {
    infinitary: { settings: { getFocusMode: async () => true, setFocusMode } },
  });
  expect(focusMode.isOn()).toBe(true);
  focusMode.toggle();
  expect(focusMode.isOn()).toBe(false);
  await vi.waitFor(() => expect(setFocusMode).toHaveBeenCalledWith(false));
  refuse(new Error("The settings file cannot be written."));
  await vi.waitFor(() => expect(focusMode.isOn()).toBe(true));
  expect(focusMode.state().error).toBe("The settings file cannot be written.");
});
