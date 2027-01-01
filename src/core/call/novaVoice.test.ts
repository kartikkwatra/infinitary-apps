import { afterEach, expect, it, vi } from "vitest";
import type { NovaEvent } from "../pi/bedrockVoice";
import { CALL_SETUP, FINISHES_LAST, WORK_TOOL } from "../prompts/liveVoiceCall";
import { novaHistory, OneStream, openNovaVoice } from "./novaVoice";
import type { VoiceEvents, VoiceSession } from "./voiceSession";

/**
 * INF-13679: a call is "a real time continuous chat", and Amazon ends each
 * Nova Sonic stream at eight minutes, so a call moves to a new stream and
 * the captain hears one call.
 */

let session: VoiceSession | undefined;
afterEach(() => {
  session?.close();
  session = undefined;
});

/** One opened stream, held in memory: what it was sent, and a way to answer on it. */
type Line = { sent: NovaEvent[]; done: boolean; answer(event: NovaEvent): void };

async function call(times: { moveMs: number; moveByMs: number }, opens = () => true) {
  const lines: Line[] = [];
  const work: Parameters<VoiceEvents["work"]>[0][] = [];
  const closed: string[] = [];
  const quiet = () => {};
  const events: VoiceEvents = {
    audio: quiet,
    cut: quiet,
    heard: quiet,
    said: quiet,
    work: (asked) => work.push(asked),
    usage: quiet,
    closed: (how) => closed.push(how),
  };
  session = await openNovaVoice({
    setup: CALL_SETUP,
    events,
    times,
    connect: async (sent) => {
      if (lines.length > 0 && !opens()) throw new Error("503 ServiceUnavailable");
      const answers: NovaEvent[] = [];
      let wake = quiet;
      const line: Line = {
        sent: [],
        done: false,
        answer: (event) => {
          answers.push(event);
          wake();
        },
      };
      lines.push(line);
      void (async () => {
        for await (const event of sent) line.sent.push(event);
        line.done = true;
        wake();
      })();
      return (async function* () {
        while (!line.done) {
          const next = answers.shift();
          if (next) yield next;
          else
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
        }
      })();
    },
  });
  return { session, lines, work, closed };
}

/** Everything a stream was told in words, with who said it. */
function told(line: Line | undefined): string[] {
  const roles = new Map<unknown, unknown>();
  return (line?.sent ?? []).flatMap((event) => {
    const { contentStart, textInput } = event;
    if (contentStart) roles.set(contentStart.contentName, contentStart.role);
    return textInput ? [`${roles.get(textInput.contentName)}: ${textInput.content}`] : [];
  });
}

const spoken = (role: string, content: string): NovaEvent[] => [
  { contentStart: { contentId: content, type: "TEXT", role } },
  { textOutput: { contentId: content, content } },
];

it("moves a long call to a new stream with the conversation, the card and the work under way", async () => {
  const { session, lines, work, closed } = await call({ moveMs: 400, moveByMs: 60_000 });
  session.setCard('Title: "Merge the footer fix?".');
  for (const event of [
    ...spoken("USER", "Merge the footer fix."),
    { toolUse: { toolUseId: "t1", content: '{"request":"Merge the footer fix."}' } },
    ...spoken("ASSISTANT", "On it."),
  ])
    lines[0]?.answer(event);
  await vi.waitFor(() => expect(work).toHaveLength(1));

  await vi.waitFor(() => expect(lines[0]?.done).toBe(true), { timeout: 5_000 });
  expect(lines).toHaveLength(2);
  const [system, ...conversation] = told(lines[1]);
  expect(system).toContain("Merge the footer fix?");
  expect(conversation).toEqual(["USER: Merge the footer fix.", "ASSISTANT: On it."]);

  // The stream that asked is gone, so its result reaches the new one in words.
  session.sendResult("t1", "Merged the footer fix.", true);
  await vi.waitFor(() => expect(told(lines[1]).at(-1)).toContain("Merged the footer fix."));
  expect(told(lines[1]).at(-1)).toMatch(/^USER: \[Not the captain speaking/);
  expect(told(lines[0]).join()).not.toContain("Merged the footer fix.");
  expect(closed).toEqual([]);
});

// INF-15560: the captain chose a typed flag on the work tool saying a request finishes the last one.
it("declares the flag that a request finishes the last one, and passes it on with the request", async () => {
  const { lines, work } = await call({ moveMs: 60_000, moveByMs: 60_000 });
  await vi.waitFor(() => expect(lines[0]?.sent.some((event) => event.promptStart)).toBe(true));
  const declared = lines[0]?.sent.find((event) => event.promptStart)?.promptStart as
    | { toolConfiguration: { tools: { toolSpec: { inputSchema: { json: string } } }[] } }
    | undefined;
  const schema = JSON.parse(
    declared?.toolConfiguration.tools[0]?.toolSpec.inputSchema.json ?? "{}",
  );
  expect(schema.properties.finishes_last).toEqual({
    type: "boolean",
    description: WORK_TOOL.parameters[FINISHES_LAST]?.description,
  });
  expect(schema.required).toEqual(["request"]);

  lines[0]?.answer({ toolUse: { toolUseId: "t1", content: '{"request":"Show me the next."}' } });
  lines[0]?.answer({
    toolUse: {
      toolUseId: "t2",
      content: '{"request":"Show me the next important card.","finishes_last":true}',
    },
  });
  await vi.waitFor(() => expect(work).toHaveLength(2));
  expect(work).toEqual([
    { id: "t1", request: "Show me the next." },
    { id: "t2", request: "Show me the next important card.", finishesLast: true },
  ]);
});

it("stays on its stream while the captain speaks, until the stream's own end is near", async () => {
  const { session, lines } = await call({ moveMs: 200, moveByMs: 1_500 });
  const startedAt = Date.now();
  const loud = Buffer.alloc(3_200);
  for (let i = 0; i < loud.length; i += 2) loud.writeInt16LE(9_000, i);
  const speaking = setInterval(() => session.sendAudio(loud), 100);
  try {
    await vi.waitFor(() => expect(lines).toHaveLength(2), { timeout: 5_000 });
  } finally {
    clearInterval(speaking);
  }
  expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_400);
});

it("carries on with the stream it has when a new one does not open, losing nothing said meanwhile", async () => {
  let tries = 0;
  const { session, lines, closed } = await call({ moveMs: 200, moveByMs: 60_000 }, () => {
    tries += 1;
    return false;
  });
  await vi.waitFor(() => expect(tries).toBe(1), { timeout: 5_000 });
  session.sendText?.("Still there?");
  await vi.waitFor(() => expect(told(lines[0]).at(-1)).toBe("USER: Still there?"));
  expect(lines[0]?.done).toBe(false);
  expect(closed).toEqual([]);
});

it("tells a new stream the newest conversation that fits, the captain's words first", () => {
  const said = [
    { role: "USER" as const, text: "What is this card about?" },
    { role: "ASSISTANT" as const, text: "The footer fix." },
    { role: "USER" as const, text: "Merge it." },
    { role: "ASSISTANT" as const, text: "On it." },
    { role: "ASSISTANT" as const, text: "It is merged." },
  ];
  expect(novaHistory(said)).toEqual([
    ...said.slice(0, 3),
    { role: "ASSISTANT", text: "On it. It is merged." },
  ]);
  expect(novaHistory(said, 48)).toEqual([
    { role: "USER", text: "Merge it." },
    { role: "ASSISTANT", text: "On it. It is merged." },
  ]);
});

/**
 * The rule: each piece of speech and each result of a call reaches exactly
 * one stream, in the order it came, however the call moves between streams.
 * Every order of up to eight steps runs on the real code: a piece arrives, a
 * move begins, the new stream opens, or it fails to open.
 */
it("sends every piece to exactly one stream, in order, across every order of moves", () => {
  const STEPS = ["piece", "begin", "opened", "failed"] as const;
  let orders = 0;
  const run = (steps: readonly (typeof STEPS)[number][]) => {
    const put: { stream: number; piece: number }[] = [];
    let stream = 0;
    let pieces = 0;
    const line = new OneStream<number, number>(stream, (to, piece) =>
      put.push({ stream: to, piece }),
    );
    for (const step of [...steps, "failed"]) {
      if (step === "piece") line.send(pieces++);
      else if (step === "begin") line.hold();
      else if (step === "opened") line.release(++stream);
      else line.release();
    }
    orders += 1;
    expect(put.map((entry) => entry.piece)).toEqual([...new Array(pieces).keys()]);
    const streams = put.map((entry) => entry.stream);
    expect(streams).toEqual(streams.toSorted((a, b) => a - b));
    expect(line.current).toBe(stream);
  };
  const every = (steps: (typeof STEPS)[number][]) => {
    run(steps);
    if (steps.length < 8) for (const step of STEPS) every([...steps, step]);
  };
  every([]);
  expect(orders).toBe((4 ** 9 - 1) / 3);
});
