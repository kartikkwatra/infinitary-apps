import "../../src/renderer/src/design/styles.css";
import type { CustomFileConnection } from "@shared/customApiFile";
import * as m from "@shared/i18n/messages.generated";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { FileConnectionRow } from "../../src/renderer/src/accounts/CustomApiFile";
import { BudgetSheet } from "../../src/renderer/src/settings/BudgetSheet";
import { namedLine } from "../../src/shared/namedList";
import { shown } from "./devicesTab";

/**
 * The ask: no list prints as one run of text; a sentence names a few and a count, a list of models
 * shows its count, and each opens to one per row (docs/named-lists.md), here from the keyboard.
 */

const MODELS = Array.from({ length: 22 }, (_, at) => `gateway/maple-${at + 1}`);

function mount(node: ReactNode): () => void {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  root.render(node);
  return () => {
    root.unmount();
    host.remove();
  };
}

const rows = () =>
  [...document.querySelectorAll("[data-name-rows] li")].map((row) => row.textContent);

/** Tab to the button, as a person with no pointer reaches it. */
async function tabTo(button: Element) {
  for (let tab = 0; tab < 30 && document.activeElement !== button; tab++) await userEvent.tab();
  expect(document.activeElement).toBe(button);
}

test("a sentence that leaves names out opens every one as a row and folds them again, keeping the keyboard's place", async () => {
  const done = mount(
    <BudgetSheet
      account={{ id: "acct_team_gateway", label: "Team gateway" }}
      save={async () => {}}
      refusal={namedLine(MODELS, (models) => m.settingsBudgetNeedsPrices({ models }))}
    />,
  );
  try {
    const more = await shown("[data-names-more]");
    expect(document.body.textContent).toContain(
      "gateway/maple-1, gateway/maple-2, gateway/maple-3 and 19 more",
    );
    expect(document.body.textContent).not.toContain("gateway/maple-4");
    await tabTo(more);
    await userEvent.keyboard("{Enter}");
    await expect.poll(rows).toEqual(MODELS);
    expect(document.activeElement).toBe(more);
    await userEvent.keyboard("{Enter}");
    await expect.poll(rows).toEqual([]);
    expect(document.activeElement).toBe(more);
  } finally {
    done();
  }
});

test("a connection file's models show their count and open to one per row", async () => {
  const connection: CustomFileConnection = {
    name: "team",
    warnings: [],
    definition: {
      label: "Team gateway",
      baseUrl: "https://gateway.example.test/v1",
      protocol: "openai-completions",
      headers: [],
      models: MODELS.map((id) => ({
        id,
        context: 65536,
        output: 1024,
        input: ["text"],
      })),
    },
  };
  const done = mount(<FileConnectionRow connection={connection} onSaved={() => {}} />);
  try {
    const fold = await shown("[data-names-fold]");
    expect(fold.textContent).toContain("22");
    expect(document.body.textContent).not.toContain("gateway/maple-1");
    await tabTo(fold);
    await userEvent.keyboard("{Enter}");
    await expect.poll(rows).toEqual(MODELS);
  } finally {
    done();
  }
});
