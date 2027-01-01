import type { LastRound } from "@shared/lastTurn";
import { TAKE_BACK_WINDOW_MS } from "@shared/takeBack";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LastTurnRound, PICTURE_ONLY_WORDS, WORKING_WORDS } from "./LastTurn";
import { revertControlFor } from "./takeBack";

/**
 * The last turn's words and states (docs/composer.md "The last turn"): what
 * each line of a round says for each shape of turn, read off the rendered
 * markup. The journey that drives turns through them is
 * `tests/e2e/last-turn.spec.ts`.
 */
type Bubble = {
  state: string | null;
  title: string | null;
  words: string;
  /** The mark beside the line spins in ember (INF-2483). */
  spinning: boolean;
  /** A reply the Firstmate keeps working after. */
  working: boolean;
};

function render(
  round: LastRound,
  options: { busy?: boolean; older?: boolean } = {},
): { html: string; you?: Bubble; mate?: Bubble } {
  const html = renderToStaticMarkup(
    <LastTurnRound round={round} busy={options.busy ?? false} older={options.older ?? false} />,
  );
  const bubble = (who: "you" | "firstmate"): Bubble | undefined => {
    // Each line is its own row, so a line's markup ends where its row does.
    const found = html.match(
      new RegExp(`<([a-z]+)([^>]*data-last-turn-bubble="${who}"[^>]*)>(.*?)</div>`),
    );
    if (!found) return undefined;
    const [, , open = "", inner = ""] = found;
    const mark =
      who === "firstmate" ? html.match(/<svg[^>]*data-last-turn-mark=""[^>]*>/)?.[0] : "";
    const attr = (name: string) => open.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null;
    return {
      state: attr("data-state"),
      title: attr("title"),
      words: inner.match(/data-last-turn-words="">([^<]*)</)?.[1] ?? "",
      spinning: mark?.includes("data-working") ?? false,
      working: attr("data-working") !== null,
    };
  };
  return { html, you: bubble("you"), mate: bubble("firstmate") };
}

describe("a round of the last turn above the input", () => {
  // INF-3898 piece 2, the captain's answer: "From infinitary-axi" beside his line in the conversation.
  it("names infinitary-axi beside words the captain's command sent, and nothing beside the window's", () => {
    const fromTheCommand = render({ you: "What is waiting?", reply: null, through: "command" });
    expect(fromTheCommand.you?.words).toBe("What is waiting?");
    expect(fromTheCommand.html).toMatch(/data-last-turn-through="">From infinitary-axi</);
    expect(render({ you: "What is waiting?", reply: null }).html).not.toContain(
      "data-last-turn-through",
    );
  });

  // INF-2483's plan, the captain's Approve and build: "instead of using dot
  // dot dot, we should simply turn the mark to orange and spin it".
  it("shows the Firstmate working while it is busy with no reply yet, with the spinning mark and the working words", () => {
    const { you, mate } = render(
      { you: "How is the alpha coming along?", reply: null },
      { busy: true },
    );
    expect(you).toMatchObject({
      words: "How is the alpha coming along?",
      title: "How is the alpha coming along?",
    });
    expect(mate).toEqual({
      state: "working",
      title: WORKING_WORDS,
      words: WORKING_WORDS,
      spinning: true,
      working: false,
    });
  });

  // INF-1771, the captain's ask: "'working' should not block the user from
  // seeing the last message if there is one"; INF-2483's chosen answer: "The
  // reply's own mark turns orange and spins".
  it("keeps the reply's words while the Firstmate works, with the reply's own mark spinning", () => {
    const { mate } = render(
      { you: "Check the Linux lane", reply: { text: "Noted" } },
      { busy: true },
    );
    // A reply is a button: its cut words show in the app's own label on
    // rest, never the browser's title (INF-3019's plan, direction A).
    expect(mate).toEqual({
      state: "reply",
      title: null,
      words: "Noted",
      spinning: true,
      working: true,
    });
  });

  // The captain's pick for an interrupted message: "It waits, marked Interrupted, with Try again beside it".
  it("offers Try again beside Interrupted, and not once the message is taken back", () => {
    const interrupted: LastRound = {
      askId: "ask-1",
      you: "Check the Linux lane",
      reply: { text: "Stopped", interrupted: true },
    };
    const { html, mate } = render(interrupted);
    expect(mate).toMatchObject({ state: "reply", words: "Interrupted" });
    expect(html).toMatch(/data-try-again="ask-1"[^>]*>Try again</);
    expect(render({ ...interrupted, takenBack: true }).html).not.toContain("data-try-again");
  });

  it("shows the reply once the turn has ended, read out once, and a problem in its own state", () => {
    const reply = render({ you: "Remember that I squash", reply: { text: "Noted" } });
    expect(reply.mate).toEqual({
      state: "reply",
      title: null,
      words: "Noted",
      spinning: false,
      working: false,
    });
    expect(reply.html).toMatch(/role="status"[^>]*>Noted</);
    const problem = render({
      you: "Merge it",
      reply: { text: "Something went wrong", problem: true },
    });
    expect(problem.mate).toMatchObject({ state: "problem", words: "Something went wrong" });
  });

  it("names a message of pictures alone, and leaves the Firstmate's line out until it works or replies", () => {
    const { you, mate } = render({ you: "", reply: null });
    expect(you).toMatchObject({ words: PICTURE_ONLY_WORDS });
    expect(mate).toBeUndefined();
  });

  // INF-1770's plan: the older round is drawn faded, never read out, and the
  // working signal belongs to the newest round alone.
  it("marks the older round, never reads it out, and never spins its mark", () => {
    const { html, mate } = render(
      { you: "Remember that I squash", reply: { text: "Noted" } },
      { busy: true, older: true },
    );
    expect(html).toMatch(/^<div[^>]*data-older=""/);
    expect(html).not.toContain('role="status"');
    expect(mate).toMatchObject({ state: "reply", spinning: false, working: false });
  });

  // INF-1103, the captain's Approve and build on INF-1102's plan: the reply
  // line is a button that opens the whole reply; the captain's own line and
  // the working words stay plain text.
  it("makes a finished or failed reply line the one button, and leaves the rest plain text", () => {
    const working = render({ you: "Cut another alpha", reply: null }, { busy: true });
    expect(working.html).not.toMatch(/<(button|a|input)\b/);
    expect(working.html).not.toMatch(/\b(tabindex|href)=|role="(button|link)"/);
    for (const reply of [{ text: "Got it" }, { text: "Something went wrong", problem: true }]) {
      for (const older of [false, true]) {
        const { html } = render({ you: "Cut another alpha", reply }, { older });
        expect(html.match(/<button\b[^>]*>/g)).toEqual([
          expect.stringMatching(/data-last-turn-bubble="firstmate"/),
        ]);
        expect(html).toMatch(/<span[^>]*data-last-turn-bubble="you"/);
      }
    }
  });

  // INF-9586's plan, the captain's Approve and build (option A): a press of a
  // card's button is one row with the card's name before Chose “…” in the
  // filled bubble, with no reply line. INF-6623's plan, the captain's Approve
  // and build ("always open up the conversation first"): the name is the
  // round's one button, which opens the conversation, not the card.
  it("draws a press of a card's button as one row naming the card, its choice as Chose “…” and no reply line", () => {
    const html = renderToStaticMarkup(
      <LastTurnRound
        round={{ you: "Approve and build", reply: null }}
        busy={false}
        card={{ id: "card-backlog", title: "A panel that charts your backlog" }}
        act="choice"
      />,
    );
    expect(html).toMatch(/^<div[^>]*data-card-round="choice"/);
    expect(html.match(/<button\b[^>]*>/g)).toEqual([
      expect.stringMatching(/data-last-turn-card="card-backlog"/),
    ]);
    expect(html).toMatch(/A panel that charts your backlog<\/span><\/button>/);
    expect(html).toMatch(
      /data-last-turn-bubble="you" data-choice=""[^>]*>.*Chose “Approve and build”/,
    );
    expect(html).not.toContain('data-last-turn-bubble="firstmate"');
    expect(html).not.toContain("data-last-turn-mark");
  });

  // INF-6623's plan: each round keeps one Tab stop, so a message that names a
  // card (a line typed under the first mate's own card) keeps its reply line
  // as the button and draws the card's name as plain text.
  it("draws the card's name as plain text in a message round, whose one button is its reply line", () => {
    const html = renderToStaticMarkup(
      <LastTurnRound
        round={{ you: "Make it monthly", reply: { text: "Got it" } }}
        busy={false}
        card={{ id: "card-backlog", title: "A panel that charts your backlog" }}
      />,
    );
    expect(html.match(/<button\b[^>]*>/g)).toEqual([
      expect.stringMatching(/data-last-turn-bubble="firstmate"/),
    ]);
    expect(html).toMatch(/<span[^>]*data-last-turn-card="card-backlog"/);
  });

  // INF-6365's review, the captain's choice: while the first mate works
  // after a card round, the row starts with its spinning mark, with no words.
  it("starts a card round's row with the working mark and no words while the first mate works", () => {
    const round = (older: boolean) =>
      renderToStaticMarkup(
        <LastTurnRound
          round={{ you: "Approve and build", reply: null }}
          busy
          older={older}
          card={{ id: "card-backlog", title: "A panel that charts your backlog" }}
          act="choice"
        />,
      );
    const newest = round(false);
    expect(newest.match(/data-last-turn-mark=""/g)).toHaveLength(1);
    expect(newest).toMatch(/data-last-turn-mark="" data-working=""/);
    expect(newest).not.toContain(WORKING_WORDS);
    expect(newest).not.toContain('data-last-turn-bubble="firstmate"');
    expect(round(true)).not.toContain("data-last-turn-mark");
  });

  // INF-6763's approved plan, part 2, and the captain's words on it: "don't
  // make the button literally "take back". use a "revert" icon or something
  // like that".
  it("puts a revert icon with no words of its own beside a message that may be taken back", () => {
    const round = { you: "Rename the release channel", reply: null };
    const markup = (onRevert?: () => void, older = false) =>
      renderToStaticMarkup(
        <LastTurnRound round={round} busy={false} older={older} onRevert={onRevert} />,
      );
    const control = markup(() => {}).match(
      /<button[^>]*data-last-turn-revert=""[^>]*>(.*?)<\/button>/,
    );
    expect(control?.[0]).toContain('aria-label="Revert your last message"');
    expect(control?.[1]).toMatch(/^<svg[^>]*>.*<\/svg>$/);
    expect(control?.[1]).not.toMatch(/>[^<]+</);
    expect(markup()).not.toContain("data-last-turn-revert");
    expect(markup(() => {}, true)).not.toContain("data-last-turn-revert");
  });

  it("marks a taken-back message, and says so in its line when no turn read it", () => {
    const unread = render({
      you: "Delete the old logs",
      reply: { text: "Taken back before your first mate read it.", withdrawn: true },
      takenBack: true,
    });
    expect(unread.html).toMatch(/data-taken-back=""/);
    expect(unread.html).toMatch(/data-last-turn-reverted="">Reverted</);
    expect(unread.mate?.words).toBe("Reverted before your first mate read it");
    // The review of the desktop take back: a message a turn was reading
    // has no line yet, and is never called unread for that.
    const reading = render({ you: "Delete the old logs", reply: null, takenBack: true });
    expect(reading.html).not.toContain("before your first mate read it");
    const undone = render({
      you: "Delete the old logs",
      reply: { text: "Took it back: dropped its task." },
      takenBack: true,
    });
    expect(undone.mate?.words).toBe("Took it back: dropped its task.");
    expect(render({ you: "Delete the old logs", reply: null }).html).not.toContain("Reverted");
  });

  // The required no-mark-outside scenario: the control stands only inside
  // the minute, and never on a window whose changes are off.
  it("names the newest message for the revert control inside the minute, and none after it or with changes off", () => {
    const turn = { askId: "newest", sentAt: 10_000, you: "Delete the old logs", reply: null };
    expect(revertControlFor(turn, 10_000 + TAKE_BACK_WINDOW_MS, null)).toBe("newest");
    expect(revertControlFor(turn, 10_000 + TAKE_BACK_WINDOW_MS + 1, null)).toBeUndefined();
    expect(revertControlFor({ ...turn, takenBack: true }, 10_000, null)).toBeUndefined();
    const reading = {
      role: "view" as const,
      name: "Studio",
      address: "studio.local",
      joinedAt: 1_000,
      contact: "in-reach" as const,
      readOnly: "older-there" as const,
      heardAt: 2_000,
      caughtUp: 0,
    };
    expect(revertControlFor(turn, 10_000, reading)).toBeUndefined();
    expect(revertControlFor(turn, 10_000, { ...reading, readOnly: null })).toBe("newest");
  });
});
