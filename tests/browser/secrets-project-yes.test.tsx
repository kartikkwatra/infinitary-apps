import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import * as m from "../../src/shared/i18n/messages.generated";
import type { SecretsView } from "../../src/shared/secrets";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// Intent: INF-18860's goal: "Settings, Secrets lists each project under the
// secret's Crew use with its last use and End access", and a yes the
// administrator's policy holds back stays listed, so it can still be ended.
// Data: the view the controller sends for one secret allowed in two projects
// and another allowed in none, then the same view under that policy. That End access makes the next run ask is
// settings.projectYes.test.ts's.
const DAY = Date.UTC(2026, 11, 14, 12);
const PROJECTS = { site: "Harbor site", shop: "Shop" };

const entry = (ref: string, label: string) => ({
  ref,
  label,
  version: 1,
  revision: "a".repeat(64),
  updatedAt: DAY,
  environment: "",
  lastRequest: null,
});

function secretsView(home: ReturnType<typeof freshHome>, policy: boolean): SecretsView {
  return {
    ...(home["inf:secrets:view"] as SecretsView),
    availability: "available",
    entries: [entry("map-tiles", "Map tiles"), entry("mail-key", "Mail key")],
    projectAllowances: Object.entries(PROJECTS).map(([id, project]) => ({
      id: `yes-${id}`,
      secret: "map-tiles",
      project,
      usedOn: DAY,
    })),
    ...(policy ? { alwaysOff: true as const } : {}),
  };
}

async function openSecrets() {
  await openSize();
  const home = freshHome();
  const bridge = fakeBridge({
    ...home,
    "inf:secrets:shown": { shown: true },
    "inf:secrets:view": secretsView(home, false),
  });
  bridge.answer("inf:secrets:action", secretsView(home, true));
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }));
  await userEvent.click(page.getByRole("tab", { name: m.panelSettingsSecrets(), exact: true }));
  return bridge;
}

const lines = () =>
  [...document.querySelectorAll<HTMLElement>("[data-secret-project-yes]")]
    .filter((line) => line.checkVisibility())
    .map((line) => line.querySelector("span")?.textContent ?? "");

test("a secret's row lists each project it is allowed in, with its last use, End access ends one, and the policy's hold shows", async () => {
  const bridge = await openSecrets();
  await userEvent.click(page.getByText("Mail key", { exact: true }));
  expect(lines()).toEqual([]);
  await userEvent.click(page.getByText("Map tiles", { exact: true }));
  await expect.poll(() => lines().length).toBe(2);
  for (const [index, project] of Object.values(PROJECTS).entries()) {
    expect(lines()[index]).toContain(`Any program in any task of ${project} may use it`);
    expect(lines()[index]).toContain("Dec 14");
  }
  const end = page
    .elementLocator(
      document.querySelector(`[data-secret-project-yes="${PROJECTS.shop}"]`) as HTMLElement,
    )
    .getByRole("button", { name: m.settingsSecretsEndAllowance(), exact: true });
  (end.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => bridge.requests("inf:secrets:action").map(([input]) => input))
    .toEqual([{ kind: "end-allowance", id: "yes-shop" }]);
  // The controller's answer reads the policy as it stands by then, which now holds both back.
  await expect
    .poll(() => lines().filter((line) => line.includes("policy turned this off")))
    .toHaveLength(2);
});
