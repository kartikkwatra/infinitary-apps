import { parsePluginManifest } from "@shared/plugins/manifest";
import { afterEach, beforeEach, expect, it } from "vitest";
import { heldEntryId, shownEntry } from "../../app/stack";
import { useShellStore } from "../../app/store";
import { card, resetShell } from "../../app/storeTestKit";
import { sidePanelBinding } from "../contributions";
import { pluginHost } from "../host";
import { createPanelSource } from "../panelSource";
import { KNOWLEDGE_PANEL, openKnowledgeDirection, openKnowledgeEntry } from "./openKnowledge";

/** docs/knowledge.md, "References in an answer" and "Directions a card names": Hide returns to where the link was. */

const shell = () => useShellStore.getState();
const nothing = () => {};
let unregister = nothing;

beforeEach(() => {
  resetShell();
  unregister = pluginHost.registerPlugin(
    parsePluginManifest({
      id: "knowledge-here",
      name: "Knowledge",
      version: "1.0.0",
      contributes: {
        sidePanels: [
          {
            id: KNOWLEDGE_PANEL,
            title: "Knowledge",
            preferredPlacement: { x: "right", y: "top" },
            order: 100,
            cardViews: ["browser"],
            cards: { browser: { view: "browser", title: "Knowledge" } },
          },
        ],
      },
      capabilities: {},
    }),
    {
      sidePanels: {
        [KNOWLEDGE_PANEL]: sidePanelBinding({
          source: createPanelSource<string>(KNOWLEDGE_PANEL).source,
          Body: () => null,
        }),
      },
    },
  );
  useShellStore.setState({
    cards: [card({ id: "first", status: "ready" }), card({ id: "linked", status: "ready" })],
    records: [{ taskId: "t1" }],
  });
});
afterEach(() => {
  unregister();
  resetShell();
});

it("opens Knowledge over the card or task record its link was pressed in, and Hide returns there", () => {
  const record = heldEntryId({ taskId: "t1" });
  const returnsTo = (cardIndex: number, open: () => boolean) => {
    useShellStore.setState({ cardIndex });
    expect(open()).toBe(true);
    expect(shownEntry(shell())?.panelCard?.panel).toBe(KNOWLEDGE_PANEL);
    shell().closePanelCard(KNOWLEDGE_PANEL, "browser");
    return shownEntry(shell())?.id;
  };
  const entry = () => openKnowledgeEntry({ id: "f-abc123", scope: "repo-harbor" }, nothing);
  const direction = () => openKnowledgeDirection("d-k0ymxe", nothing);
  expect(returnsTo(0, entry)).toBe(record);
  expect(returnsTo(2, entry)).toBe("linked");
  expect(returnsTo(2, direction)).toBe("linked");
});
