/**
 * A whole set of pictures in one message (docs/composer.md, "Paste and
 * limits"; INF-7874's approved plan, part 1): a message takes pictures up to
 * 25 MB together, the first four ride with its words, and a crewmate gets the
 * rest as copies in its task's hand-over folder, named by path, while the
 * first mate hears how many more came. Each case drives the real supervisor or
 * first mate through its harness with real PNGs.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Card, withAnythingElse } from "@shared/cards";
import { placedTaskFolders } from "@shared/work";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  fakeQueuedSteerCrewmate,
  intentOf,
  setup,
  tick,
  workComputer,
} from "../../../tests/helpers/crewHarness";
import {
  setup as setupFirstmate,
  tick as tickFirstmate,
} from "../../../tests/helpers/firstmateHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { talkChannels } from "../../shared/channels/talk";
import { keepImages } from "../attachments";
import { crewmateHandoverDir } from "../paths";
import { EMIT_CARD_TOOL } from "../pi/cardTool";
import { LOCAL_MACHINE_ID } from "../session/session";
import { bindTool } from "../session/tools";
import type { MergeAuthorization } from "../storage/taskRecordTypes";
import { keepHandoverFiles } from "../tasks/handoverFiles";
import { seedTask } from "../tasks/seedTask";
import type { CrewmateSpec } from "./crewSession";
import { renderWake } from "./wakes";

fakeCrewTimersEachTest();

// Two real PNGs: one transparent pixel, and one red pixel.
const CLEAR =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HJ3AAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=";
const RED =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
const nine = Array.from({ length: 9 }, (_, i) => ({
  mimeType: "image/png" as const,
  data: i % 2 === 0 ? CLEAR : RED,
  name: `screen-${i + 1}.png`,
}));
const sha = (data: string) =>
  createHash("sha256").update(Buffer.from(data, "base64")).digest("hex");

describe("a crewmate gets every picture of a nine-picture line", () => {
  it("rides four with the words and names the other five by their copies' paths", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Redesign the settings page",
      intent: intentOf("redesign the settings page"),
    });
    await tick();
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    const before = crewmate.promptCalls.length;

    const sent = await h.supervisor.steer.steerFromCrewmateTab(taskId, "Match all of these", {
      images: nine,
    });
    expect(sent).toEqual({ ok: true });
    await tick();

    const prompt = crewmate.promptCalls.slice(before).join("\n");
    expect(prompt).toContain("Match all of these");
    expect(crewmate.promptImageCalls.at(-1)).toEqual(
      nine.slice(0, 4).map(({ mimeType, data }) => ({ mimeType, data })),
    );
    expect(prompt).toContain("This message carries 5 more pictures than ride with it.");
    for (const picture of nine.slice(4)) {
      const path = new RegExp(`^- ${picture.name.replace(".", "\\.")}: (.+)$`, "m").exec(
        prompt,
      )?.[1];
      expect(path, picture.name).toBeTruthy();
      expect(sha(readFileSync(path as string).toString("base64"))).toBe(sha(picture.data));
    }
    for (const picture of nine.slice(0, 4)) expect(prompt).not.toContain(`- ${picture.name}:`);
    // The record keeps every picture the line sent, in order.
    const steer = h.tasks.timeline(taskId).findLast((event) => event.kind === "steered");
    expect(((steer?.data?.pictures ?? []) as { name: string }[]).map((p) => p.name)).toEqual(
      nine.map((p) => p.name),
    );
  });
});

describe("a nine-picture line to a crewmate in the middle of its turn", () => {
  it("names the other five in the steer it takes at once", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Redesign the settings page",
      intent: intentOf("redesign the settings page"),
    });
    await tick();
    // Its first turn is still running, and its backend takes guidance mid-turn.
    await h.supervisor.steer.steerFromCrewmateTab(taskId, "Match all of these", { images: nine });
    await tick();
    const [text, images] = crewmate.steer.mock.calls.at(-1) ?? [];
    expect(text).toContain("Match all of these");
    expect(images?.map((image) => image.data)).toEqual(nine.slice(0, 4).map((p) => p.data));
    expect(text).toContain("This message carries 5 more pictures than ride with it.");
    for (const picture of nine.slice(4)) expect(text).toContain(`- ${picture.name}: `);
  });
});

describe("a nine-picture line queued behind a working crewmate", () => {
  it("still names the other five once the crewmate's turn ends and the line lands", async () => {
    const crewmate = fakeQueuedSteerCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Redesign the settings page",
      intent: intentOf("redesign the settings page"),
    });
    await tick();
    const before = crewmate.promptCalls.length;
    // The crewmate is mid-turn: its backend takes no guidance until the turn ends.
    await h.supervisor.steer.steerFromCrewmateTab(taskId, "Match all of these", { images: nine });
    await tick();
    expect(crewmate.promptCalls.slice(before).join("\n")).not.toContain("Match all of these");
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    const prompt = crewmate.promptCalls.slice(before).join("\n");
    expect(prompt).toContain("Match all of these");
    expect(prompt).toContain("This message carries 5 more pictures than ride with it.");
    for (const picture of nine.slice(4)) expect(prompt).toContain(`- ${picture.name}: `);
  });
});

const MINI = "mini-device";

/** Every request a crewmate's model is sent from now on, turns and in-turn steers, in order. */
function heardInOrder(crewmate: ReturnType<typeof fakeCrewmate>): string[] {
  const trace: string[] = [];
  const prompt = crewmate.prompt;
  crewmate.prompt = (text, images) => {
    trace.push(text);
    return prompt(text, images);
  };
  const steer = crewmate.steer.getMockImplementation();
  crewmate.steer.mockImplementation(async (text, ...rest) => {
    trace.push(text);
    return steer?.(text, ...rest);
  });
  return trace;
}

/** A crewmate's card on a task placed on another computer, which takes hand-over files once `takes()`. */
async function cardOnAnotherComputer(
  takes: () => boolean,
  answer = false,
  copy?: (machine: string, taskId: string, file: string) => Promise<string>,
  ready: () => boolean = () => true,
) {
  const delivered: string[] = [];
  const sourceFile = vi.fn(async (machine: string, taskId: string, file: string) => {
    delivered.push(file);
    return copy ? copy(machine, taskId, file) : `/mini/temp/${taskId}/${file}`;
  });
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, {
    machines: workComputer(MINI, "Studio Mac mini", {
      sourceFile,
      takesHandover: takes,
      ready,
      folders: (_machine: string, taskId: string) => placedTaskFolders("/mini/tasks", taskId),
    }),
  });
  // A read-only task is an answer task: a choice on its card closes it.
  const { taskId } = await h.supervisor.intake.commission({
    title: "Redesign the settings page",
    intent: answer
      ? {
          ...intentOf("compare layouts for the settings page"),
          constraints: [{ kind: "read-only" }],
        }
      : intentOf("redesign the settings page"),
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
  await emitCard.run({ title: "The settings page is drawn", body: "<p>Both columns fit.</p>" });
  crewmate.emit({ type: "turn_end", taskId });
  crewmate.finishPrompt();
  await tick();
  h.tasks.placement.setDevice(taskId, MINI);
  const open = h.cardStore.listOpen().filter((entry) => entry.taskId === taskId);
  const decision = open.find((entry) => entry.actions.length > 0) as Card;
  const note = open.find((entry) => entry.actions.length === 0) as Card;
  return { ...h, crewmate, taskId, decision, note, delivered };
}

/** The captain's standing approval to merge the task's change, as his merge card's click keeps it. */
const KEPT_MERGE: MergeAuthorization = {
  version: 1,
  id: "approval",
  generation: 1,
  issuer: "captain",
  at: 1,
  card: { id: "merge-card", offerId: "offer-1", actionId: "merge" },
  target: {
    repoId: "settings",
    host: "github.com",
    owner: "example",
    name: "settings",
    prNumber: 41,
    branch: "inf/settings-page",
    delivery: "direct-pr",
    method: "squash",
  },
  approvedHead: "a".repeat(40),
  proceedWithOpen: false,
  status: "standing",
  lineage: [],
};
const fieldOfNine = (words: string) => ({ answers: withAnythingElse([], words), images: nine });
const FINDING = {
  title: "The settings page drops its search field",
  body: "<p>The two-column layout hides search.</p>",
  actions: [
    { id: "fix", label: "Fix it", default: true },
    { id: "leave", label: "Leave it" },
  ],
};
const refusal =
  "Update Infinitary on the work computer before it can receive this message’s attachments.";

describe("a card send on a computer that cannot take the extra pictures", () => {
  it("is refused before the reply, the choice or the note's press is recorded", async () => {
    const h = await cardOnAnotherComputer(() => false);
    const thread = h.supervisor.cards.thread(h.decision.id).messages.length;
    expect(() =>
      h.supervisor.cardActions.replyToCard(h.decision.id, "Match all of these", nine),
    ).toThrow(refusal);
    expect(h.supervisor.cards.thread(h.decision.id).messages).toHaveLength(thread);
    expect(() =>
      h.supervisor.cardActions.act(h.decision.id, "two", "chrome", fieldOfNine("Match these")),
    ).toThrow(refusal);
    expect(() =>
      h.supervisor.pressNote(h.note.id, undefined, fieldOfNine("Match these too")),
    ).toThrow(refusal);
    // Both cards stay up with nothing taken, and nothing reached the computer.
    const open = h.cardStore.listOpen().map((card) => card.id);
    expect(open).toEqual(expect.arrayContaining([h.decision.id, h.note.id]));
    expect(h.cardStore.observations(h.decision.id)).not.toContainEqual(
      expect.objectContaining({ kind: "action" }),
    );
    expect(h.delivered).toEqual([]);
    // Four pictures fit one request, so the same computer takes them.
    expect(() =>
      h.supervisor.cardActions.replyToCard(h.decision.id, "Just these", nine.slice(0, 4)),
    ).not.toThrow();
  });

  // INF-8051's review: only the crewmate the pictures reach is checked.
  it("lets a choice that closes an answer task carry them to the first mate", async () => {
    const h = await cardOnAnotherComputer(() => false, true);
    expect(h.tasks.get(h.taskId)?.shape).toMatchObject({ deliverable: "answer" });
    h.supervisor.cardActions.act(h.decision.id, "two", "chrome", fieldOfNine("Match these"));
    expect(h.cardStore.observations(h.decision.id)).toContainEqual(
      expect.objectContaining({ kind: "action" }),
    );
    expect(h.delivered).toEqual([]);
  });

  it("checks a reviewer's finding card's choice against its builder alone", async () => {
    const h = await cardOnAnotherComputer(() => false);
    const review = (id: string, status: "idle" | "done") => {
      seedTask(h.tasks, {
        id,
        title: "Review: Redesign the settings page",
        status: "idle",
        parentId: h.taskId,
        shape: { kind: "review", kind_source: "host:review", basis: h.taskId },
      });
      const card = h.supervisor.cards.emitCrewmateCard(
        id,
        { ...FINDING, id: `finding-${id}` },
        "m",
      );
      h.supervisor.cards.closeOut({ kind: "crewmate", taskId: id }, "turn-end");
      if (status === "done")
        h.tasks.close(id, { status: "done", reason: "finished", actor: "host" });
      return card;
    };
    // The builder runs on the computer that cannot take them, so the choice is refused
    // whether its reviewer still runs or has closed.
    for (const status of ["idle", "done"] as const) {
      const card = review(`review-${status}`, status);
      expect(() =>
        h.supervisor.cardActions.act(card, "fix", "chrome", fieldOfNine("Match these")),
      ).toThrow(refusal);
      expect(h.cardStore.observations(card)).not.toContainEqual(
        expect.objectContaining({ kind: "action" }),
      );
    }
    // A reviewer on that computer whose builder runs here takes them: the builder gets them.
    h.tasks.placement.setDevice(h.taskId, LOCAL_MACHINE_ID);
    const card = review("review-there", "idle");
    h.tasks.placement.setDevice("review-there", MINI);
    expect(() =>
      h.supervisor.cardActions.act(card, "fix", "chrome", fieldOfNine("Match these")),
    ).not.toThrow();
    expect(h.cardStore.observations(card)).toContainEqual(
      expect.objectContaining({ kind: "action" }),
    );
  });

  it("delivers a card reply's other five once the computer takes files", async () => {
    const h = await cardOnAnotherComputer(() => true);
    const before = h.crewmate.promptCalls.length;
    h.supervisor.cardActions.replyToCard(h.decision.id, "Match all of these", nine);
    // Each copy is checked against its digest and sent to the computer before the reply goes.
    await vi.waitFor(() =>
      expect(h.crewmate.steer.mock.calls.length + h.crewmate.promptCalls.length).toBeGreaterThan(
        before,
      ),
    );
    // The reply reaches the crewmate as its next turn, or as guidance if one is running.
    const steered = h.crewmate.steer.mock.calls.at(-1);
    const prompt = steered?.[0] ?? h.crewmate.promptCalls.slice(before).join("\n");
    const riding = steered?.[1] ?? h.crewmate.promptImageCalls.at(-1);
    expect(prompt).toContain("Match all of these");
    expect(riding).toHaveLength(4);
    expect(prompt).toContain("This message carries 5 more pictures than ride with it.");
    expect(h.delivered).toHaveLength(5);
    for (const picture of nine.slice(4))
      expect(prompt).toMatch(new RegExp(`- ${picture.name.replace(".", "\\.")}: /mini/temp/`));
  });
});

// INF-8051's review: a line whose other pictures are still crossing to the task's computer
// holds its place on the task's lane from the moment it is accepted, with the mark that holds
// the captain's kept merge, and what is sent after it - a card reply, the first mate's steer
// with files - is read after it.
describe("a line sent while its other pictures are still crossing", () => {
  it("is recorded and holds the lane at once, and the crewmate reads it and what followed in order", async () => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const sourceFile = vi.fn(async (_machine: string, taskId: string, file: string) => {
      await arrived;
      return `/mini/temp/${taskId}/${file}`;
    });
    const h = await cardOnAnotherComputer(() => true, false, sourceFile);
    const { taskId, crewmate } = h;
    h.tasks.delivery.recordPermissionRecords(taskId, { mergeAuthorization: KEPT_MERGE });
    seedTask(h.tasks, { id: "t-finder", title: "Find the logo", status: "idle" });
    const logo = join(scratchDir("infinitary-handed-"), "logo.svg");
    writeFileSync(logo, "<svg/>");
    await keepHandoverFiles([logo], crewmateHandoverDir(h.paths, "t-finder"));
    const heard = () => [
      ...crewmate.promptCalls,
      ...crewmate.steer.mock.calls.map(([text]) => text),
    ];
    const before = heard().length;

    const first = h.supervisor.steer.steerFromCrewmateTab(taskId, "Match all of these", {
      images: nine,
    });
    await vi.waitFor(() => expect(sourceFile).toHaveBeenCalled());
    h.supervisor.cardActions.replyToCard(h.decision.id, "Then keep the header");
    await h.supervisor.steer.steerAfterFiles("t-finder", taskId, "And use this logo", {
      response: { mode: "guidance-only" as const },
    });

    // Before any copy arrives, each message holds its place on the lane in the order sent; the
    // line says what stays true if its pictures never arrive, and its mark holds the kept merge.
    const lane = h.inbox.pending(taskId).map((row) => renderWake(row));
    const at = (words: string) => lane.findIndex((text) => text.includes(words));
    expect(at("Match all of these")).toBe(0);
    expect(at("Then keep the header")).toBeGreaterThan(at("Match all of these"));
    expect(at("And use this logo")).toBeGreaterThan(at("Then keep the header"));
    expect(lane[0]).toContain(
      "5 more pictures than ride with it; they did not reach your hand-over folder.",
    );
    expect(lane[0]).toContain("[kept merge]");
    expect(h.tasks.timeline(taskId).some((event) => event.data?.mergeGuidance !== undefined)).toBe(
      true,
    );
    expect(heard()).toHaveLength(before);

    arrive();
    expect(await first).toEqual({ ok: true });
    await vi.waitFor(() => expect(heard().slice(before).join("\n")).toContain("And use this logo"));
    const read = heard().slice(before).join("\n");
    expect(read.indexOf("Match all of these")).toBeLessThan(read.indexOf("Then keep the header"));
    expect(read.indexOf("Then keep the header")).toBeLessThan(read.indexOf("And use this logo"));
    expect(read).toContain("This message carries 5 more pictures than ride with it.");
    for (const picture of nine.slice(4))
      expect(read).toMatch(new RegExp(`- ${picture.name.replace(".", "\\.")}: /mini/temp/`));
    expect(read).not.toContain("did not reach your hand-over folder");
  });
});

describe("a task on a computer that cannot take the extra pictures", () => {
  it("refuses the line out loud before anything is recorded or delivered", async () => {
    const h = await cardOnAnotherComputer(() => false);
    const sent = await h.supervisor.steer.steerFromCrewmateTab(h.taskId, "Match all of these", {
      images: nine,
    });
    expect(sent).toMatchObject({ ok: false, text: expect.stringContaining(refusal) });
    expect(h.delivered).toEqual([]);
    expect(
      h.inbox
        .pending(h.taskId)
        .map((row) => renderWake(row))
        .join("\n"),
    ).not.toContain("Match all of these");
    // Four pictures fit one request, so the same computer takes them with nothing to deliver.
    await expect(
      h.supervisor.steer.steerFromCrewmateTab(h.taskId, "Just these", { images: nine.slice(0, 4) }),
    ).resolves.toEqual({ ok: true });
    expect(h.delivered).toEqual([]);
  });
});

// INF-8051's review: a send stays accepted once its words are recorded, even when some of its
// other pictures fail to cross; the crewmate is told which arrived and how many did not, and the
// feed says so once.
describe("a line whose other pictures partly fail to cross", () => {
  it("still sends, names the copies that arrived and says how many did not", async () => {
    const failing = ["screen-6.png", "screen-8.png"];
    // The task's computer is out of reach, so the lane holds the line after its copies cross.
    let reachable = false;
    const h = await cardOnAnotherComputer(
      () => true,
      false,
      async (_machine, taskId, file) => {
        if (failing.some((name) => file.endsWith(name))) throw new Error("the link dropped");
        return `/mini/temp/${taskId}/${file}`;
      },
      () => reachable,
    );
    const before = h.crewmate.promptCalls.length;
    const sent = await h.supervisor.steer.steerFromCrewmateTab(h.taskId, "Match all of these", {
      images: nine,
    });
    expect(sent).toEqual({ ok: true });
    // The feed says once that the message is kept and two pictures did not arrive, before the
    // crewmate has read anything.
    const notices = h.events.filter(
      (event) =>
        event.type === "firstmate_note" &&
        event.taskId === h.taskId &&
        event.text.includes("did not reach its folder"),
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.type === "firstmate_note" && notices[0].text).toMatch(
      /^The message to .+ is kept, but 2 pictures past the first four did not reach its folder\. Send them again if they are needed\.$/,
    );
    expect(h.crewmate.promptCalls.length).toBe(before);

    reachable = true;
    h.supervisor.watch.deliverLane(h.taskId);
    await vi.waitFor(() =>
      expect(h.crewmate.promptCalls.slice(before).join("\n")).toContain("Match all of these"),
    );
    const read = h.crewmate.promptCalls.slice(before).join("\n");
    expect(read).toContain("This message carries 3 more pictures than ride with it.");
    for (const name of ["screen-5.png", "screen-7.png", "screen-9.png"])
      expect(read).toMatch(new RegExp(`- ${name.replace(".", "\\.")}: /mini/temp/`));
    for (const name of failing) expect(read).not.toContain(`- ${name}:`);
    expect(read).toContain("2 more of its pictures did not reach your hand-over folder.");
  });
});

// INF-8051's review: messages released together after a crossing still reach the model four
// pictures to a request, in the order sent, with none of their pictures dropped.
describe("picture-bearing lines released together after a crossing", () => {
  it("reach the crewmate four pictures to a request, in order, each with its own", async () => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const h = await cardOnAnotherComputer(
      () => true,
      false,
      async (_machine, taskId, file) => {
        await arrived;
        return `/mini/temp/${taskId}/${file}`;
      },
    );
    const { taskId, crewmate } = h;
    const before = crewmate.promptCalls.length;
    const first = h.supervisor.steer.steerFromCrewmateTab(taskId, "Match all of these", {
      images: nine,
    });
    await vi.waitFor(() => expect(h.delivered.length).toBeGreaterThan(0));
    h.supervisor.cardActions.replyToCard(h.decision.id, "And these four", nine.slice(5));
    await h.supervisor.steer.steerFromCrewmateTab(taskId, "Then keep the header");
    arrive();
    expect(await first).toEqual({ ok: true });

    // Every request the crewmate's model is sent, as a turn or as guidance into the running one.
    const requests = () => [
      ...crewmate.promptCalls
        .slice(before)
        .map((text, i) => ({ text, images: crewmate.promptImageCalls[before + i] ?? [] })),
      ...crewmate.steer.mock.calls.map(([text, images]) => ({ text, images: images ?? [] })),
    ];
    await vi.waitFor(() => expect(requests()).toHaveLength(1));
    // A line sent now, while the first turn runs and the rest still wait, goes behind them.
    await h.supervisor.steer.steerFromCrewmateTab(taskId, "And one more thing");
    // The rest wait on the lane while the first turn runs, and the lane's sweep steers them into
    // it one request at a time.
    for (let sweep = 0; sweep < 3; sweep++)
      await h.supervisor.watch.sweepTaskLane(taskId, Date.now());
    const sent = requests();
    expect(sent.map(({ text }) => text).join("\n")).toContain("Then keep the header");
    for (const request of sent) expect(request.images.length).toBeLessThanOrEqual(4);
    // The first request carries the first line and its four; the reply's four go in the next.
    expect(sent[0]?.text).toContain("Match all of these");
    expect(sent[0]?.text).not.toContain("And these four");
    expect(sent[0]?.images.map((image) => image.data)).toEqual(nine.slice(0, 4).map((p) => p.data));
    const rest = sent.slice(1);
    const reply = rest.findIndex(({ text }) => text.includes("And these four"));
    expect(rest[reply]?.images.map((image) => image.data)).toEqual(
      nine.slice(5).map((p) => p.data),
    );
    const header = rest.findIndex(({ text }) => text.includes("Then keep the header"));
    expect(header).toBeGreaterThanOrEqual(reply);
    if (header === reply)
      expect(rest[reply]?.text.indexOf("And these four")).toBeLessThan(
        rest[reply]?.text.indexOf("Then keep the header") ?? -1,
      );
    const heard = rest.map(({ text }) => text).join("\n");
    expect(heard.indexOf("And these four")).toBeLessThan(heard.indexOf("And one more thing"));
    expect(heard.indexOf("Then keep the header")).toBeLessThan(heard.indexOf("And one more thing"));
  });

  // INF-8051's review: a send lets a task in the backlog read what it was sent, and the rest the
  // picture bound leaves goes on the turns after it, the task staying in the backlog.
  it("serves the rest to a task in the backlog on the turns after the first", async () => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const h = await cardOnAnotherComputer(
      () => true,
      false,
      async (_machine, taskId, file) => {
        await arrived;
        return `/mini/temp/${taskId}/${file}`;
      },
    );
    const { taskId, crewmate } = h;
    h.supervisor.hostOps.moveToBacklog(taskId, { actor: "firstmate", via: "tool", decision: null });
    await tick();
    const before = crewmate.promptCalls.length;
    const first = h.supervisor.steer.steerFromCrewmateTab(taskId, "Match all of these", {
      images: nine,
    });
    await vi.waitFor(() => expect(h.delivered.length).toBeGreaterThan(0));
    h.supervisor.cardActions.replyToCard(h.decision.id, "And these four", nine.slice(5));
    arrive();
    expect(await first).toEqual({ ok: true });
    await vi.waitFor(() => expect(crewmate.promptCalls.length).toBe(before + 1));
    expect(crewmate.promptCalls[before]).toContain("Match all of these");
    expect(crewmate.promptCalls[before]).not.toContain("And these four");
    // A wake the host adds after the send is not the send's to let through.
    h.inbox.enqueue(taskId, "The test run finished");
    // Every request the crewmate's model is sent, as a turn or as guidance into the running one.
    const requests = () => [
      ...crewmate.promptCalls
        .slice(before)
        .map((text, i) => ({ text, images: crewmate.promptImageCalls[before + i] ?? [] })),
      ...crewmate.steer.mock.calls.map(([text, images]) => ({ text, images: images ?? [] })),
    ];
    // The lane's sweep, during the first turn or after it, serves the rest and nothing after it.
    await h.supervisor.watch.sweepTaskLane(taskId, Date.now());
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await vi.waitFor(() => expect(requests()).toHaveLength(2));
    const rest = requests()[1];
    expect(rest?.text).toContain("And these four");
    expect(rest?.images.map((image) => image.data)).toEqual(nine.slice(5).map((p) => p.data));
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    await h.supervisor.watch.sweepTaskLane(taskId, Date.now());
    await tick();
    expect(requests()).toHaveLength(2);
    expect(
      requests()
        .map(({ text }) => text)
        .join("\n"),
    ).not.toContain("The test run finished");
    expect(h.tasks.get(taskId)?.backlogSince).not.toBeNull();
  });

  it("stops serving a send's rest once the task moves to the backlog, keeping it for Start", async () => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const h = await cardOnAnotherComputer(
      () => true,
      false,
      async (_machine, taskId, file) => {
        await arrived;
        return `/mini/temp/${taskId}/${file}`;
      },
    );
    const { taskId, crewmate } = h;
    const before = crewmate.promptCalls.length;
    const first = h.supervisor.steer.steerFromCrewmateTab(taskId, "Match all of these", {
      images: nine,
    });
    await vi.waitFor(() => expect(h.delivered.length).toBeGreaterThan(0));
    h.supervisor.cardActions.replyToCard(h.decision.id, "And these four", nine.slice(5));
    arrive();
    expect(await first).toEqual({ ok: true });
    await vi.waitFor(() => expect(crewmate.promptCalls.length).toBe(before + 1));
    expect(crewmate.promptCalls[before]).not.toContain("And these four");

    // The captain's Back to backlog stops the turn the send started.
    h.supervisor.hostOps.moveToBacklog(taskId, {
      actor: "captain",
      via: "task-card",
      decision: null,
    });
    await tick();
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    expect(crewmate.promptCalls.length).toBe(before + 1);
    const lane = h.inbox.pending(taskId).map((row) => renderWake(row));
    expect(lane.some((text) => text.includes("And these four"))).toBe(true);
  });

  it("gives a newer send behind a backlog task's bounded batch its turn, and no later wake", async () => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const h = await cardOnAnotherComputer(
      () => true,
      false,
      async (_machine, taskId, file) => {
        await arrived;
        return `/mini/temp/${taskId}/${file}`;
      },
    );
    const { taskId, crewmate } = h;
    h.supervisor.hostOps.moveToBacklog(taskId, { actor: "firstmate", via: "tool", decision: null });
    await tick();
    // Every request the crewmate's model is sent, as a turn or as guidance into the running
    // one, in the order it was sent.
    const trace = heardInOrder(crewmate);
    const before = crewmate.promptCalls.length;
    const first = h.supervisor.steer.steerFromCrewmateTab(taskId, "Match all of these", {
      images: nine,
    });
    await vi.waitFor(() => expect(h.delivered.length).toBeGreaterThan(0));
    h.supervisor.cardActions.replyToCard(h.decision.id, "And these four", nine.slice(5));
    arrive();
    expect(await first).toEqual({ ok: true });
    await vi.waitFor(() => expect(crewmate.promptCalls.length).toBe(before + 1));
    await h.supervisor.steer.steerFromCrewmateTab(taskId, "Keep the header too");
    h.inbox.enqueue(taskId, "The test run finished");

    const heard = () => trace.join("\n");
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await vi.waitFor(() => expect(heard()).toContain("Keep the header too"));
    expect(heard()).toContain("And these four");
    expect(heard().indexOf("And these four")).toBeLessThan(heard().indexOf("Keep the header too"));
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    await h.supervisor.watch.sweepTaskLane(taskId, Date.now());
    await tick();
    expect(heard()).not.toContain("The test run finished");
  });

  it("keeps a send for Start when the task is stopped while its pictures cross", async () => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const h = await cardOnAnotherComputer(
      () => true,
      false,
      async (_machine, taskId, file) => {
        await arrived;
        return `/mini/temp/${taskId}/${file}`;
      },
    );
    const { taskId, crewmate } = h;
    h.supervisor.hostOps.moveToBacklog(taskId, { actor: "firstmate", via: "tool", decision: null });
    await tick();
    const before = crewmate.promptCalls.length;
    const first = h.supervisor.steer.steerFromCrewmateTab(taskId, "Match all of these", {
      images: nine,
    });
    await vi.waitFor(() => expect(h.delivered.length).toBeGreaterThan(0));
    await h.supervisor.sessions.interruptCrewmate(taskId, "interrupt", {
      actor: "captain",
      via: "shell",
      decision: null,
    });
    arrive();
    expect(await first).toEqual({ ok: true });
    await tick();
    expect(crewmate.promptCalls.length).toBe(before);

    await h.supervisor.starts.startQueuedNow(taskId);
    await vi.waitFor(() => expect(crewmate.promptCalls.length).toBe(before + 1));
    expect(crewmate.promptCalls[before]).toContain("Match all of these");
  });

  it("reopens a backlog task's conversation for a send without letting a later wake through", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Redesign the settings page",
      intent: intentOf("redesign the settings page"),
    });
    await tick();
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    h.supervisor.hostOps.moveToBacklog(taskId, { actor: "firstmate", via: "tool", decision: null });
    await tick();
    expect(await h.supervisor.sessions.releaseConversation(taskId)).toBe(true);
    // The conversation reopens only once the host's wake below is on the lane.
    let reopen = () => {};
    const reopening = new Promise<void>((resolve) => {
      reopen = resolve;
    });
    const open = h.sessions.open.getMockImplementation();
    h.sessions.open.mockImplementationOnce(async (spec) => {
      await reopening;
      return (open as NonNullable<typeof open>)(spec);
    });
    const before = crewmate.promptCalls.length;

    const sending = h.supervisor.steer.steerFromCrewmateTab(taskId, "Match the header");
    await vi.waitFor(() => expect(h.sessions.open.mock.calls.length).toBeGreaterThan(1));
    h.inbox.enqueue(taskId, "The test run finished");
    reopen();
    await sending;
    await vi.waitFor(() => expect(crewmate.promptCalls.length).toBe(before + 1));
    expect(crewmate.promptCalls[before]).toContain("Match the header");
    expect(crewmate.promptCalls[before]).not.toContain("The test run finished");
  });

  it("delivers a backlog task's send once its computer is back, without a later wake or a stopped send", async () => {
    let reachable = false;
    const h = await cardOnAnotherComputer(
      () => true,
      false,
      undefined,
      () => reachable,
    );
    const { taskId, crewmate } = h;
    h.supervisor.hostOps.moveToBacklog(taskId, { actor: "firstmate", via: "tool", decision: null });
    await tick();
    const before = crewmate.promptCalls.length;
    expect(
      await h.supervisor.steer.steerFromCrewmateTab(taskId, "Match all of these", { images: nine }),
    ).toEqual({ ok: true });
    h.inbox.enqueue(taskId, "The test run finished");
    await tick();
    expect(crewmate.promptCalls.length).toBe(before);

    reachable = true;
    await h.supervisor.watch.sweepTaskLane(taskId, Date.now());
    await vi.waitFor(() => expect(crewmate.promptCalls.length).toBe(before + 1));
    expect(crewmate.promptCalls[before]).toContain("Match all of these");
    expect(crewmate.promptCalls[before]).not.toContain("The test run finished");
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();

    // A send stopped while its computer is out of reach waits for Start.
    reachable = false;
    await h.supervisor.steer.steerFromCrewmateTab(taskId, "Keep the header too");
    await h.supervisor.sessions.interruptCrewmate(taskId, "interrupt", {
      actor: "captain",
      via: "shell",
      decision: null,
    });
    reachable = true;
    await h.supervisor.watch.sweepTaskLane(taskId, Date.now());
    await tick();
    expect(crewmate.promptCalls.length).toBe(before + 1);
  });

  it("leaves a backlog task's send for Start when it is stopped while the sweep reopens it", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    const { taskId } = await h.supervisor.intake.commission({
      title: "Redesign the settings page",
      intent: intentOf("redesign the settings page"),
    });
    await tick();
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    h.supervisor.hostOps.moveToBacklog(taskId, { actor: "firstmate", via: "tool", decision: null });
    await tick();
    expect(await h.supervisor.sessions.releaseConversation(taskId)).toBe(true);
    const open = h.sessions.open.getMockImplementation() as NonNullable<
      ReturnType<typeof h.sessions.open.getMockImplementation>
    >;
    // The send's own reopen fails, so the line waits on the lane for the sweep.
    h.sessions.open.mockImplementationOnce(async () => {
      throw new Error("the model did not answer");
    });
    let reopen = () => {};
    const reopening = new Promise<void>((resolve) => {
      reopen = resolve;
    });
    h.sessions.open.mockImplementationOnce(async (spec) => {
      await reopening;
      return open(spec);
    });
    const before = crewmate.promptCalls.length;
    const opened = h.sessions.open.mock.calls.length;
    await h.supervisor.steer.steerFromCrewmateTab(taskId, "Match the header");
    await vi.waitFor(() => expect(h.sessions.open.mock.calls.length).toBe(opened + 1));

    const sweeping = h.supervisor.watch.sweepTaskLane(taskId, Date.now());
    await vi.waitFor(() => expect(h.sessions.open.mock.calls.length).toBe(opened + 2));
    await h.supervisor.sessions.interruptCrewmate(taskId, "interrupt", {
      actor: "captain",
      via: "shell",
      decision: null,
    });
    reopen();
    await sweeping;
    await tick();
    expect(crewmate.promptCalls.length).toBe(before);
    const lane = h.inbox.pending(taskId).map((row) => renderWake(row));
    expect(lane.some((text) => text.includes("Match the header"))).toBe(true);

    await h.supervisor.starts.startQueuedNow(taskId);
    await vi.waitFor(() => expect(crewmate.promptCalls.length).toBe(before + 1));
    expect(crewmate.promptCalls[before]).toContain("Match the header");
  });
});

describe("the first mate hears how many more pictures came", () => {
  it("rides four pictures and one line naming the other five", async () => {
    const h = setupFirstmate({ silent: true });
    await h.agent.converse({ text: "The total jumps on yearly, see these", images: nine });
    await tickFirstmate();
    expect(h.session.promptImages[0]).toEqual(nine.slice(0, 4));
    expect(h.session.prompts[0]).toContain(
      "[First mate: 5 more pictures came with this message than reached you. If the ask needs them, start or steer a crewmate from this message; it gets every picture. Do not ask for them again.]",
    );
    // The ask keeps all nine, which a crewmate started or steered from it gets.
    const [ask] = h.tasks.capture.listAsks();
    expect(ask?.attachments.map((ref) => ref.name)).toEqual(nine.map((p) => p.name));
  });
});

describe("a message's pictures over the budget", () => {
  it("is refused whole, naming 25 MB", () => {
    // Six pictures of 4.5 MB: each under the 5 MB a picture takes, 27 MB together.
    const large = Buffer.alloc(4.5 * 1024 * 1024).toString("base64");
    const parsed = talkChannels["inf:task:steer"].request.safeParse([
      "task-1",
      "all of these",
      { images: Array.from({ length: 6 }, () => ({ mimeType: "image/png", data: large })) },
    ]);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.message)).toContain(
      "A message takes pictures up to 25 MB together.",
    );
  });
});
