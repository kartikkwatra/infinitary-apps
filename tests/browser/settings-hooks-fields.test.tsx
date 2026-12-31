import type { FoundHook, HookRow } from "@shared/hooks";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * INF-23612: the Hooks row shows a hook as it runs, or why it does not
 * (docs/hooks.md, "What a hook's fields do"): each of its `args` on its own,
 * where one ends and the next starts in view, an `if` rule Infinitary does
 * not read, a `shell` or `args` it cannot run as written, and a hook turned
 * on before its `args` were read. The bug showed such a hook as its command
 * alone, with Turn on beside it. Another: a hook that stops its calls read
 * Not run, and named a Turn on again its row lacks, when its source cannot
 * run.
 */

const GUARD = "/Users/sam/.claude/hooks/guard.py";

const hook = (place: string, fields: Partial<FoundHook>): FoundHook => ({
  id: `user-${place}`,
  source: "user",
  origin: "/Users/sam/.claude/settings.json",
  event: "PreToolUse",
  matcher: "Bash",
  type: "command",
  command: "python3",
  timeout: 60,
  files: [],
  parts: ["python3"],
  fingerprint: place.padEnd(64, "0"),
  ...fields,
});

const withArgs = hook("args", {
  args: [{ text: GUARD }, { text: "--deny" }, { text: "rm -rf" }, { text: "" }],
});

const ROWS: HookRow[] = [
  { hook: withArgs, state: "off" },
  { hook: hook("if", { command: "exit 2", if: "Bash(git push *)" }), state: "off" },
  { hook: hook("shell", { notRun: "type", notRunField: "shell" }), state: "off" },
  { hook: hook("unread", { notRun: "type", notRunField: "args" }), state: "off" },
  {
    hook: { ...withArgs, id: "user-older" },
    state: "changed",
    approved: {
      ...hook("older", {}),
      event: "PreToolUse",
      approvedAt: 1,
      fieldMissed: "args",
    },
  },
  {
    hook: hook("stopping", { command: "exit 2", notRun: "type", notRunField: "shell" }),
    state: "changed",
    approved: {
      ...hook("stopping", { command: "exit 2", parts: ["exit 2"] }),
      event: "PreToolUse",
      approvedAt: 1,
      fieldMissed: "shell",
    },
  },
];

const row = (place: string) =>
  document.querySelector<HTMLElement>(`[data-hook="user-${place}"]`) as HTMLElement;
const words = (place: string) => row(place).textContent;
const turnsOn = (place: string) =>
  [...row(place).querySelectorAll("button")].map((button) => button.textContent);

test("Hooks shows a hook's args, its if rule and each field Infinitary cannot run", async () => {
  await openSize();
  const bridge = fakeBridge({
    ...freshHome(),
    "inf:settings:hooks:get": { enabled: true, rows: ROWS, written: [], organization: [] },
  });
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await expect.poll(() => row("args")).not.toBeNull();

  const lists = page.elementLocator(row("args")).getByRole("list", { name: m.settingsHooksArgs() });
  const items = lists.getByRole("listitem").elements();
  expect(items.map((item) => item.textContent)).toEqual([GUARD, "--deny", "rm -rf", ""]);
  for (const item of items) await expect.element(item).toBeVisible();

  expect(words("if")).toContain(m.settingsHooksIfIgnored({ rule: "Bash(git push *)" }));
  expect(turnsOn("if")).toContain(m.settingsHooksTurnOn());

  expect(words("shell")).toContain(m.settingsHooksNotRunShell());
  expect(words("unread")).toContain(m.settingsHooksNotRunArgs());
  for (const place of ["shell", "unread"])
    expect(turnsOn(place)).not.toContain(m.settingsHooksTurnOn());

  expect(words("older")).toContain(m.settingsHooksFieldMissedNote({ field: "args" }));
  expect(turnsOn("older")).toContain(m.settingsHooksTurnOnAgain());
  expect(words("older")).not.toContain(m.settingsHooksCorrectFirst());

  expect(words("stopping")).toContain(m.settingsHooksStateChanged());
  expect(words("stopping")).not.toContain(m.settingsHooksStateNotRun());
  expect(words("stopping")).toContain(m.settingsHooksNotRunShell());
  expect(words("stopping")).toContain(m.settingsHooksFieldMissedNote({ field: "shell" }));
  expect(words("stopping")).toContain(m.settingsHooksCorrectFirst());
  expect(turnsOn("stopping")).toEqual([m.settingsHooksTurnOff()]);
});
