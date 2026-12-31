import { INBOX_WORDS, type IntegrationsView, type IntegrationView } from "@shared/integrations";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { refusedAs } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// primitives/predicted-changes.md, "A saved view in Settings": a line that reads several places says all
// of them, so an older refusal never hides why a newer press was not made.

const REFUSAL = "The saved settings are locked. Try again.";

test("two refused controls on one line are both said: the inbox's switch, then its link", async () => {
  const LINK_REFUSAL = "The link's folder is locked.";
  const inbox: IntegrationView = {
    id: "inbox",
    kind: "inbox",
    name: "Inbox",
    account: null,
    health: "ok",
    paused: false,
    actions: [],
    door: {
      command: "/Applications/Infinitary.app/Contents/Resources/bin/infinitary-inbox",
      line: 'infinitary-inbox "Build finished"',
      link: { state: "offered", path: "/usr/local/bin/infinitary-inbox" },
    },
  };
  const view: IntegrationsView = { integrations: [inbox], addable: [] };
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:integrations:list", view);
  bridge.answer("inf:integrations:places", { places: [], tasks: [] });
  bridge.answer("inf:integrations:configure", () => {
    throw refusedAs("inf:integrations:configure", REFUSAL);
  });
  bridge.answer("inf:integrations:inbox-link", () => {
    throw refusedAs("inf:integrations:inbox-link", LINK_REFUSAL);
  });
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Integrations", exact: true }));
  const said = () =>
    document.querySelector('[data-setting="inbox"] [role="alert"]')?.textContent ?? "";
  await userEvent.click(page.getByRole("switch", { name: INBOX_WORDS.toggle }));
  await expect.poll(said).toContain(REFUSAL);
  await userEvent.click(page.getByRole("button", { name: INBOX_WORDS.link, exact: true }));
  await expect.poll(said).toContain(LINK_REFUSAL);
  expect(said()).toContain(REFUSAL);
});
