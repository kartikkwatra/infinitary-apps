import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import * as m from "../../src/shared/i18n/messages.generated";
import type { SecretsView } from "../../src/shared/secrets";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// Intent: issue #3433: while the Linux keyring gives no answer, Settings ->
// Secrets says so and offers to check again, never Unlock, which cannot help;
// once the keyring answers, the page goes back to the secrets by itself.
test("Secrets says the keyring is not answering, and recovers with it", async () => {
  await openSize();
  const home = freshHome();
  const fresh = home["inf:secrets:view"] as SecretsView;
  const bridge = fakeBridge({
    ...home,
    "inf:secrets:shown": { shown: true },
    "inf:secrets:view": { ...fresh, availability: "unavailable", unanswered: true },
  });
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }));
  await userEvent.click(page.getByRole("tab", { name: m.panelSettingsSecrets(), exact: true }));
  const notice = () => document.querySelector("[data-secrets-unanswered]")?.textContent ?? "";

  await expect.poll(notice).toContain("is not answering");
  await expect.element(page.getByText("Keyring not answering", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: m.settingsSecretsUnlockAgain() }))
    .not.toBeInTheDocument();

  bridge.answer("inf:secrets:view", { ...fresh, availability: "available" });
  await userEvent.click(page.getByRole("button", { name: m.secretsAskCheckAgain() }));
  await expect.poll(notice).toBe("");
});
