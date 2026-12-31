import { describe, expect, it, vi } from "vitest";
import {
  crewCard,
  drained,
  fakeClockEachTest,
  setup,
  tick,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";
import { InboxStore } from "../storage/inboxStore";
import { ANSWER_MISSING_OPENING } from "./captainWakes";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeClockEachTest();

/**
 * One answer counts for every captain message it answers (INF-6749's audit,
 * finding 3, which the captain chose to build). The audit saw one question
 * get two answers in the same card thread twice in a day: a question and
 * its one-word correction answered by one line, and a question passed on to
 * the crewmate whose card it was about. Each case here is one of those two,
 * through the real agent, card service and lane.
 */
describe("one answer for every message it answers", () => {
  type Fixture = ReturnType<typeof setup>;
  const finish = async (f: Fixture, text = "Noted.") => {
    f.session.emitTurnEnd(text);
    f.session.resolveNextPrompt();
    await tick();
  };
  const retries = (f: Fixture) =>
    f.session.prompts.filter((prompt) => prompt.includes(ANSWER_MISSING_OPENING));

  // A line on the first mate's own card: a line alone on someone else's
  // card that ends no thread question is a comment and answers no message
  // sent from the main input (INF-8644, firstmateAgent.delivery.test.ts).
  it("ends a question and its correction on the one line that names both", async () => {
    const f = setup({ silent: true });
    const cardId = f.supervisor.addFirstmateCard({
      title: "Google setup keeps coming back",
      body: "<p>The Google setup card is back on the stack.</p>",
      actions: [],
    });
    vi.advanceTimersByTime(1_000);
    await f.agent.converse(
      "i dismissed this card multiple times, but it kept coming back by itself. why?",
    );
    await f.agent.converse('i meant "put aside"');
    const [question, correction] = f.tasks.capture.listAsks();
    await toolsOf(f.specs)
      .get("emit_card")
      ?.execute("c1", {
        id: cardId,
        reply:
          "Putting a card aside hides it without answering it; each new version brings it back.",
        ask_id: [question?.id, correction?.id],
      });
    await finish(f, "Answered on its card.");
    await tick();

    for (const ask of f.tasks.capture.listAsks())
      expect(ask).toMatchObject({ delivery: "covered", answerCardId: cardId });
    expect(retries(f)).toEqual([]);
    expect(
      f.supervisor.cards.thread(cardId).messages.filter((line) => line.who === "firstmate"),
    ).toHaveLength(1);
  });

  it("ends a passed-on question on the crewmate's answer in its card's thread, without asking the first mate again", async () => {
    const f = setup({
      silent: true,
      seedTasks: [
        {
          id: "strip",
          title: "Open the conversation from the strip",
          status: "idle",
          sessionFile: "/tmp/strip.jsonl",
        },
      ],
      seedCards: [
        crewCard(
          "card-strip-merge",
          "strip",
          "Open the conversation from the strip",
          "<p>Ready.</p>",
        ),
      ],
    });
    vi.advanceTimersByTime(1_000);
    await f.agent.converse("wait why does the highlight look like this?");
    await toolsOf(f.specs).get("steer_crewmate")?.execute("s1", {
      task_id: "strip",
      message:
        "The captain asked why the hover highlight is a thin band. Answer him in your card's thread.",
    });
    await finish(f, "I passed your question on.");
    const [request] = new InboxStore(f.db).pendingResponses("strip");
    if (!request) throw new Error("No open request on the strip task");

    const line = f.supervisor.cards.replyAs(
      { actor: "crewmate", taskId: "strip" },
      {
        cardId: "card-strip-merge",
        text: "I lit each round on its own instead of the whole strip.",
        response: { requestId: request.id, responseId: "strip-r1", status: "answered" },
      },
    );
    expect(line.effect).toBe("reply-only");
    f.agent.pokeInbox();
    await drained(f.session, 2);
    expect(f.session.prompts[1]).toContain("do not write it again");
    await finish(f, "The crewmate answered on its card.");
    await tick();

    const [ask] = f.tasks.capture.listAsks();
    expect(ask).toMatchObject({ delivery: "covered", answerCardId: "card-strip-merge" });
    expect(ask?.answeredAt).not.toBeNull();
    expect(retries(f)).toEqual([]);
  });

  // The review of INF-6769: a closed card's dated clarification is off the
  // captain's stack, so it ends no message, as the first mate's own does not.
  it("keeps a passed-on question open when the crewmate's answer is a closed card's clarification", async () => {
    const f = setup({
      silent: true,
      seedTasks: [
        {
          id: "strip",
          title: "Open the conversation from the strip",
          status: "idle",
          sessionFile: "/tmp/strip.jsonl",
        },
      ],
      seedCards: [
        crewCard(
          "card-strip-merge",
          "strip",
          "Open the conversation from the strip",
          "<p>Ready.</p>",
        ),
      ],
    });
    vi.advanceTimersByTime(1_000);
    await f.agent.converse("wait why does the highlight look like this?");
    await toolsOf(f.specs).get("steer_crewmate")?.execute("s1", {
      task_id: "strip",
      message:
        "The captain asked why the hover highlight is a thin band. Answer him in your card's thread.",
    });
    await finish(f, "I passed your question on.");
    const [request] = new InboxStore(f.db).pendingResponses("strip");
    if (!request) throw new Error("No open request on the strip task");
    f.supervisor.cards.close("card-strip-merge", { kind: "crewmate", taskId: "strip" });

    const line = f.supervisor.cards.replyAs(
      { actor: "crewmate", taskId: "strip" },
      {
        cardId: "card-strip-merge",
        text: "I lit each round on its own instead of the whole strip.",
        response: { requestId: request.id, responseId: "strip-r1", status: "answered" },
      },
    );
    expect(line.effect).toBe("reply-only");
    f.agent.pokeInbox();
    await drained(f.session, 2);
    expect(f.session.prompts[1]).toContain("Answer the captain on the original card");
    expect(f.session.prompts[1]).not.toContain("do not write it again");
    await finish(f, "The crewmate answered.");
    await tick();

    expect(f.tasks.capture.listAsks()[0]?.answerCardId ?? null).not.toBe("card-strip-merge");
    expect(retries(f)).toHaveLength(1);
  });

  // INF-7157: the first mate answered a question on its card, started the
  // work for that question and its correction naming only the correction,
  // then closed the card. The question was left with no work running, the
  // app asked for a second answer, and that card later carried the
  // crewmate's finding ahead of the crewmate's own card. Work that names
  // both messages counts for both.
  it("keeps a question's started work counted when the work names it and its correction", async () => {
    const f = setup({ silent: true });
    vi.advanceTimersByTime(1_000);
    await f.agent.converse("the replies never went out, did it not work?");
    const [question] = f.tasks.capture.listAsks();
    await toolsOf(f.specs).get("emit_card")?.execute("c1", {
      id: "card-fm-replies",
      title: "The replies did not go out",
      body: "<p>I am checking why the replies did not go out.</p>",
      ask_id: question?.id,
    });
    await f.agent.converse("i mean the ones on GitHub");
    const [, correction] = f.tasks.capture.listAsks();
    await toolsOf(f.specs)
      .get("spawn_crewmate")
      ?.execute("s1", {
        title: "Find why the GitHub replies did not go out",
        goal: "Say why the GitHub replies did not go out.",
        user_words: "the replies never went out, did it not work? i mean the ones on GitHub",
        ask_id: [question?.id, correction?.id],
        shape: { kind: "fix" },
      });
    await toolsOf(f.specs)
      .get("close_card")
      ?.execute("k1", { card_id: "card-fm-replies", reason: "The task answers it." });
    await finish(f, "I started the work.");
    await tick();

    expect(retries(f)).toEqual([]);
  });
});
