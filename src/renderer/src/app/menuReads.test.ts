import type { BuildMenu } from "@shared/buildMenu";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useShellStore } from "./store";
import { card, resetShell, settle } from "./storeTestKit";

/**
 * What a card's menus last read lives as long as the card does. The task
 * behind "why don't we cache it per card" adds: "Drop a card's kept answer
 * when the card leaves". The rules every order of readings keeps are
 * ./menuReads.bounded.test.ts.
 */

const MENU: BuildMenu = {
  ok: true,
  computers: [],
  models: [{ key: "anthropic/claude-opus-5-6", name: "Opus 5.6", level: "high" }],
  merging: true,
};
const state = () => useShellStore.getState();
const kept = () => Object.keys(state().menuReads);
const read = (entry: string, answer: Promise<BuildMenu> = Promise.resolve(MENU)) =>
  state().askMenu({ entry, kind: "build", about: "" }, () => answer);

beforeEach(resetShell);
afterEach(() => {
  state().forgetCards();
  resetShell();
});

it("drops what a card's menu read as the card leaves, and keeps an open card's and an open record's", async () => {
  const plan = card({ id: "plan", status: "ready" });
  const other = card({ id: "other", status: "ready" });
  useShellStore.setState({ records: [{ taskId: "task-1" }] });
  state().applyCards([plan, other]);
  let late: (menu: BuildMenu) => void = () => {};
  read("plan");
  read("other");
  read("record:task-1");
  await settle();
  state().applyCards([{ ...plan, title: "A revision" }, other]);
  expect(kept()).toEqual(["plan", "other", "record:task-1"]);
  expect(state().menuReads.plan?.build?.[""]?.answer?.said).toEqual(MENU);

  read("plan", new Promise((answer) => (late = answer)));
  state().applyCards([other]);
  expect(kept()).toEqual(["other", "record:task-1"]);
  // An answer still on its way as the card left keeps nothing for it.
  late(MENU);
  await settle();
  expect(kept()).toEqual(["other", "record:task-1"]);

  state().forgetCards();
  expect(kept()).toEqual([]);
});
