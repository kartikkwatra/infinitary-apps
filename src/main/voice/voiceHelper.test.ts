import { EventEmitter } from "node:events";
import { RECOGNIZER_IDLE_MS, RecognizerError, recognizerPlaceFor } from "@shared/voiceRecognizer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeChild extends EventEmitter {
  sent: Array<{ id: number; type: string; audio?: Float32Array }> = [];
  postMessage = vi.fn((message: { id: number; type: string }) => this.sent.push(message));
  // Kept apart from kill(), which the app replaces with its own stop (src/main/host/stopWithoutWaiting.ts).
  ended = vi.fn(() => {
    this.emit("exit", 0);
    return true;
  });
  kill = () => this.ended();
  reply(index: number, data: Record<string, unknown>) {
    this.emit("message", { id: this.sent[index]?.id, ...data });
  }
}

const fixture = vi.hoisted(() => ({
  children: [] as FakeChild[],
  fork: vi.fn(),
}));
vi.mock("electron", () => ({ utilityProcess: { fork: fixture.fork } }));

import { createVoiceHelper, type VoiceHelperOptions } from "./voiceHelper";

function forked(index: number): FakeChild {
  const child = fixture.children[index];
  if (!child) throw new Error(`No helper process ${index} was started.`);
  return child;
}

beforeEach(() => {
  vi.useFakeTimers();
  fixture.children = [];
  fixture.fork.mockReset().mockImplementation(() => {
    const child = new FakeChild();
    fixture.children.push(child);
    return child;
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("where this computer transcribes", () => {
  it("runs the voice helper where its library lists a graphics provider and keeps the window's recognizer elsewhere", () => {
    // What ONNX Runtime 1.24's builds list: Apple silicon's, an Intel Mac's
    // (no build) and Linux arm64's (no graphics provider).
    const graphicsCard = true;
    expect(recognizerPlaceFor({ providers: ["cpu", "webgpu", "coreml"], graphicsCard })).toBe(
      "helper",
    );
    expect(recognizerPlaceFor({ providers: null, graphicsCard })).toBe("window");
    expect(recognizerPlaceFor({ providers: ["cpu"], graphicsCard })).toBe("window");
  });
});

describe("the voice helper process", () => {
  const options = { entryPath: "/app/out/main/voiceHelper.js", modelsDir: "/data/models" };

  it("starts on the first recording with the models directory, and hands it the recording", async () => {
    const helper = createVoiceHelper(options);
    expect(fixture.fork).not.toHaveBeenCalled();
    const audio = new Float32Array([0.25, -0.25]);
    const words = helper.transcribe(audio);
    expect(fixture.fork).toHaveBeenCalledWith(options.entryPath, [options.modelsDir], {
      serviceName: "Infinitary Voice",
      stdio: "inherit",
      env: expect.any(Object),
    });
    const child = forked(0);
    expect(child.sent[0]).toMatchObject({ type: "transcribe", audio });
    child.reply(0, { type: "result", text: "Please fix the login page." });
    await expect(words).resolves.toBe("Please fix the login page.");
  });

  it("ends the process after three idle minutes and starts a fresh one for the next recording", async () => {
    const helper = createVoiceHelper(options);
    const warm = helper.warmUp();
    const child = forked(0);
    child.reply(0, { type: "ready" });
    await warm;
    vi.advanceTimersByTime(RECOGNIZER_IDLE_MS - 1);
    expect(child.ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(child.ended).toHaveBeenCalledOnce();
    const again = helper.warmUp();
    expect(fixture.fork).toHaveBeenCalledTimes(2);
    forked(1).reply(0, { type: "ready" });
    await again;
  });

  it("fails a recording whose helper exits, and starts another for the next", async () => {
    const helper = createVoiceHelper(options);
    const words = helper.transcribe(new Float32Array(8));
    forked(0).emit("exit", 9);
    await expect(words).rejects.toThrow("The voice helper stopped working.");
    const next = helper.transcribe(new Float32Array(8));
    const child = forked(1);
    child.reply(0, { type: "result", text: "again" });
    await expect(next).resolves.toBe("again");
  });

  it("ends the process when the app releases it", () => {
    const helper = createVoiceHelper(options);
    void helper.warmUp().catch(() => {});
    helper.release();
    expect(forked(0).ended).toHaveBeenCalledOnce();
  });
});

/** The environment the helper at `index` was started with. */
function startedEnv(index: number): NodeJS.ProcessEnv {
  const options = fixture.fork.mock.calls[index]?.[2] as { env: NodeJS.ProcessEnv } | undefined;
  if (!options) throw new Error(`No helper process ${index} was started.`);
  return options.env;
}

/** Lets the helper's promise chain run to its next wait. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
}

// #1503: on a computer with a 2 GB NVIDIA card beside Intel graphics, the
// speech library takes the discrete card, cannot fit the model there, and
// dictation failed every time while the Intel graphics could hold it.
describe("a graphics card too small for the model", () => {
  /** The reporter's own error on that card. */
  const OUT_OF_MEMORY =
    "WebGPU validation failed. [Invalid Buffer (unlabeled)] is invalid. - While encoding [CommandEncoder (unlabeled)].CopyBufferToBuffer([Buffer (unlabeled)], 0, [Invalid Buffer (unlabeled)], 0, 1536000). - While finishing [CommandEncoder (unlabeled)].";
  const HIDE_NVIDIA = { VK_LOADER_DRIVERS_DISABLE: "*nvidia*,*nouveau*" };

  function helperWith(otherCard: VoiceHelperOptions["otherCard"]) {
    return createVoiceHelper({
      entryPath: "/app/out/main/voiceHelper.js",
      modelsDir: "/data/models",
      otherCard,
    });
  }

  it("starts the helper again on the other card, runs the request there, and keeps that card for the run", async () => {
    const helper = helperWith(() => HIDE_NVIDIA);
    const warm = helper.warmUp();
    forked(0).reply(0, { type: "error", message: OUT_OF_MEMORY });
    await settle();
    expect(forked(0).ended).toHaveBeenCalledOnce();
    expect(startedEnv(1)).toMatchObject(HIDE_NVIDIA);
    expect(forked(1).sent[0]).toMatchObject({ type: "init" });
    forked(1).reply(0, { type: "ready" });
    await warm;

    vi.advanceTimersByTime(RECOGNIZER_IDLE_MS);
    expect(forked(1).ended).toHaveBeenCalledOnce();
    const words = helper.transcribe(new Float32Array(8));
    expect(startedEnv(2)).toMatchObject(HIDE_NVIDIA);
    forked(2).reply(0, { type: "result", text: "Polish words" });
    await expect(words).resolves.toBe("Polish words");
  });

  it("moves a recording that waited behind the failed warm-up to the other card", async () => {
    const helper = helperWith(() => HIDE_NVIDIA);
    const warm = helper.warmUp();
    const audio = new Float32Array([0.5, -0.5]);
    const words = helper.transcribe(audio);
    forked(0).reply(0, { type: "error", message: OUT_OF_MEMORY });
    await settle();
    const moved = forked(1);
    expect(moved.sent.map((each) => each.type).sort()).toEqual(["init", "transcribe"]);
    for (const [index, each] of moved.sent.entries()) {
      moved.reply(
        index,
        each.type === "init" ? { type: "ready" } : { type: "result", text: "on the Intel card" },
      );
    }
    await warm;
    await expect(words).resolves.toBe("on the Intel card");
    expect(moved.sent.find((each) => each.type === "transcribe")?.audio).toEqual(audio);
    expect(fixture.fork).toHaveBeenCalledTimes(2);
  });

  it("says the card has no memory for the model where there is no other card", async () => {
    const helper = helperWith(() => null);
    const words = helper.transcribe(new Float32Array(8));
    forked(0).reply(0, { type: "error", message: OUT_OF_MEMORY });
    const error = await words.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RecognizerError);
    expect((error as RecognizerError).failure).toBe("graphics-memory");
    expect(fixture.fork).toHaveBeenCalledOnce();
  });

  it("moves only once: the other card failing too says so", async () => {
    const helper = helperWith(() => HIDE_NVIDIA);
    const words = helper.transcribe(new Float32Array(8));
    forked(0).reply(0, { type: "error", message: OUT_OF_MEMORY });
    await settle();
    forked(1).reply(0, { type: "error", message: OUT_OF_MEMORY });
    const error = await words.catch((caught: unknown) => caught);
    expect((error as RecognizerError).failure).toBe("graphics-memory");
    expect(fixture.fork).toHaveBeenCalledTimes(2);
  });

  it("keeps the card for any other error", async () => {
    const helper = helperWith(() => HIDE_NVIDIA);
    const words = helper.transcribe(new Float32Array(8));
    forked(0).reply(0, { type: "error", message: "no adapter" });
    await expect(words).rejects.toThrow("no adapter");
    expect(fixture.fork).toHaveBeenCalledOnce();
  });
});
