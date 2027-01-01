import { setCurrentLanguage } from "@shared/i18n/current";
import { SOURCE_LANGUAGE } from "@shared/i18n/languages";
import { describe, expect, it, vi } from "vitest";
import {
  drained,
  fakeClockEachTest,
  setup,
  tick,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ANSWER_NOTICE_TITLE } from "./answerDelivery";
import { ANSWER_MISSING_OPENING, TAKEN_BACK_OPENING } from "./captainWakes";

fakeClockEachTest();

/**
 * Taking back a message (docs/task-capture.md, "Taking back a message"),
 * from INF-6763's approved plan: the captain takes back their newest
 * message within one minute, the first mate's actions credited to it are
 * refused, and the first mate is asked to undo what it already did.
 */
describe("FirstmateAgent taking back a message", () => {
  type Fixture = ReturnType<typeof setup>;
  const finish = async (f: Fixture, text = "Noted.") => {
    f.session.emitTurnEnd(text);
    f.session.resolveNextPrompt();
    await tick();
  };
  const newest = (f: Fixture) => {
    const ask = f.tasks.capture.listAsks().at(-1);
    if (!ask) throw new Error("no message was saved");
    return ask;
  };
  const createTask = (f: Fixture, params: Record<string, unknown>) =>
    toolsOf(f.specs)
      .get("create_task")
      ?.execute("t", { goal: `${params.title} is done.`, ...params, kind: "fix" });
  const textOf = (result: { content: { text?: string }[] } | undefined) =>
    result?.content[0]?.text ?? "";
  const lane = (f: Fixture) => new InboxStore(f.db).allFor(FIRSTMATE_RECIPIENT);
  const noticeOf = (f: Fixture) =>
    f.supervisor.cards.snapshot().find((card) => card.title === ANSWER_NOTICE_TITLE);

  it("withdraws a message no turn read, and never serves it", async () => {
    const options = { silent: true, failCreate: "Conversation could not start." };
    const f = setup(options);
    await f.agent.converse("start a task to delete the old logs");
    expect(lane(f)).toHaveLength(1);
    expect(f.agent.takeBack(newest(f).id)).toEqual({ outcome: "withdrawn" });
    expect(lane(f)).toEqual([]);
    options.failCreate = "";
    f.agent.pokeInbox();
    await tick();
    expect(f.session.prompts).toEqual([]);
    expect(newest(f).turnState).not.toBe("open");
  });

  it("types the line of a message no turn read as withdrawn, and never of one a turn is reading", async () => {
    // The review of the desktop take back: the window words "taken back
    // before your first mate read it" from this fact, never from a missing line.
    const options = { silent: true, failCreate: "Conversation could not start." };
    const f = setup(options);
    await f.agent.converse("start a task to delete the old logs");
    const unread = newest(f);
    // A saved line keeps its English beside the fact whatever the core speaks
    // (docs/i18n.md, "Saved facts"), for a reader that words nothing itself.
    setCurrentLanguage("zh-Hans");
    try {
      expect(f.agent.takeBack(unread.id)).toEqual({ outcome: "withdrawn" });
    } finally {
      setCurrentLanguage(SOURCE_LANGUAGE);
    }
    expect(f.tasks.capture.lastTurn()).toMatchObject({
      askId: unread.id,
      reply: { withdrawn: true, text: "Reverted before your first mate read it" },
    });
    expect(f.events.filter((event) => event.type === "firstmate_reply").at(-1)).toMatchObject({
      askId: unread.id,
      withdrawn: true,
    });

    options.failCreate = "";
    await f.agent.converse("start a task to archive the old logs");
    await drained(f.session, 1);
    const reading = newest(f);
    await f.agent.converse({ text: "archive only last year's logs", replaces: reading.id });
    expect(f.tasks.capture.lastTurn()?.previous).toMatchObject({
      askId: reading.id,
      takenBack: true,
    });
    expect(f.tasks.capture.lastTurn()?.previous?.reply).toBeNull();
    expect(
      f.events.filter((event) => event.type === "firstmate_reply" && event.askId === reading.id),
    ).toEqual([]);
  });

  it("drops a message taken back while it is still being handed to the first mate", async () => {
    let release = () => {};
    const sourceRead = new Promise<never>((resolve) => {
      release = () => resolve(undefined as never);
    });
    const f = setup({ silent: true, selfSourceFactsAsync: () => sourceRead });
    const sending = f.agent.converse("start a task to delete the old logs");
    // tick() would wait for this hand-off itself, which the source read holds.
    await vi.waitFor(() => expect(f.tasks.capture.listAsks()).toHaveLength(1));
    expect(f.agent.takeBack(newest(f).id)).toEqual({ outcome: "withdrawn" });
    release();
    await sending;
    await tick();
    expect(f.session.prompts).toEqual([]);
    expect(f.session.steers).toEqual([]);
    expect(lane(f)).toEqual([]);
  });

  it("withdraws a message whose steer the running turn refused", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("look at the build logs");
    const steer = f.session.steer;
    f.session.steer = async () => {
      throw new Error("The session refused the steer.");
    };
    await f.agent.converse({ text: "start a task to delete the old logs" });
    const ask = newest(f);
    f.session.steer = steer;
    expect(f.agent.takeBack(ask.id)).toEqual({ outcome: "withdrawn" });
    expect(f.session.steers.filter((text) => text.includes(TAKEN_BACK_OPENING))).toEqual([]);
    expect(
      lane(f).filter((row) => row.facts?.kind === "captain-turn" && row.facts.askId === ask.id),
    ).toEqual([]);
    expect(f.tasks.capture.getAsk(ask.id)?.turnState).not.toBe("open");
    expect(f.tasks.capture.lastTurn()?.reply).toMatchObject({ withdrawn: true });
    await finish(f);
  });

  it("refuses a call naming the taken-back message, and one naming none in the turn that read it", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    const ask = newest(f);
    expect(f.agent.takeBack(ask.id)).toEqual({ outcome: "stopping" });
    expect(f.session.steers.at(-1)).toContain(`${TAKEN_BACK_OPENING} ${ask.id}`);
    const named = await createTask(f, { title: "Delete the old logs", ask_id: ask.id });
    expect(textOf(named)).toContain(`The captain took back message ${ask.id}`);
    const unnamed = await createTask(f, { title: "Delete the old logs" });
    expect(textOf(unnamed)).toContain(`The captain took back message ${ask.id}`);
    // Only a filing that names no message answers its origin alone; one naming
    // the message in a list beside a card's origin is still that message's work.
    const listed = await createTask(f, {
      title: "Delete the old logs",
      ask_id: [ask.id],
      origin: "card-cleanup-plan",
    });
    expect(textOf(listed)).toContain(`The captain took back message ${ask.id}`);
    expect(f.tasks.list().map((task) => task.title)).not.toContain("Delete the old logs");
    await finish(f);
  });

  it("lets a call through that names another message or no message", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    const first = newest(f);
    await f.agent.converse({ text: "also file the pagination bug" });
    const second = newest(f);
    expect(second.id).not.toBe(first.id);
    // The second message is the newest now, so the first can no longer be taken back.
    expect(f.agent.takeBack(first.id)).toEqual({ outcome: "refused", reason: "not-newest" });
    expect(f.agent.takeBack(second.id)).toEqual({ outcome: "stopping" });
    const other = await createTask(f, { title: "Delete the old logs", ask_id: first.id });
    expect(textOf(other)).not.toContain("took back");
    const unrelated = await createTask(f, { title: "Tidy the logs folder", ask_id: "" });
    expect(textOf(unrelated)).not.toContain("took back");
    expect(f.tasks.list().map((task) => task.title)).toEqual(
      expect.arrayContaining(["Delete the old logs", "Tidy the logs folder"]),
    );
    await finish(f);
  });

  // The delivery record saves a listed call for the listed messages alone,
  // so the gate counts the same ones and never refuses work the undo would
  // not list.
  it("lets a call through that lists only another message, and refuses a list naming the taken-back one", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    const first = newest(f);
    await f.agent.converse({ text: "also file the pagination bug" });
    const second = newest(f);
    expect(f.agent.takeBack(second.id)).toEqual({ outcome: "stopping" });
    const listed = await createTask(f, { title: "Delete the old logs", ask_id: [first.id] });
    expect(textOf(listed)).not.toContain("took back");
    for (const ask_id of [[second.id], [first.id, second.id]]) {
      const refused = await createTask(f, { title: "File the pagination bug", ask_id });
      expect(textOf(refused), ask_id.join("+")).toContain(
        `The captain took back message ${second.id}`,
      );
    }
    const titles = f.tasks.list().map((task) => task.title);
    expect(titles).toContain("Delete the old logs");
    expect(titles).not.toContain("File the pagination bug");
    const filed = f.tasks.list().find((task) => task.title === "Delete the old logs");
    const refs = (id: string) =>
      f.tasks.capture.getAsk(id)?.deliveryFacts.entries.map((entry) => entry.ref);
    expect({ first: refs(first.id), second: refs(second.id) }).toEqual({
      first: [filed?.id],
      second: [],
    });
    await finish(f);
  });

  it("asks the first mate once, after the turn, to undo what the message caused, by task key", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    const ask = newest(f);
    await createTask(f, { title: "Delete the old logs" });
    const filed = f.tasks.list().find((task) => task.title === "Delete the old logs");
    expect(filed).toBeDefined();
    expect(f.agent.takeBack(ask.id)).toEqual({ outcome: "stopping" });
    await finish(f);
    await drained(f.session, 2);
    const wake = f.session.prompts[1] ?? "";
    expect(wake).toContain(`${TAKEN_BACK_OPENING} ${ask.id}`);
    expect(wake).toContain(
      `create_task on task ${filed?.id} (${filed?.key || filed?.id}) "Delete the old logs"`,
    );
    expect(wake).toContain('Set ask_id to "" on each of these calls.');
    await finish(f, "Dropped it.");
    await tick();
    // Counted across prompts, since two queued wakes may share one turn.
    const served = f.session.prompts.join("\n").split(`${TAKEN_BACK_OPENING} ${ask.id}`);
    expect(served).toHaveLength(2);
    expect(f.agent.takeBack(ask.id)).toEqual({ outcome: "refused", reason: "taken-back" });
  });

  // INF-8248: work given ask_id "" answers no message, so the message's
  // delivery record leaves it out and its take back never asks the first
  // mate to undo it; work that leaves ask_id out is still the message's.
  it("keeps work given an empty ask_id off the message's record and its undo list", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    const ask = newest(f);
    await createTask(f, { title: "Tidy the logs folder", ask_id: "" });
    await createTask(f, { title: "Delete the old logs" });
    const unrelated = f.tasks.list().find((task) => task.title === "Tidy the logs folder");
    const filed = f.tasks.list().find((task) => task.title === "Delete the old logs");
    expect(newest(f).deliveryFacts.entries.map((entry) => entry.ref)).toEqual([filed?.id]);
    await finish(f);
    expect(f.agent.takeBack(ask.id)).toEqual({ outcome: "undoing" });
    await drained(f.session, 2);
    const wake = f.session.prompts.find((prompt) => prompt.includes(TAKEN_BACK_OPENING)) ?? "";
    expect(wake).toContain(`create_task on task ${filed?.id}`);
    expect(wake).not.toContain(unrelated?.id ?? "unfiled");
    expect(wake).not.toContain("Tidy the logs folder");
    await finish(f, "Dropped it.");
  });

  it("lists an action for the message that took effect after the take back", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("drop the old logs task");
    const ask = newest(f);
    await createTask(f, { title: "Old logs", ask_id: "" });
    const filed = f.tasks.list().find((task) => task.title === "Old logs");
    const settling = toolsOf(f.specs)
      .get("settle_task")
      ?.execute("t", { task_id: filed?.id, mode: "discard", closing_sentence: "Dropped it." });
    expect(f.agent.takeBack(ask.id)).toEqual({ outcome: "stopping" });
    await settling;
    expect(f.tasks.get(filed?.id ?? "")?.status).toBe("dropped");
    await finish(f);
    await drained(f.session, 2);
    expect(f.session.prompts[1]).toContain(`settle_task on task ${filed?.id}`);
  });

  it("gives a taken-back message no answer retry and no notice", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    const ask = newest(f);
    expect(f.agent.takeBack(ask.id)).toEqual({ outcome: "stopping" });
    await finish(f);
    await tick();
    expect(f.session.prompts.filter((prompt) => prompt.includes(ANSWER_MISSING_OPENING))).toEqual(
      [],
    );
    expect(f.supervisor.cards.snapshot().map((card) => card.title)).not.toContain(
      ANSWER_NOTICE_TITLE,
    );
    expect(f.tasks.capture.getAsk(ask.id)?.delivery).toBe("covered");
  });

  // The phone's take-back journey (INF-6775): the first mate closed the
  // message's turn and its one retry with words alone, so the notice went
  // up, and the replacement sent within the minute left it standing.
  it("takes down the notice of a message the captain replaces", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("chart the buoys by colour");
    const first = newest(f);
    await finish(f);
    await drained(f.session, 2);
    await finish(f);
    await vi.waitFor(() => expect(noticeOf(f)?.id).toBe(`card-ask-${first.id}`));

    await f.agent.converse({
      text: "chart the buoys by colour, then by depth",
      replaces: first.id,
    });
    expect(noticeOf(f)).toBeUndefined();
    expect(f.tasks.capture.getAsk(first.id)?.delivery).toBe("covered");
    await drained(f.session, 3);
    await finish(f);
    await tick();
    expect(f.supervisor.cards.snapshot().map((card) => card.id)).not.toContain(
      `card-ask-${first.id}`,
    );
  });

  it("raises no notice for a message replaced while its answer retry waits", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("chart the buoys by colour");
    await drained(f.session, 1);
    // Sent while the first message's turn runs: that turn reads it too.
    await f.agent.converse("and mark the harbour entrance");
    const second = newest(f);
    await finish(f);
    // Each message has its own retry, served alone: the second one waits on the lane.
    await drained(f.session, 2);
    const retrying = () =>
      lane(f).flatMap((row) => (row.facts?.kind === "answer-missing" ? [row.facts.askId] : []));
    expect(retrying()).toEqual([second.id]);

    await f.agent.converse({
      text: "mark the harbour entrance and the north basin",
      replaces: second.id,
    });
    // Every turn served from here on ends with words alone, as the first two did.
    for (let ended = 1; ended < f.session.prompts.length; ended += 1) await finish(f);
    expect(f.supervisor.cards.snapshot().map((card) => card.id)).not.toContain(
      `card-ask-${second.id}`,
    );
    expect(f.tasks.capture.getAsk(second.id)?.delivery).toBe("covered");
  });

  it("asks for the undo at once when the turn that acted on the message already ended", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    const ask = newest(f);
    await createTask(f, { title: "Delete the old logs" });
    await finish(f, "Filed it.");
    expect(f.agent.takeBack(ask.id)).toEqual({ outcome: "undoing" });
    await drained(f.session, 2);
    expect(f.session.prompts[1]).toContain(`${TAKEN_BACK_OPENING} ${ask.id}`);
  });

  it("refuses a take back past one minute", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    await finish(f, "Filed it.");
    vi.setSystemTime(Date.now() + 60_001);
    expect(f.agent.takeBack(newest(f).id)).toEqual({ outcome: "refused", reason: "past-window" });
    expect(f.agent.takeBack("no-such-message")).toEqual({ outcome: "refused", reason: "unknown" });
  });

  // The review of a call's finished request (docs/live-voice.md, "The
  // bridge"): the call shows no draft, so a mistaken flag minutes later
  // must not take back work the first mate already finished.
  it("takes back a message a call's request replaces only within the minute", async () => {
    const f = setup({ silent: true });
    await f.agent.converse({ text: "Show me the next.", spoken: true });
    const first = newest(f);
    await finish(f);
    await f.agent.converse({
      text: "Show me the next important card.",
      spoken: true,
      replaces: first.id,
    });
    expect(newest(f).correctionOf).toBe(first.id);
    await finish(f);

    await f.agent.converse({ text: "Remind me tomorrow morning.", spoken: true });
    const late = newest(f);
    await finish(f);
    vi.setSystemTime(Date.now() + 60_001);
    await f.agent.converse({
      text: "Remind me tomorrow morning to check the release notes.",
      spoken: true,
      replaces: late.id,
    });
    expect(newest(f).correctionOf).toBeUndefined();
    expect(f.tasks.capture.getAsk(late.id)?.takenBackAt).toBeUndefined();
  });

  // The captain's choice on the same review: only the whole request shows,
  // so no turn runs to say nothing came of the part it finished.
  it("runs no undo turn for a message a call's request finished when nothing came of it", async () => {
    const f = setup({ silent: true });
    await f.agent.converse({ text: "Show me the next.", spoken: true });
    const answered = newest(f);
    // The voice is handed the reply before the turn that wrote it ends.
    f.agent.spokenOnCall([answered.id]);
    await finish(f, "Here is the next card.");
    await f.agent.converse({
      text: "Show me the next important card.",
      spoken: true,
      replaces: answered.id,
    });
    await drained(f.session, 2);
    expect(f.session.prompts[1]).toContain("Show me the next important card.");
    // Sent into the running turn, which still holds it when the rest arrives.
    await f.agent.converse({ text: "Remind me tomorrow morning.", spoken: true });
    const held = newest(f);
    await f.agent.converse({
      text: "Remind me tomorrow morning to check the release notes.",
      spoken: true,
      replaces: held.id,
    });
    const told = f.session.steers.filter((text) => text.includes(TAKEN_BACK_OPENING));
    expect(told.map((text) => text.includes(held.id))).toEqual([true]);
    await finish(f, "I will remind you.");
    await tick();
    expect(f.session.prompts.filter((text) => text.includes(TAKEN_BACK_OPENING))).toEqual([]);
    expect(lane(f).filter((row) => row.facts?.kind === "taken-back")).toEqual([]);
  });

  it("still asks for the undo of what a message a call's request finished caused", async () => {
    const f = setup({ silent: true });
    await f.agent.converse({ text: "Start a task to delete the old logs.", spoken: true });
    const first = newest(f);
    await createTask(f, { title: "Delete the old logs" });
    f.agent.spokenOnCall([first.id]);
    await finish(f, "Filed it.");
    await f.agent.converse({
      text: "Start a task to delete the old logs from last year.",
      spoken: true,
      replaces: first.id,
    });
    await drained(f.session, 2);
    expect(f.session.prompts.join("\n")).toContain(`${TAKEN_BACK_OPENING} ${first.id}`);
  });

  it("takes back the newest message when a replacement names it, and hands its words to the undo", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    const first = newest(f);
    await createTask(f, { title: "Delete the old logs" });
    await finish(f, "Filed it.");
    await f.agent.converse({ text: "start a task to archive the old logs", replaces: first.id });
    const second = newest(f);
    expect(second.correctionOf).toBe(first.id);
    expect(f.tasks.capture.getAsk(first.id)?.takenBackAt).toBeDefined();
    await finish(f);
    await vi.waitFor(() =>
      expect(f.session.prompts.some((prompt) => prompt.includes(TAKEN_BACK_OPENING))).toBe(true),
    );
    const wake = f.session.prompts.find((prompt) => prompt.includes(TAKEN_BACK_OPENING)) ?? "";
    expect(wake).toContain(
      'They replaced it with a new message: "start a task to archive the old logs".',
    );
  });

  it("writes the undo turn's closing line beside the message it took back", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    const ask = newest(f);
    await createTask(f, { title: "Delete the old logs" });
    await finish(f, "Filed it.");
    expect(f.agent.takeBack(ask.id)).toEqual({ outcome: "undoing" });
    await drained(f.session, 2);
    await finish(f, "Took it back: dropped its task.");
    expect(f.tasks.capture.lastTurn()).toMatchObject({
      askId: ask.id,
      reply: { text: "Took it back: dropped its task." },
    });
    const lines = f.events.filter((event) => event.type === "firstmate_reply");
    expect(lines.at(-1)).toMatchObject({ text: "Took it back: dropped its task.", askId: ask.id });
  });

  it("keeps the line beside a replacement whose turn also carries the undo", async () => {
    const f = setup({ silent: true });
    await f.agent.converse("start a task to delete the old logs");
    const first = newest(f);
    await createTask(f, { title: "Delete the old logs" });
    await finish(f, "Filed it.");
    await f.agent.converse({ text: "start a task to archive the old logs", replaces: first.id });
    const second = newest(f);
    await drained(f.session, 2);
    expect(f.session.prompts[1]).toContain(`${TAKEN_BACK_OPENING} ${first.id}`);
    await createTask(f, { title: "Archive the old logs", ask_id: second.id });
    await finish(f, "Dropped the delete task and filed the archive task.");
    expect(f.tasks.capture.lastTurn()).toMatchObject({
      askId: second.id,
      reply: { text: "Dropped the delete task and filed the archive task." },
      previous: { askId: first.id, takenBack: true, reply: { text: "Filed it." } },
    });
  });
});
