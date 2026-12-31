import type { CardPresentation } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardStack } from "./CardStack";

// INF-8231 gap 6, the captain's pick "Change the code: the Mac stops after one pass too", as the
// phone's "N new" goes away once it has shown each new card (docs/ios.md, INF-7399).
describe('the pager\'s "N new" badge', () => {
  const pager = (props: Omit<Parameters<typeof CardStack>[0], "newKinds">) =>
    renderToStaticMarkup(
      <CardStack
        count={4}
        index={3}
        onNew={() => {}}
        newKinds={["note", "note", "note", "note"]}
        {...props}
      />,
    );
  const fourNotes = () => m.uiCardStackNewNotes({ count: 4 });

  it("presses while a new card besides the shown one is left to show", () => {
    const html = pager({ unreadBefore: 3, unreadCurrent: true, newLeft: true });
    expect(html).toContain("data-card-new");
    expect(html).toContain(fourNotes());
  });

  it("goes away once each new card besides the shown one was shown, keeping the arrow's dot", () => {
    const html = pager({ unreadBefore: 3, unreadCurrent: true, newLeft: false });
    expect(html).not.toContain("data-card-new");
    expect(html).not.toContain(fourNotes());
    expect(html).toContain('data-unread-dot="before"');
  });

  it("still counts the shown card alone while its sighting is unconfirmed", () => {
    const html = renderToStaticMarkup(
      <CardStack count={4} index={3} unreadCurrent newLeft={false} newKinds={["decision"]} />,
    );
    expect(html).not.toContain("data-card-new");
    expect(html).toContain("1 decision");
  });

  // INA-83, the captain: a count that only says "2 new" does not tell whether it is urgent.
  it("says how many new cards of each kind there are, the ones that ask first", () => {
    const kinds: CardPresentation[] = ["note", "decision", "attention", "decision"];
    const html = renderToStaticMarkup(
      <CardStack count={4} index={0} unreadAfter={3} unreadCurrent newKinds={kinds} />,
    );
    expect(html).toContain(">2 decisions\u20031 needs attention\u20031 note<");
  });
});
