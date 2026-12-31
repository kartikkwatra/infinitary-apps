/**
 * A provider that refuses to summarize a conversation (outside issues #2815
 * and #3701). The rules, from the approved goal and its two open points:
 *
 * 1. A refused summary ends the conversation exactly when the same model then
 *    answers an ordinary request there, with none failing in between. So an
 *    account that refuses every request never loses its conversation, and a
 *    summary lost to an outage never ends one.
 * 2. A refused summary is not sent again until an ordinary request failed and
 *    a later one was answered.
 *
 * Checked over every order of up to seven endings, a summary tried only while
 * none is held back, as the session tries one (`PiRollingSession.fitsWindow`).
 */
import { describe, expect, it } from "vitest";
import { SummaryRefusals } from "./summaryRefusals";

const SUMMARIES = ["summary refused", "summary written", "summary lost"] as const;
const ORDINARY = ["answered", "failed", "cut"] as const;
type Ending = (typeof SUMMARIES)[number] | (typeof ORDINARY)[number];
const LENGTH = 7;

/** The ordinary requests that ended, answered or failed, since the newest refused summary; none when none was refused. */
function sinceRefusal(history: readonly Ending[]): Ending[] | undefined {
  const refused = history.lastIndexOf("summary refused");
  if (refused < 0) return undefined;
  return history
    .slice(refused + 1)
    .filter((ending) => ending === "answered" || ending === "failed");
}

/** Every order of endings a conversation can meet, each handed over after its last one with the class as it stands. */
function everyOrder(
  visit: (history: readonly Ending[], refusals: SummaryRefusals, held: boolean) => void,
): number {
  let orders = 0;
  const walk = (history: readonly Ending[]) => {
    let held = false;
    const refusals = new SummaryRefusals((holds) => {
      held = holds;
    });
    for (const ending of history) {
      if (ending === "summary refused") refusals.refused();
      else if (ending === "answered") refusals.answered();
      else if (ending === "failed") refusals.failed();
    }
    orders++;
    visit(history, refusals, held);
    // An ended conversation is prompted no more.
    if (history.length === LENGTH || refusals.state === "ends") return;
    for (const next of refusals.holds ? ORDINARY : [...SUMMARIES, ...ORDINARY])
      walk([...history, next]);
  };
  walk([]);
  return orders;
}

describe("a refused summary, over every order of up to seven endings", () => {
  it("ends the conversation exactly when the next ordinary request to end was answered", () => {
    const wrong: string[] = [];
    let ended = 0;
    const orders = everyOrder((history, refusals) => {
      const ends = sinceRefusal(history)?.[0] === "answered";
      if (ends) ended++;
      if ((refusals.state === "ends") !== ends) wrong.push(history.join(" > "));
    });
    expect(wrong).toEqual([]);
    expect(orders).toBeGreaterThan(50_000);
    expect(ended).toBeGreaterThan(1_000);
  });

  it("holds every summary back until an ordinary request failed and a later one was answered", () => {
    const wrong: string[] = [];
    everyOrder((history, refusals, held) => {
      const since = sinceRefusal(history);
      const mayTry = !since || (since[0] === "failed" && since.includes("answered"));
      if (refusals.holds !== !mayTry || held !== !mayTry) wrong.push(history.join(" > "));
    });
    expect(wrong).toEqual([]);
  });
});
