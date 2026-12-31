/**
 * What the captain entered on a card that ended stays theirs until they send
 * it or close the card (INF-19801's approved plan, part keep-ended-draft;
 * outside request #1082: a person lost the unsent picks on eight cards when
 * their author withdrew them), and no agent can tell it is there. Read
 * through the supervisor a crewmate and the captain's window reach. The rule
 * over every order of steps is endedDraft.bounded.test.ts.
 */
import { OPENED_TEXT_ANSWER, withAnythingElse } from "@shared/cardAnswers";
import { cardMoveLines } from "@shared/cardMoveActions";
import type { FrameAnswer } from "@shared/plugins/bridge";
import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { asTheCommand } from "../askedFromTheCommand";
import { threadEndedCard } from "./captainWakes";

fakeCrewTimersEachTest();

const REASON = "I asked this again on another card.";
const SURVEY = {
  id: "survey-start",
  title: "Which day should the survey start?",
  body: '<fieldset><legend>Start day</legend><label><input type="radio" name="day" value="monday" required data-inf-recommended> Monday</label><label><input type="radio" name="day" value="friday" required> Friday</label><label><input type="radio" name="day" value="other" required data-inf-write-in> Something else</label></fieldset>',
  asking: true,
  actions: [
    { id: "start", label: "Start on that day", default: true },
    { id: "later", label: "Not yet" },
  ],
};
const day = (value: string, label: string): FrameAnswer => ({
  name: "day",
  values: [value],
  labels: [label],
  changed: true,
});
const FRIDAY = day("friday", "Friday");
const MONDAY = day("monday", "Monday");
const WORDS = "Only if the boat is back";

async function surveyUp() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Survey the harbour",
    intent: intentOf("survey the harbour"),
  });
  await tick();
  const spec = h.specs[0];
  if (!spec?.onCard || !spec.onCloseCard || !spec.onReply) throw new Error("no crewmate doors");
  await spec.onCard(SURVEY);
  await endTurn(crewmate, taskId, "I put up the question.");
  const card = h.supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
  if (!card?.offerId || !card.lifecycleId) throw new Error("the question did not go up");
  const { id } = card;
  h.supervisor.cards.seen(id, card.offerId);
  const enter = (change: { answers?: FrameAnswer[]; words?: string }) =>
    h.cardDrafts.change(id, {
      since: h.cardDrafts.of(id).revision,
      lifecycle: card.lifecycleId as string,
      ...change,
    });
  const withdraw = () => spec.onCloseCard?.({ cardId: id, reason: REASON });
  const drawn = () => {
    h.supervisor.cards.flushBroadcast();
    return h.cards().find((entry) => entry.id === id);
  };
  return { ...h, crewmate, spec, taskId, id, enter, withdraw, drawn };
}

describe("what the captain left on a card its crewmate withdrew", () => {
  it("counts what is not sent, goes as one reply that leaves the card up, and goes with its Close", async () => {
    const h = await surveyUp();
    h.enter({ answers: [FRIDAY], words: WORDS });
    await h.withdraw();
    expect(h.drawn()?.ended).toBeDefined();
    expect(h.cardDrafts.of(h.id)).toMatchObject({
      answers: [FRIDAY],
      words: WORDS,
      unsentPicks: 1,
    });

    h.supervisor.cardActions.replyFromView(
      h.id,
      { text: WORDS, answers: [FRIDAY] },
      undefined,
      null,
    );
    const sent = h.supervisor.cards.thread(h.id).messages.at(-1);
    expect(sent).toMatchObject({ who: "captain", text: WORDS, answers: [{ values: ["friday"] }] });
    // Sent, the pick shows on the card and counts no more.
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [FRIDAY], words: "", unsentPicks: 0 });
    expect(h.drawn()?.ended).toBeDefined();
    await vi.waitFor(() =>
      expect(h.crewmate.promptCalls.at(-1)).toContain(threadEndedCard(sent?.id as number)),
    );

    // Another pick than the one they sent is not sent.
    h.enter({ answers: [MONDAY] });
    expect(h.cardDrafts.of(h.id).unsentPicks).toBe(1);

    h.supervisor.pressNote(h.id);
    expect(h.drawn()).toBeUndefined();
    expect(h.cardDrafts.read()).toEqual([]);
    expect(h.enter({ answers: [FRIDAY] })).toEqual({ refused: "closed" });
  });

  it("does not count a pick they sent with a reply before the card ended", async () => {
    const h = await surveyUp();
    h.enter({ answers: [FRIDAY] });
    h.supervisor.cardActions.replyFromView(h.id, { answers: [FRIDAY] }, undefined, null);
    await h.withdraw();
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [FRIDAY], unsentPicks: 0 });
  });

  it("counts a pick of the option the card recommends, which reads as unchanged, but none the app made", async () => {
    const recommended = { ...MONDAY, changed: false };
    const own = await surveyUp();
    own.enter({ answers: [recommended] });
    await own.withdraw();
    expect(own.cardDrafts.of(own.id).unsentPicks).toBe(1);

    const app = await surveyUp();
    app.cardDrafts.prefill(app.id, app.cardDrafts.of(app.id).lifecycle, [recommended]);
    await app.withdraw();
    expect(app.cardDrafts.of(app.id)).toMatchObject({ answers: [recommended], unsentPicks: 0 });
  });

  // The page's rule for such a text, "never counted as one", on the card whose rows fold long values.
  it.each([
    { where: "stays with nothing to send", aside: false },
    { where: "leaves the stack when put aside", aside: true },
  ])("holds no pick for a long text they only opened to read, and $where", async ({ aside }) => {
    const h = await surveyUp();
    const ask: IntegrationAsk = {
      id: "ia-mail-1",
      kind: "integration",
      integration: "mcp-mail",
      connection: "mcp-mail#1",
      place: "Studio mail",
      action: "send_email",
      label: "Send an email",
      effect: "sends",
      reason: "The guest asked for the recording details.",
      signature: "send_email:sends",
      input: JSON.stringify({
        to: ["guest@example.com"],
        body: "The boat leaves the north basin at nine, so please be at the gate by half past eight with a warm coat. ".repeat(
          3,
        ),
      }),
      at: 1,
    };
    const reply = { ...ask, id: "ia-mail-2", action: "send_reply", signature: "send_reply:sends" };
    for (const each of [ask, reply]) {
      h.tasks.delivery.keepWriteAsk(h.taskId, each);
      h.supervisor.integrationAsks.askIntegration(h.taskId, each);
    }
    const id = `integration-ask-${ask.id}`;
    const card = h.supervisor.cards.snapshot().find((entry) => entry.id === id);
    const mark = card?.body.match(/data-inf-fold="([^"]+)"/)?.[1];
    if (!card?.offerId || !card.lifecycleId || !mark) throw new Error("no folded text went up");
    h.supervisor.cards.seen(id, card.offerId);
    h.cardDrafts.change(id, {
      since: 0,
      lifecycle: card.lifecycleId,
      answers: [{ name: OPENED_TEXT_ANSWER + mark, values: [], labels: [], changed: true }],
    });
    if (aside) h.supervisor.cards.setMinimized(id, true);
    await h.spec.onCloseCard?.({ cardId: id, reason: REASON });
    const ended = h.supervisor.cards.ended.stack().find((entry) => entry.id === id);
    expect(ended === undefined).toBe(aside);
    if (!aside) expect(h.cardDrafts.of(id).unsentPicks).toBe(0);
  });

  it("stays put aside, marked ended, across a restart, and comes forward when they bring it back", async () => {
    const h = await surveyUp();
    h.enter({ answers: [FRIDAY] });
    h.supervisor.cards.setMinimized(h.id, true);
    await h.withdraw();
    expect(h.drawn()).toMatchObject({ minimized: true, ended: { reason: REASON } });
    h.supervisor.disposeAll();

    const fresh = reboot({ paths: h.paths, db: h.db, workspace: h.workspace }, vi.fn(), {
      endedCardDrafts: h.cardDrafts,
    });
    const restored = () => fresh.cards.ended.stack().find((entry) => entry.id === h.id);
    expect(restored()).toMatchObject({ minimized: true, ended: { reason: REASON } });
    expect(fresh.cards.places().places).toEqual([
      { id: h.id, place: { place: "aside", ended: true } },
    ]);
    fresh.cards.showOpenCard(h.id);
    expect(restored()?.ended).toBeDefined();
    expect(restored()?.minimized).toBeUndefined();
    fresh.pressNote(h.id);
    expect(h.cardDrafts.read()).toEqual([]);
    fresh.disposeAll();
  });

  // The key and the minus's Option-click put every card aside, an ended one with them.
  it("is put aside after it ended while something is unsent, unseen by the crew, and stays in front once nothing is", async () => {
    const h = await surveyUp();
    h.enter({ answers: [FRIDAY] });
    await h.withdraw();
    const { cards } = h.supervisor;
    const crewReads = () =>
      JSON.stringify({
        place: cards.place(h.id),
        told: cards.ended.told.get(h.id),
        offStack: cardMoveLines["card-aside"].readValue(cards.places()),
      });
    const before = crewReads();
    cards.setMinimized(h.id, true);
    expect(h.drawn()).toMatchObject({ minimized: true, ended: { reason: REASON } });
    expect(cards.places().places).toEqual([{ id: h.id, place: { place: "aside", ended: true } }]);
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [FRIDAY], unsentPicks: 1 });
    expect(crewReads()).toBe(before);

    cards.setMinimized(h.id, false);
    h.supervisor.cardActions.replyFromView(h.id, { answers: [FRIDAY] }, undefined, null);
    cards.setMinimized(h.id, true);
    expect(h.drawn()?.minimized).toBeUndefined();
    expect(cards.places().places).toEqual([{ id: h.id, place: { place: "ended" } }]);
  });

  // The captain's own pick for the minus of such a card: "Put the card aside with its picks; Close stays below".
  it("goes aside with its picks on its minus while something is unsent, and closes on it once nothing is", async () => {
    const h = await surveyUp();
    h.enter({ answers: [FRIDAY] });
    await h.withdraw();
    h.supervisor.close(h.id);
    expect(h.drawn()).toMatchObject({ minimized: true, ended: { reason: REASON } });
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [FRIDAY], unsentPicks: 1 });
    // Pressed again where it lies, as a window that had not heard the first press would.
    h.supervisor.close(h.id);
    expect(h.drawn()?.minimized).toBe(true);

    h.supervisor.cards.showOpenCard(h.id);
    h.supervisor.cardActions.replyFromView(h.id, { answers: [FRIDAY] }, undefined, null);
    h.supervisor.close(h.id);
    expect(h.drawn()).toBeUndefined();
    expect(h.cardDrafts.read()).toEqual([]);
  });

  it("counts a pick as sent in every window once the captain's command sent it", async () => {
    const h = await surveyUp();
    h.enter({ answers: [FRIDAY], words: WORDS });
    await h.withdraw();
    asTheCommand(() =>
      h.supervisor.cardActions.replyFromView(h.id, { answers: [FRIDAY] }, undefined, null),
    );
    // The words in the field are not what the command sent, so they stay.
    expect(h.draftFrames.at(-1)).toMatchObject({ cardId: h.id, words: WORDS, unsentPicks: 0 });
  });

  it("stays through its task's close, and goes as one reply", async () => {
    const h = await surveyUp();
    h.enter({ answers: [FRIDAY], words: WORDS });
    await h.supervisor.settling.settle.reportCardSettle(h.taskId, "discard");
    await tick();
    expect(h.drawn()).toMatchObject({ ended: { by: "host" } });
    expect(h.cardDrafts.of(h.id)).toMatchObject({
      answers: [FRIDAY],
      words: WORDS,
      unsentPicks: 1,
    });
    h.supervisor.cardActions.replyFromView(
      h.id,
      { text: WORDS, answers: [FRIDAY] },
      undefined,
      null,
    );
    expect(h.supervisor.cards.thread(h.id).messages.at(-1)).toMatchObject({
      who: "captain",
      text: WORDS,
      answers: [{ values: ["friday"] }],
    });
    expect(h.cardDrafts.of(h.id)).toMatchObject({ words: "", unsentPicks: 0 });
    expect(h.drawn()?.ended).toBeDefined();
  });

  it("leaves with a card put aside that holds only the app's own picks", async () => {
    const h = await surveyUp();
    h.cardDrafts.prefill(h.id, h.cardDrafts.of(h.id).lifecycle, [MONDAY]);
    h.supervisor.cards.setMinimized(h.id, true);
    await h.withdraw();
    expect(h.drawn()).toBeUndefined();
    expect(h.cardDrafts.read()).toEqual([]);
  });

  it.each([
    { where: "in front of the captain", aside: false },
    { where: "put aside", aside: true },
  ])(
    "tells its crewmate the same whether or not something is unsent on a card $where",
    async ({ aside }) => {
      // The crewmate's prompt names the minute, which could turn between the two runs.
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => void vi.useRealTimers());
      const told = async (entered: boolean) => {
        const h = await surveyUp();
        if (entered) h.enter({ answers: [FRIDAY], words: WORDS });
        if (aside) h.supervisor.cards.setMinimized(h.id, true);
        const answer = await h.withdraw();
        await tick();
        const { cards } = h.supervisor;
        const read = {
          answer,
          again: await h.withdraw(),
          place: cards.place(h.id),
          told: cards.ended.told.get(h.id),
          snapshot: cards.snapshot(),
          past: cards.past(h.id),
          facts: h.ledgerFacts,
          prompts: h.crewmate.promptCalls,
        };
        // Each run's own ids and times are not the crewmate's to compare.
        const said = JSON.stringify(read)
          .replaceAll(h.id, "card")
          .replaceAll(h.taskId, "task")
          .replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "id")
          .replaceAll(/\d{10,}/g, "time");
        expect(h.drawn() !== undefined).toBe(entered || !aside);
        return said;
      };
      const without = await told(false);
      expect(await told(true)).toBe(without);
      expect(without).toContain("Closed card");
    },
  );
});

/**
 * The captain's pick for a card that asked nothing when its task closed:
 * "Keep any crew card that holds something unsent".
 */
describe("a crew card that asked nothing, when its task closes", () => {
  const NOTE = { title: "The survey boat is booked", body: "<p>Thursday, 9:00.</p>", actions: [] };

  async function noteUp() {
    const h = await surveyUp();
    h.supervisor.cards.takeDown(h.id, "withdrawn");
    const id = "card-boat-note";
    h.supervisor.cards.put({
      ...NOTE,
      id,
      taskId: h.taskId,
      author: "crewmate",
      meta: "crewmate 1",
      priority: 30,
      status: "ready",
      createdAt: Date.now(),
    });
    const card = h.supervisor.cards.shown(id);
    if (!card?.offerId || !card.lifecycleId) throw new Error("the note did not go up");
    h.supervisor.cards.seen(id, card.offerId);
    const enter = (change: { answers?: FrameAnswer[]; words?: string }) =>
      h.cardDrafts.change(id, {
        since: h.cardDrafts.of(id).revision,
        lifecycle: card.lifecycleId as string,
        ...change,
      });
    const discard = async () => {
      await h.supervisor.settling.settle.reportCardSettle(h.taskId, "discard");
      await tick();
    };
    const drawn = () => {
      h.supervisor.cards.flushBroadcast();
      return h.cards().find((entry) => entry.id === id);
    };
    const key = h.tasks.get(h.taskId)?.key;
    return { ...h, id, enter, discard, drawn, key };
  }

  it("stays, saying its task closed, while it holds words they typed, and leaves as before without", async () => {
    const kept = await noteUp();
    kept.enter({ words: WORDS });
    await kept.discard();
    expect(kept.drawn()?.ended).toMatchObject({
      by: "host",
      line: `This card ended when ${kept.key} closed. Nothing on it waits on you.`,
    });
    expect(kept.cardDrafts.of(kept.id)).toMatchObject({ words: WORDS });
    // The crew reads it as gone, as it reads the note that left.
    expect(kept.supervisor.cards.ended.told.has(kept.id)).toBe(false);
    kept.supervisor.pressNote(kept.id);
    expect(kept.cardDrafts.read()).toEqual([]);

    const empty = await noteUp();
    await empty.discard();
    expect(empty.drawn()).toBeUndefined();
  });

  it("leaves with what was typed on it when the captain's own Drop task closed the task", async () => {
    const h = await noteUp();
    h.enter({ words: WORDS });
    expect(h.supervisor.hostOps.runTaskOp(h.taskId, "stop-task")).toBeUndefined();
    await tick();
    expect(h.tasks.get(h.taskId)?.closedReason).toBe("cancelled");
    expect(h.drawn()).toBeUndefined();
    expect(h.cardDrafts.read()).toEqual([]);
  });
});

/** Put off by its crewmate's reply, a card keeps its draft for its return; its task's close means it never returns. */
describe("a card put off when its task closes", () => {
  async function putOff(
    seen: boolean,
    enter: (h: Survey) => void,
    enterAfterReply?: (h: Survey) => void,
  ) {
    const h = await surveyUp();
    enter(h);
    if (!seen) h.supervisor.cards.setMinimized(h.id, true);
    h.supervisor.cardActions.replyFromView(
      h.id,
      { text: "Ask me when I say so." },
      undefined,
      null,
    );
    await tick();
    enterAfterReply?.(h);
    const message = h.supervisor.cards.thread(h.id).messages.at(-1);
    const answer = await h.spec.onReply?.({
      cardId: h.id,
      text: "I will wait for your word.",
      answersMessage: message?.id,
      putsOff: { kind: "word" },
    } as never);
    expect(h.supervisor.cards.putOffs.kept(h.id), String(answer)).toBeDefined();
    return h;
  }
  async function closeTask(h: Survey) {
    await h.supervisor.settling.settle.reportCardSettle(h.taskId, "discard");
    await tick();
  }
  type Survey = Awaited<ReturnType<typeof surveyUp>>;

  it.each([
    { where: "still up, ended by the put-off", seen: true },
    { where: "off the stack", seen: false },
  ])("keeps the pick it was put off with, $where", async ({ seen }) => {
    const h = await putOff(seen, (up) => up.enter({ answers: [FRIDAY] }));
    await closeTask(h);
    expect(h.drawn()).toMatchObject({ id: h.id, ended: expect.anything() });
    expect(h.drawn()?.minimized === true).toBe(!seen);
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [FRIDAY], unsentPicks: 1 });
    h.supervisor.pressNote(h.id);
    expect(h.cardDrafts.read()).toEqual([]);
  });

  it("does not come back for the app's own pick", async () => {
    const h = await putOff(false, (up) =>
      up.cardDrafts.prefill(up.id, up.cardDrafts.of(up.id).lifecycle, [MONDAY]),
    );
    await closeTask(h);
    expect(h.drawn()).toBeUndefined();
    expect(h.cardDrafts.read()).toEqual([]);
  });

  it("counts on the card still up only what was entered after the put-off, which holds the rest", async () => {
    const h = await putOff(true, (up) => up.enter({ answers: [FRIDAY] }));
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [FRIDAY], unsentPicks: 0 });
    h.enter({ answers: [MONDAY] });
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [MONDAY], unsentPicks: 1 });
  });

  it.each([
    { ending: "its task closes", closes: true },
    { ending: "it comes back", closes: false },
  ])("keeps the pick and words entered after the put-off once $ending", async ({ closes }) => {
    const h = await putOff(true, (up) => up.enter({ answers: [FRIDAY] }));
    h.enter({ answers: [MONDAY] });
    h.enter({ words: WORDS });
    if (closes) await closeTask(h);
    else h.supervisor.cards.putOffs.raiseForTask(h.taskId);
    expect(h.drawn()?.ended === undefined).toBe(!closes);
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [MONDAY], words: WORDS });
    // What every window was last told.
    expect(h.draftFrames.at(-1)).toMatchObject({ answers: [MONDAY], words: WORDS });
  });

  it.each([
    {
      how: "Send my answers",
      send: (h: Survey) => {
        const reply = { text: WORDS, answers: [MONDAY] };
        h.supervisor.cardActions.replyFromView(h.id, reply, undefined, null);
        h.supervisor.pressNote(h.id);
      },
    },
    {
      how: "the captain's command and the Close that carries the field's words",
      send: (h: Survey) => {
        asTheCommand(() =>
          h.supervisor.cardActions.replyFromView(h.id, { answers: [MONDAY] }, undefined, null),
        );
        h.supervisor.pressNote(h.id, undefined, { answers: withAnythingElse([], WORDS) });
      },
    },
  ])("never comes back for what the put-off held once $how sent it", async ({ send }) => {
    const h = await putOff(
      true,
      (up) => up.enter({ answers: [FRIDAY] }),
      (up) => up.enter({ words: WORDS }),
    );
    h.enter({ answers: [MONDAY] });
    send(h);
    expect(h.supervisor.cards.thread(h.id).messages.at(-1)).toMatchObject({ text: WORDS });
    await closeTask(h);
    expect(h.drawn()).toBeUndefined();
    expect(h.cardDrafts.read()).toEqual([]);
  });

  it("comes back after their Close with the pick they sent last, and without the words they sent", async () => {
    const h = await putOff(
      true,
      (up) => up.enter({ answers: [FRIDAY] }),
      (up) => up.enter({ words: WORDS }),
    );
    h.supervisor.cardActions.replyFromView(
      h.id,
      { text: WORDS, answers: [MONDAY] },
      undefined,
      null,
    );
    h.supervisor.pressNote(h.id);
    h.supervisor.cards.putOffs.raiseForTask(h.taskId);
    expect(h.drawn()?.ended).toBeUndefined();
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [MONDAY], words: "" });
  });

  it("keeps the put-off's words when the captain's command sent only a pick", async () => {
    const h = await putOff(
      true,
      (up) => up.enter({ answers: [FRIDAY] }),
      (up) => up.enter({ words: WORDS }),
    );
    asTheCommand(() =>
      h.supervisor.cardActions.replyFromView(h.id, { answers: [MONDAY] }, undefined, null),
    );
    h.supervisor.pressNote(h.id);
    h.supervisor.cards.putOffs.raiseForTask(h.taskId);
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [MONDAY], words: WORDS });
  });

  it("gives an ended card back what only its put-off kept, as an older version saved it", async () => {
    const h = await putOff(true, (up) => up.enter({ answers: [FRIDAY] }));
    h.supervisor.disposeAll();
    h.db.prepare("DELETE FROM card_drafts").run();
    const fresh = reboot({ paths: h.paths, db: h.db, workspace: h.workspace }, vi.fn(), {
      endedCardDrafts: h.cardDrafts,
    });
    expect(h.cardDrafts.of(h.id)).toMatchObject({ answers: [FRIDAY], unsentPicks: 0 });
    // A window that heard the draft further on takes the answer to its next change as news.
    const next = h.cardDrafts.change(h.id, {
      since: 40,
      lifecycle: h.cardDrafts.of(h.id).lifecycle as string,
      words: WORDS,
    });
    expect(next).toMatchObject({ draft: { revision: 41, words: WORDS } });
    fresh.disposeAll();
  });
});
