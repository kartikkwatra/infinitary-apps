import type { HookRow } from "@shared/hooks";
import * as m from "@shared/i18n/messages.generated";
import { beforeAll, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * INF-23700: a hook turned on with no copy of the script it runs stops its
 * calls until the person turns it on again (docs/hooks.md, "Kept copies"),
 * so its row says that, never that the approved copy keeps running.
 */

const hook = {
  id: "project-guard",
  source: "project" as const,
  project: { id: "shop", name: "shop" },
  origin: "/Users/sam/shop/.claude/settings.json",
  event: "PreToolUse" as const,
  matcher: "Bash",
  type: "command",
  command: "python3 guard.py",
  timeout: 60,
};

const ROW: HookRow = {
  hook: {
    ...hook,
    files: [{ path: "/Users/sam/shop/guard.py", sha256: "a".repeat(64), size: 40, exec: false }],
    parts: ["python3 ", { file: 0 }],
    fingerprint: "now",
  },
  state: "changed",
  approved: { ...hook, files: [], parts: [hook.command], fingerprint: "before", approvedAt: 1 },
  stops: true,
};

const { stops: _stops, ...KEPT } = ROW;
const PROJECT_FILE = { files: [], notRun: "working-copy-file" as const };

/** A row for each note tested here, listed together, since a test file draws one window. */
const ROWS = {
  stops: ROW,
  user: { ...ROW, hook: { ...ROW.hook, ...PROJECT_FILE, source: "user" as const } },
  removed: { ...ROW, state: "removed" as const },
  kept: { ...KEPT, hook: { ...ROW.hook, ...PROJECT_FILE } },
};

beforeAll(async () => {
  await openSize();
  const rows = Object.entries(ROWS).map(([id, row]) => ({ ...row, hook: { ...row.hook, id } }));
  const bridge = fakeBridge({
    ...freshHome(),
    "inf:settings:hooks:get": { enabled: true, rows, written: [], organization: [] },
  });
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
});

/** The row's words, and its Turn on again button. */
async function row(id: keyof typeof ROWS) {
  const words = page.elementLocator(await shown(`[data-hook="${id}"]`));
  return { words, again: words.getByRole("button", { name: m.settingsHooksTurnOnAgain() }) };
}

test("Hooks says a hook turned on with no copy of its script stops its calls", async () => {
  const { words, again } = await row("stops");
  await expect.element(words).toHaveTextContent(m.settingsHooksStopsNote());
  await expect.element(words).not.toHaveTextContent(m.settingsHooksChangedNote());
  await expect.element(again).toBeVisible();
});

test("Hooks names no Turn on again where the stopping hook's row has none", async () => {
  const { words, again } = await row("user");
  await expect.element(words).toHaveTextContent(m.settingsHooksStopsPathNote());
  await expect.element(again).not.toBeInTheDocument();
});

test("Hooks says to turn off a stopping hook that is no longer where it was found", async () => {
  const { words, again } = await row("removed");
  await expect.element(words).toHaveTextContent(m.settingsHooksStopsOffNote());
  await expect.element(again).not.toBeInTheDocument();
});

test("Hooks says an approved copy runs until turned off where its hook cannot be turned on", async () => {
  const { words, again } = await row("kept");
  await expect.element(words).toHaveTextContent(m.settingsHooksKeptNote());
  await expect.element(words).not.toHaveTextContent(m.settingsHooksChangedNote());
  await expect.element(again).not.toBeInTheDocument();
});
