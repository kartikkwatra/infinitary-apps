import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { heldEntryId, shownEntry } from "./stack";
import { useShellStore } from "./store";
import { card, resetShell } from "./storeTestKit";

const shell = () => useShellStore.getState();
const shown = () => shownEntry(shell());

describe("a panel's card a link put up", () => {
  beforeEach(resetShell);
  afterEach(resetShell);

  // docs/knowledge.md, "Directions a card names": a link opens the browser, and Hide returns to its card.
  it("puts a panel's card up from a link, and Hide returns to the card or past card it was in", () => {
    const browser = { id: "browser", view: "browser", title: "Knowledge" };
    const from = (cardId?: string) =>
      shell().emitPanelCard("knowledge", browser, true, cardId ? { cardId } : undefined);
    const hide = () => shell().closePanelCard("knowledge", "browser");
    useShellStore.setState({
      cards: [
        card({ id: "first", status: "ready", title: "First" }),
        card({ id: "linked", status: "ready", title: "Linked" }),
      ],
      records: [{ pastCardId: "answered" }],
      cardIndex: 2,
    });
    expect(shown()?.id).toBe("linked");
    from("linked");
    // Its page keeps its place and revises itself in between.
    shell().keepPanelCard("knowledge", "browser", { scroll: 40 });
    shell().emitPanelCard("knowledge", browser, false);
    hide();
    expect(shown()?.id).toBe("linked");
    const past = heldEntryId({ pastCardId: "answered" });
    from(past);
    hide();
    expect(shown()?.id).toBe(past);
    // Opened again from its own panel, it comes from no card.
    from("linked");
    from();
    hide();
    expect(shown()?.id).toBe("first");
  });
});
