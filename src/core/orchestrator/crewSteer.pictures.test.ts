/**
 * The pictures past one turn's riding count of the messages a first mate
 * steer names (`CrewSteer.steerInternal`; the approved plan for handing a set
 * of pictures to a running task, part 3): the steer's checks run before
 * anything is copied, a task not yet placed for its start leaves them to its
 * brief, and the messages join the task only with the steer's row. Each case
 * drives `CrewSteer`'s public doors over real kept PNG copies and reads the
 * stand-in computer's copies and the lane.
 */

import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AttachmentRef } from "@shared/attachments";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
  workComputer,
} from "../../../tests/helpers/crewHarness";
import { solidPng } from "../../../tests/helpers/images";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { attachmentPath, keepImages, loadImages } from "../attachments";
import { crewmateTempDir } from "../paths";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import { HANDOVER_IN_DIR_NAME } from "../tasks/handoverFiles";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();

const MINI = "mini-device";

/** Where a task on this computer finds the files handed to it. */
const handoverIn = (h: { paths: Parameters<typeof crewmateTempDir>[0] }, taskId: string) =>
  join(crewmateTempDir(h.paths, taskId), HANDOVER_IN_DIR_NAME);

/** What the first mate's steer tool hands on for kept pictures: each read, and their copies. */
const shown = (refs: AttachmentRef[]) => ({ images: loadImages(refs), attachments: refs });

/** Six different pictures kept as one message's copies: two past the riding count. */
function sixPictures() {
  return keepImages(
    randomUUID(),
    Array.from({ length: 6 }, (_, n) => solidPng(40 * n, 200 - 30 * n, 120)),
  );
}

/** A crewmate in its first turn, placed on a computer that runs work answering `fields`. */
async function placed(fields: Parameters<typeof workComputer>[2]) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, { machines: workComputer(MINI, "Studio Mac mini", fields) });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Fix the settings dialog",
    intent: intentOf("fix the settings dialog in the pictures"),
  });
  await tick();
  h.tasks.placement.setDevice(taskId, MINI);
  return { ...h, crewmate, taskId };
}

/**
 * A task whose first start failed, waiting on no computer for its next one,
 * with a Mac mini that runs work, takes hand-over files and copies each to
 * its own folder; `steerAsk` attaches a message there marked refused, as the
 * steer tool does before the steer's checks.
 */
async function waitingTask() {
  const crewmate = fakeCrewmate();
  const mini = scratchDir("infinitary-mini-handover-");
  const sourceFile = vi.fn(async (_device: string, _task: string, file: string, from: string) => {
    copyFileSync(from, join(mini, file));
    return join(mini, file);
  });
  const work = scratchDir("infinitary-mini-work-");
  const h = setup(crewmate, {
    machines: workComputer(MINI, "Studio Mac mini", {
      sourceFile,
      takesHandover: () => true,
      takesRepoless: () => true,
      signInWait: () => undefined,
      signInsOf: async () => undefined,
      cutOffOf: () => undefined,
      servingAccount: () => undefined,
      folders: () => ({
        work,
        sessions: join(work, "sessions"),
        evidence: join(work, "evidence"),
        temp: join(work, "temp"),
      }),
      prepare: async () => ({ cwd: work }),
      factories: () => ({
        pi: { backend: "pi", controlProfile: PI_CONTROL_PROFILE, open: async () => crewmate },
      }),
      install: async () => ({ outcome: "skipped" }),
    }),
  });
  vi.mocked(h.sessions.open).mockRejectedValueOnce(new Error("Claude is not signed in here."));
  const { taskId, started } = await h.supervisor.intake.commission({
    title: "Fix the settings dialog",
    intent: intentOf("fix the settings dialog in the pictures"),
  });
  await started;
  expect(h.tasks.get(taskId)).toMatchObject({ status: "open", startPolicy: "on-request" });
  const steerAsk = (id: string, attachments: AttachmentRef[]) => {
    h.tasks.capture.openAsk({ id, text: "compare these", attachments });
    h.tasks.capture.attachAsk(id, taskId, "tool:steer_crewmate", undefined, false, true);
  };
  /** The brief's named copies, once its start has run on the Mac mini. */
  const startOnMini = async () => {
    h.tasks.placement.setDevice(taskId, MINI);
    await h.supervisor.starts.startQueuedNow(taskId);
    await vi.waitFor(() => expect(crewmate.promptCalls).not.toHaveLength(0));
    return [...(crewmate.promptCalls[0] ?? "").matchAll(/^- .+: (\/.+)$/gm)].map(
      (line) => line[1] ?? "",
    );
  };
  return { ...h, crewmate, mini, sourceFile, taskId, steerAsk, startOnMini };
}

describe("a first mate steer's pictures past the riding count", () => {
  it("copies nothing for a steer its checks refuse", async () => {
    const sourceFile = vi.fn(
      async (_device: string, _task: string, file: string) => `/mini/${file}`,
    );
    const h = await placed({ sourceFile, takesHandover: () => true });
    const pictures = sixPictures();
    seedTask(h.tasks, { id: "t-other", title: "Fix the nav", status: "idle" });
    const foreign = h.inbox.requestResponse("t-other", "Is the nav fixed?");
    const lane = h.inbox.allFor(h.taskId).length;

    await expect(
      h.supervisor.steer.steerCrewmate(h.taskId, "compare these", "firstmate", {
        response: { mode: "guidance-only", cancel: [foreign.request.id] },
        ...shown(pictures),
      }),
    ).rejects.toThrow("does not belong to this task. Nothing was sent.");
    await expect(
      h.supervisor.steer.steerAfterFiles("t-none", h.taskId, "compare these", {
        response: { mode: "guidance-only" },
        ...shown(pictures),
      }),
    ).rejects.toThrow("There is no task t-none to hand files from.");

    expect(sourceFile).not.toHaveBeenCalled();
    expect(h.inbox.allFor(h.taskId)).toHaveLength(lane);
  });

  it("is refused, with nothing sent, by a computer that cannot take hand-over files", async () => {
    const sourceFile = vi.fn(
      async (_device: string, _task: string, file: string) => `/mini/${file}`,
    );
    const h = await placed({ sourceFile, takesHandover: () => false });
    const lane = h.inbox.allFor(h.taskId).length;
    const unstick = vi.spyOn(h.inbox.holds, "unstick");
    const handSource = vi.spyOn(h.supervisor.sessions, "handSource");
    seedTask(h.tasks, { id: "t-source", title: "Draw the mockups", status: "idle" });

    await expect(
      h.supervisor.steer.steerCrewmate(h.taskId, "compare these", "firstmate", {
        response: { mode: "guidance-only" },
        ...shown(sixPictures()),
      }),
    ).rejects.toThrow("Update Infinitary on the work computer before it can receive");
    await expect(
      h.supervisor.steer.steerAfterFiles("t-source", h.taskId, "compare these", {
        response: { mode: "guidance-only" },
        ...shown(sixPictures()),
      }),
    ).rejects.toThrow("Update Infinitary on the work computer before it can receive");

    // Refused before the lane changes: no stuck message is released, no files line is written.
    expect(unstick).not.toHaveBeenCalled();
    expect(handSource).not.toHaveBeenCalled();
    expect(sourceFile).not.toHaveBeenCalled();
    expect(h.inbox.allFor(h.taskId)).toHaveLength(lane);
    expect(h.crewmate.steer).not.toHaveBeenCalled();
  });

  it("tells a running turn it is steered into which pictures did not arrive, as its row does", async () => {
    const h = await placed({ sourceFile: vi.fn(), takesHandover: () => true });
    const pictures = sixPictures();
    h.tasks.capture.openAsk({ id: "ask-flow", text: "the flow", attachments: pictures });
    h.tasks.capture.attachAsk("ask-flow", h.taskId, "tool:steer_crewmate", undefined, false, true);

    // Three ride; one more was named but its saved copy was gone.
    expect(
      await h.supervisor.steer.steerCrewmate(h.taskId, "walk through this flow", "firstmate", {
        response: { mode: "guidance-only" },
        ...shown(pictures.slice(0, 3)),
        asks: ["ask-flow"],
        gone: 1,
      }),
    ).toBe("mid-turn");
    // Every copy was gone: the words go with the line alone.
    expect(
      await h.supervisor.steer.steerCrewmate(h.taskId, "and this one", "firstmate", {
        response: { mode: "guidance-only" },
        asks: ["ask-flow"],
        gone: 2,
      }),
    ).toBe("mid-turn");

    const [first, second] = h.crewmate.steer.mock.calls;
    expect(first?.[0]).toContain("walk through this flow");
    expect(first?.[0]).toContain(
      "This message carried 1 more picture than ride with it; they did not reach your hand-over folder.",
    );
    expect(first?.[1]).toHaveLength(3);
    expect(second?.[0]).toContain("and this one");
    expect(second?.[0]).toContain(
      "This message carried 2 more pictures than ride with it; they did not reach your hand-over folder.",
    );
    expect(second?.[1] ?? []).toHaveLength(0);
  });

  it("says once which pictures did not arrive on a steer that asks for or cancels an answer", async () => {
    const h = await placed({
      sourceFile: vi.fn(),
      takesHandover: () => true,
      takesResponses: () => true,
    });
    const pictures = sixPictures().slice(0, 3);
    h.tasks.capture.openAsk({ id: "ask-flow", text: "the flow", attachments: pictures });
    h.tasks.capture.attachAsk("ask-flow", h.taskId, "tool:steer_crewmate", undefined, false, true);
    const open = h.inbox.requestResponse(h.taskId, "Is the dialog fixed?");

    await h.supervisor.steer.steerCrewmate(h.taskId, "does this flow work?", "firstmate", {
      response: { mode: "expected" },
      ...shown(pictures),
      asks: ["ask-flow"],
      gone: 1,
    });
    await h.supervisor.steer.steerCrewmate(h.taskId, "never mind the dialog", "firstmate", {
      response: { mode: "guidance-only", cancel: [open.request.id] },
      ...shown(pictures),
      asks: ["ask-flow"],
      gone: 1,
    });

    const line = "This message carried 1 more picture than ride with it";
    const texts = h.crewmate.steer.mock.calls.map(([text]) => String(text));
    expect(texts).toHaveLength(2);
    for (const text of texts) expect(text.split(line)).toHaveLength(2);
    expect(texts[0]).toContain("does this flow work?");
    expect(texts[1]).toContain("never mind the dialog");
    // Both keep their three riding pictures and their response instructions.
    const riding = pictures.map((ref) => readFileSync(attachmentPath(ref)).toString("base64"));
    for (const [, images] of h.crewmate.steer.mock.calls)
      expect(images?.map((image) => image.data)).toEqual(riding);
    const asked = texts[0] ?? "";
    const requested = [...asked.matchAll(/Response requested: (\S+)\./g)].map((m) => m[1]);
    expect(requested).toContain(open.request.id);
    expect(requested.filter((id) => id !== open.request.id)).toHaveLength(1);
    expect(asked.lastIndexOf("Response requested:")).toBeGreaterThan(
      asked.indexOf("does this flow work?"),
    );
    expect(texts[1]).toContain(`The first mate cancelled response requests ${open.request.id}.`);
  });

  it("refuses a hand-over of files whose task was placed on a computer that cannot take the pictures while they were prepared", async () => {
    let receives = true;
    const sourceFile = vi.fn(
      async (_device: string, _task: string, file: string) => `/mini/${file}`,
    );
    const h = await placed({ sourceFile, takesHandover: () => receives });
    seedTask(h.tasks, { id: "t-source", title: "Draw the mockups", status: "idle" });
    const from = h.tasks.get("t-source");
    if (!from) throw new Error("t-source was not seeded");
    vi.spyOn(h.supervisor.sessions, "handSource").mockImplementation(async () => ({
      from,
      kept: [],
    }));
    // The computer it runs on stops taking hand-over files while the source's files are prepared.
    vi.spyOn(h.supervisor.sessions, "prepareHandFiles").mockImplementation(async () => {
      receives = false;
      return { files: 1, copy: async () => "handed" };
    });
    const unstick = vi.spyOn(h.inbox.holds, "unstick");
    const lane = h.inbox.allFor(h.taskId).length;

    await expect(
      h.supervisor.steer.steerAfterFiles("t-source", h.taskId, "compare these", {
        response: { mode: "guidance-only" },
        ...shown(sixPictures()),
      }),
    ).rejects.toThrow("Update Infinitary on the work computer before it can receive");

    expect(unstick).not.toHaveBeenCalled();
    expect(h.supervisor.steer.handingOver(h.taskId)).toBe(false);
    expect(h.inbox.allFor(h.taskId)).toHaveLength(lane);
    expect(sourceFile).not.toHaveBeenCalled();
  });

  it("leaves them to the brief of a task not yet placed, which delivers every one on the computer it starts on", async () => {
    const h = await waitingTask();
    const pictures = sixPictures();
    h.steerAsk("ask-dialog", pictures);
    expect(h.tasks.capture.pictures(h.taskId)).toEqual([]);
    // Its start is published, as a start behind the first mate's answer is
    // before it routes and places the task: no computer is chosen yet.
    h.tasks.starts.beginStartAttempt(h.taskId);
    h.tasks.starts.queueForStart(h.taskId);

    expect(
      await h.supervisor.steer.steerCrewmate(h.taskId, "compare these", "firstmate", {
        response: { mode: "guidance-only" },
        ...shown(pictures),
        asks: ["ask-dialog"],
      }),
    ).toBe("recorded-queued");
    // Nothing is copied anywhere, and its record made the message's pictures the task's.
    expect(h.sourceFile).not.toHaveBeenCalled();
    expect(existsSync(handoverIn(h, h.taskId))).toBe(false);
    expect(h.tasks.capture.pictures(h.taskId)).toEqual(pictures);
    // The queued steer keeps its words and riding copies for the start, and counts the rest as the brief's.
    const [queued] = h.inbox.pending(h.taskId);
    expect(queued?.facts).toMatchObject({
      kind: "attachments-kept",
      attachments: pictures.slice(0, 4),
      briefed: 2,
    });

    // That start goes on to place it on the Mac mini and brief it there.
    h.tasks.starts.clearStartAttempt(h.taskId);
    const named = await h.startOnMini();
    expect(named).toHaveLength(6);
    for (const path of named) expect(path.startsWith(h.mini)).toBe(true);
    expect(
      h.sourceFile.mock.calls.every(([device, task]) => device === MINI && task === h.taskId),
    ).toBe(true);
    expect(existsSync(handoverIn(h, h.taskId))).toBe(false);
    expect(named.map((path) => readFileSync(path).toString("base64"))).toEqual(
      pictures.map((ref) => readFileSync(attachmentPath(ref)).toString("base64")),
    );
    // The queued steer reaches it there once its brief's turn ends, pointing at the brief.
    h.crewmate.emit({ type: "turn_end", taskId: h.taskId });
    h.crewmate.finishPrompt();
    await vi.waitFor(() =>
      expect(
        [...h.crewmate.promptCalls, ...h.crewmate.steer.mock.calls.map(([text]) => text)].join(
          "\n",
        ),
      ).toContain(
        "This message carries 2 more pictures than ride with it. Your brief's pictures section names each",
      ),
    );
  });

  it("copies them itself to the computer a task's start has placed it on", async () => {
    const h = await waitingTask();
    const pictures = sixPictures();
    h.steerAsk("ask-dialog", pictures);
    const briefed = await h.startOnMini();
    // The brief ran before the steer, so the message was not yet the task's.
    expect(briefed).toEqual([]);

    await h.supervisor.steer.steerCrewmate(h.taskId, "compare these", "firstmate", {
      response: { mode: "guidance-only" },
      ...shown(pictures),
      asks: ["ask-dialog"],
    });
    await vi.waitFor(() => expect(h.sourceFile).toHaveBeenCalledTimes(2));
    expect(
      h.sourceFile.mock.calls.every(([device, task]) => device === MINI && task === h.taskId),
    ).toBe(true);
    expect(existsSync(handoverIn(h, h.taskId))).toBe(false);
    expect(h.tasks.capture.pictures(h.taskId)).toEqual(pictures);
    // Once the brief's turn ends, the steer reaches the crewmate on the Mac mini: four ride, and
    // the other two are named by their paths there, in order.
    h.crewmate.emit({ type: "turn_end", taskId: h.taskId });
    h.crewmate.finishPrompt();
    const delivered = () =>
      [
        ...h.crewmate.promptImageCalls.map((call, n) => ({
          text: h.crewmate.promptCalls[n] ?? "",
          images: call,
        })),
        ...h.crewmate.steer.mock.calls.map(([text, images]) => ({ text, images })),
      ].find((call) => call.text.includes("compare these"));
    await vi.waitFor(() => expect(delivered()).toBeDefined());
    const steer = delivered();
    expect(steer?.images?.map((image) => image.data)).toEqual(
      pictures.slice(0, 4).map((ref) => readFileSync(attachmentPath(ref)).toString("base64")),
    );
    const named = [...(steer?.text ?? "").matchAll(/^- .+: (\/.+)$/gm)].map(
      (line) => line[1] ?? "",
    );
    for (const path of named) expect(path.startsWith(h.mini)).toBe(true);
    expect(named.map((path) => readFileSync(path).toString("base64"))).toEqual(
      pictures.slice(4).map((ref) => readFileSync(attachmentPath(ref)).toString("base64")),
    );
  });

  it("keeps its messages off the task when its row cannot be written", async () => {
    const h = await waitingTask();
    const pictures = sixPictures();
    h.steerAsk("ask-dialog", pictures);
    h.tasks.starts.queueForStart(h.taskId);
    vi.spyOn(h.inbox, "enqueue").mockImplementationOnce(() => {
      throw new Error("database is locked");
    });

    await expect(
      h.supervisor.steer.steerCrewmate(h.taskId, "compare these", "firstmate", {
        response: { mode: "guidance-only" },
        ...shown(pictures),
        asks: ["ask-dialog"],
      }),
    ).rejects.toThrow("database is locked");
    expect(h.tasks.capture.pictures(h.taskId)).toEqual([]);
    expect(h.inbox.pending(h.taskId)).toEqual([]);
  });
});
