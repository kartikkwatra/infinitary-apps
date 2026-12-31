import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { noteStrayLetters, typeAhead } from "../../src/renderer/src/frameRealm/panelProps";
import {
  holdTypedAhead,
  settleTypedAhead,
  TYPED_AHEAD_MS,
  TYPED_AHEAD_QUIET_MS,
  takeTypedAhead,
} from "../../src/renderer/src/plugins/typedAhead";

/**
 * Find a task pressed as the first key after the Tasks panel's page was let
 * go, with its words typed at once: every letter reaches the search, including
 * one typed as the frame takes focus. The window holds the letters typed
 * while the page is born and the page types them into the field its ask
 * focuses (docs/ui-plugins.md, "A panel let go").
 */

// Every limit here is on the person's own typing: how long letters are held and
// how recent a stray one must be. A key press sent from the test takes as long
// as a busy machine makes it, so the clock moves only when a test moves it.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

test("the window holds plain letters for a page being born, and Backspace takes one back", async () => {
  const prompt = document.createElement("textarea");
  document.body.append(prompt);
  prompt.focus();
  holdTypedAhead("now");
  await userEvent.keyboard("probe 4x{Backspace}");
  expect(prompt.value).toBe("");
  expect(takeTypedAhead("now")).toBe("probe 4");
  await userEvent.keyboard("y");
  expect(prompt.value).toBe("y");
  prompt.remove();
});

test("another key ends the hold and goes where it would have gone", async () => {
  const prompt = document.createElement("textarea");
  document.body.append(prompt);
  prompt.focus();
  holdTypedAhead("now");
  await userEvent.keyboard("ab{Enter}c");
  expect(prompt.value).toBe("\nc");
  expect(takeTypedAhead("now")).toBe("ab");
  prompt.remove();
});

test("letters held before another key ended the hold still go once the page is late", async () => {
  // A page not born within TYPED_AHEAD_MS gets none of the letters, so a
  // later press of the panel cannot type them minutes on.
  holdTypedAhead("now");
  await userEvent.keyboard("ab{Escape}");
  vi.advanceTimersByTime(TYPED_AHEAD_MS);
  expect(takeTypedAhead("now")).toBe("");
});

test("a letter still reaching the window as the frame takes focus is handed over with the rest", async () => {
  // A letter reaching the window just after the frame takes focus still
  // reaches the search, in its place among the rest.
  holdTypedAhead("now");
  await userEvent.keyboard("p");
  let handed: string | undefined;
  settleTypedAhead("now", (typed) => {
    handed = typed;
  });
  await userEvent.keyboard("o");
  vi.advanceTimersByTime(TYPED_AHEAD_QUIET_MS);
  expect(handed).toBeUndefined();
  vi.advanceTimersByTime(TYPED_AHEAD_QUIET_MS);
  expect(handed).toBe("po");
});

test("a press of a panel that held nothing is handed over at once", () => {
  let handed: string | undefined;
  settleTypedAhead("now", (typed) => {
    handed = typed;
  });
  expect(handed).toBe("");
});

test("the page types held letters into the field its ask focuses after it renders", async () => {
  const search = document.createElement("input");
  search.type = "search";
  const heard: string[] = [];
  search.addEventListener("input", () => heard.push(search.value));
  document.body.append(search);
  typeAhead("probe 4");
  expect(search.value).toBe("");
  search.focus();
  expect(search.value).toBe("probe 4");
  expect(heard).toEqual(["probe 4"]);
  await userEvent.keyboard("2");
  expect(search.value).toBe("probe 42");
  search.remove();
});

test("letters typed into the page before its field takes focus follow the window's, once", async () => {
  const stop = noteStrayLetters();
  const search = document.createElement("input");
  search.type = "search";
  document.body.append(search);
  (document.activeElement as HTMLElement | null)?.blur();
  await userEvent.keyboard("b");
  typeAhead("pro");
  await userEvent.keyboard("e");
  search.focus();
  expect(search.value).toBe("probe");
  search.blur();
  search.value = "";
  typeAhead("x");
  search.focus();
  expect(search.value).toBe("x");
  stop();
  search.remove();
});
