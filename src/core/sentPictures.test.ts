/**
 * INF-7521's approved plan, part 1 (the captain's Approve and build): each
 * picture the captain sends stays linked to the record that sent it - a
 * reply under a card on either route, a message to the first mate and a
 * line in a task's Crewmate tab - and one core read answers it, or says its
 * kept copy is gone or changed, without a view ever learning where it lives.
 * Each case drives the real supervisor or first mate through its harness
 * and reads back through `inf:pictures:sent`'s own method.
 */
import { createHash } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import type { SentPictureOwner } from "@shared/attachments";
import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../tests/helpers/crewHarness";
import {
  setup as setupFirstmate,
  tick as tickFirstmate,
} from "../../tests/helpers/firstmateHarness";
import { taskProtocolFixture } from "../../tests/helpers/taskProtocol";
import { attachmentPath, keepImages } from "./attachments";
import type { CrewmateSpec } from "./orchestrator/crewSession";
import { EMIT_CARD_TOOL } from "./pi/cardTool";
import { bindTool } from "./session/tools";
import { seedTask } from "./tasks/seedTask";

fakeCrewTimersEachTest();

// Two real PNGs: one transparent pixel, and one red pixel.
const CLEAR =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HJ3AAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=";
const RED =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
const picture = (data: string, name: string) => ({ mimeType: "image/png" as const, data, name });
const bytesOf = (data: string) => Buffer.from(data, "base64").length;
const sha = (data: string) =>
  createHash("sha256").update(Buffer.from(data, "base64")).digest("hex");

/** A started crewmate task with one card of its own up. */
async function crewmateCard() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Redesign the settings page",
    intent: intentOf("redesign the settings page"),
  });
  await tick();
  const emitCard = bindTool(EMIT_CARD_TOOL, h.specs.at(-1) as CrewmateSpec);
  await emitCard.run({
    title: "Which layout should the settings page use",
    body: "<p>Keep the current layout, or move to two columns.</p>",
    actions: [
      { id: "two", label: "Two columns", follows: "Its author takes it from here.", default: true },
      { id: "keep", label: "Keep it", follows: "Its author takes it from here." },
    ],
  });
  crewmate.emit({ type: "turn_end", taskId });
  crewmate.finishPrompt();
  await tick();
  const card = h.cardStore.listOpen().find((entry) => entry.taskId === taskId);
  if (!card) throw new Error("the crewmate's card did not go up");
  return { ...h, crewmate, taskId, card };
}

describe("a picture the captain sent reads back from the record that sent it", () => {
  it("links a reply under a crewmate's card to one kept copy, which its steer names too", async () => {
    const h = await crewmateCard();
    const thread = h.supervisor.cardActions.replyToCard(h.card.id, "This one, on my phone", [
      picture(RED, "IMG_2041.png"),
    ]);
    await tick();
    const line = thread.messages.at(-1);
    expect(line?.sent?.owner).toEqual({ kind: "card-message", id: line?.id });
    expect(line?.sent?.pictures).toEqual([
      { id: expect.any(String), name: "IMG_2041.png", mimeType: "image/png", bytes: bytesOf(RED) },
    ]);
    const owner = line?.sent?.owner as SentPictureOwner;
    expect(h.tasks.capture.sentPicture(owner, 1)).toEqual({
      state: "ready",
      mimeType: "image/png",
      data: RED,
    });
    // One copy per send: the steer that delivered it names the same copy.
    const steer = h.tasks.timeline(h.taskId).findLast((event) => event.kind === "steered");
    const delivered = (steer?.data?.pictures ?? []) as { id: string }[];
    expect(delivered.map((ref) => ref.id)).toEqual([line?.sent?.pictures[0]?.id]);
    // Read again, the thread carries the same link.
    expect(h.supervisor.cards.thread(h.card.id).messages.at(-1)?.sent).toEqual(line?.sent);
  });

  it("links a reply under the first mate's card and its message to the same one kept copy", async () => {
    const h = setupFirstmate({ silent: true });
    const id = h.supervisor.cards.addFirstmateCard({
      title: "Pick the plan picker",
      body: "<p>Which picker do you mean?</p>",
      actions: [],
    });
    const thread = h.supervisor.cardActions.replyToCard(id, "This one", [
      picture(CLEAR, "picker.png"),
    ]);
    await tickFirstmate();
    const line = thread.messages.at(-1);
    const [ask] = h.tasks.capture.listAsks();
    expect(ask?.attachments.map((ref) => ref.id)).toEqual([line?.sent?.pictures[0]?.id]);
    expect(ask?.attachments[0]?.sha256).toBe(sha(CLEAR));
    const fromLine = h.tasks.capture.sentPicture(line?.sent?.owner as SentPictureOwner, 1);
    const fromAsk = h.tasks.capture.sentPicture({ kind: "ask", id: ask?.id ?? "" }, 1);
    expect(fromLine).toEqual({ state: "ready", mimeType: "image/png", data: CLEAR });
    expect(fromAsk).toEqual(fromLine);
    // The conversation draws the reply once, as the message, with its pictures.
    const [round] = h.tasks.capture.conversation().rounds;
    expect(round).toMatchObject({
      kind: "reply",
      sent: { owner: { kind: "ask", id: ask?.id }, pictures: [{ name: "picker.png" }] },
    });
  });

  it("reads each of a message's pictures back in the order it sent them", async () => {
    const h = setupFirstmate({ silent: true });
    await h.agent.converse({
      text: "The total jumps on yearly, see this",
      images: [picture(CLEAR, "before.png"), picture(RED, "after.png")],
    });
    await tickFirstmate();
    const [round] = h.tasks.capture.conversation().rounds;
    if (round?.kind !== "message" || !round.sent)
      throw new Error("the message carries no pictures");
    expect(round.sent.pictures.map((each) => each.name)).toEqual(["before.png", "after.png"]);
    expect(h.tasks.capture.sentPicture(round.sent.owner, 1)).toMatchObject({ data: CLEAR });
    expect(h.tasks.capture.sentPicture(round.sent.owner, 2)).toMatchObject({ data: RED });
  });

  it("keeps a Crewmate tab line's picture on its steer once the lane has delivered it", async () => {
    const h = await crewmateCard();
    const sent = await h.supervisor.steer.steerFromCrewmateTab(h.taskId, "Match this spacing", {
      images: [picture(RED, "spacing.png")],
    });
    expect(sent).toEqual({ ok: true });
    await tick();
    const steer = h.tasks.timeline(h.taskId).findLast((event) => event.kind === "steered");
    expect(steer?.actor).toBe("captain");
    expect(h.tasks.capture.sentPicture({ kind: "steer", id: steer?.id ?? 0 }, 1)).toEqual({
      state: "ready",
      mimeType: "image/png",
      data: RED,
    });
  });

  it("says gone for a missing copy and changed for an altered one, and refuses a picture never sent", async () => {
    const h = await crewmateCard();
    const thread = h.supervisor.cardActions.replyToCard(h.card.id, "Both screens", [
      picture(CLEAR, "first.png"),
      picture(RED, "second.png"),
    ]);
    await tick();
    const line = thread.messages.at(-1);
    const owner = line?.sent?.owner as SentPictureOwner;
    const steer = h.tasks.timeline(h.taskId).findLast((event) => event.kind === "steered");
    const [first, second] = (steer?.data?.pictures ?? []) as Parameters<typeof attachmentPath>[0][];
    if (!first || !second) throw new Error("the steer names no copies");
    rmSync(attachmentPath(first));
    writeFileSync(attachmentPath(second), Buffer.from(CLEAR, "base64"));
    expect(h.tasks.capture.sentPicture(owner, 1)).toEqual({ state: "gone" });
    expect(h.tasks.capture.sentPicture(owner, 2)).toEqual({ state: "changed" });
    expect(() => h.tasks.capture.sentPicture(owner, 3)).toThrow("No picture was sent there.");
    expect(() =>
      h.tasks.capture.sentPicture({ kind: "card-message", id: (line?.id ?? 0) + 1000 }, 1),
    ).toThrow("No picture was sent there.");
    expect(() => h.tasks.capture.sentPicture({ kind: "ask", id: "no-such-message" }, 1)).toThrow(
      "No picture was sent there.",
    );
    // A line the crewmate wrote names no picture of the captain's.
    const answer = h.supervisor.cards.addMessage(h.card.id, "crewmate", "Thanks.");
    expect(() => h.tasks.capture.sentPicture({ kind: "card-message", id: answer.id }, 1)).toThrow(
      "No picture was sent there.",
    );
  });

  it("never hands a view the place a steer's copy is kept", async () => {
    const f = taskProtocolFixture();
    seedTask(f.tasks, { id: "t1", title: "Fix the meter", status: "idle" });
    const [ref] = keepImages("steer-picture-1", [picture(RED, "meter.png")]);
    if (!ref) throw new Error("no copy was kept");
    f.tasks.turns.recordSteer("t1", {
      text: "This reading is wrong",
      actor: "captain",
      outcome: "mid-turn",
      via: "crewmate-tab",
      decision: null,
      cardId: null,
      inboxId: 7,
      pictures: [ref],
    });
    const detail = f.protocol.detail("t1");
    const steer = detail.events.find((event) => event.kind === "steered");
    expect(steer?.data).toEqual({
      outcome: "mid-turn",
      via: "crewmate-tab",
      decision: null,
      cardId: null,
      inboxId: 7,
    });
    expect(JSON.stringify(detail)).not.toContain(ref.file);
  });

  it("never hands a view the place a choice's carried copy is kept", () => {
    const f = taskProtocolFixture();
    seedTask(f.tasks, { id: "t1", title: "Fix the meter", status: "idle" });
    const [ref] = keepImages("choice-picture-1", [picture(RED, "meter.png")]);
    if (!ref) throw new Error("no copy was kept");
    f.tasks.capture.recordCardResolved("t1", {
      cardId: "card-t1-meter",
      title: "Which meter reading is right",
      action: "keep",
      carried: { files: "meter.log", pictures: [ref] },
    });
    const detail = f.protocol.detail("t1");
    const resolved = detail.events.find((event) => event.kind === "card_resolved");
    expect(resolved?.data).toEqual({
      cardId: "card-t1-meter",
      action: "keep",
      carried: { files: "meter.log" },
    });
    expect(JSON.stringify(detail)).not.toContain(ref.file);
  });
});
