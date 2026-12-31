import type { OrganizationHookRow } from "@shared/hooks";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * INF-23612 found an organization's hook that asks for another shell listed
 * as running. The Hooks row says it stops its calls and names the shell as
 * the reason (docs/hooks.md, "An organization's hooks"), never the reason
 * older windows fall back to.
 */

const HOOK: OrganizationHookRow = {
  id: "organization-powershell",
  event: "PreToolUse",
  matcher: "Bash",
  type: "command",
  command: "/opt/company/hooks/guard",
  timeout: 60,
  sources: [{ kind: "file", location: "/etc/infinitary/managed-policy.json" }],
  problem: "args",
  problemField: "shell",
};

test("Hooks says an organization's hook that asks for another shell stops its calls, and why", async () => {
  await openSize();
  const bridge = fakeBridge({
    ...freshHome(),
    "inf:settings:hooks:get": { enabled: false, rows: [], written: [], organization: [HOOK] },
  });
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  const row = () => document.querySelector<HTMLElement>(`[data-organization-hook="${HOOK.id}"]`);
  await expect.poll(row).not.toBeNull();
  expect(row()?.textContent).toContain(m.settingsHooksOrganizationStops());
  expect(row()?.textContent).toContain(m.settingsHooksProblemShell());
  expect(row()?.textContent).not.toContain(m.settingsHooksProblemArgs());
});
