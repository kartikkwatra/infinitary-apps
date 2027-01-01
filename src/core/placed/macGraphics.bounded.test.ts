import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { graphicsProgram } from "./macGraphics";

/**
 * Formal verification (bounded check), from INF-23268's goal: once the
 * graphics-use program sends a line that is not a whole answer, nothing more
 * from that process is passed on, however its output is split into chunks.
 *
 * The rule: whatever lines the program sends and wherever the pipe cuts them,
 * the app hears each whole answer before the first broken line, once and in
 * order, and nothing after it; and a program that sent one is ended.
 *
 * A real pipe picks its own cuts, so the process stands in here.
 */

const spawned = vi.hoisted(() => ({ child: undefined as unknown }));
vi.mock("node:child_process", async (load) => ({
  ...(await load<typeof import("node:child_process")>()),
  spawn: () => spawned.child,
}));
// Building the environment for each start would be most of this check's time, and the stand-in ignores it.
vi.mock("../hostEnv", () => ({ hostEnv: () => ({}) }));

const LINES = 3;
const CHUNKS = 3;

/** As scripts/graphics-use.c prints its lines, each answer told apart by its place. */
const KINDS = {
  answers: (at: number) => `{"busy":0.2${at + 1}}`,
  "stops short": () => '{"busy":',
  "says nothing": () => "",
} as const;
type Kind = keyof typeof KINDS;

function* listsOf(length: number): Generator<Kind[]> {
  if (length === 0) yield [];
  else
    for (const list of listsOf(length - 1))
      for (const kind of Object.keys(KINDS) as Kind[]) yield [...list, kind];
}

/** Every way to cut this many bytes into at most `chunks` pieces, as the places it is cut. */
function* cutsOf(bytes: number, chunks: number, from = 1): Generator<number[]> {
  yield [];
  if (chunks > 1)
    for (let at = from; at < bytes; at++)
      for (const later of cutsOf(bytes, chunks - 1, at + 1)) yield [at, ...later];
}

const loop = () => new Promise((resolve) => setImmediate(resolve));

async function hear(output: Buffer, cuts: number[]): Promise<{ heard: unknown[]; ended: boolean }> {
  const unref = () => {};
  const stdout = Object.assign(new Readable({ read() {} }), { unref });
  const stdin = Object.assign(new Writable(), { unref });
  let ended = false;
  const kill = () => {
    ended = true;
  };
  spawned.child = Object.assign(new EventEmitter(), { pid: 1, stdin, stdout, unref, kill });
  const heard: unknown[] = [];
  graphicsProgram("infinitary-graphics-use")
    .spawn()
    .onMessage((answer) => heard.push(answer));
  await loop();
  // What a program wrote before it was killed is still in the pipe, so every chunk arrives.
  for (const [at, from] of [0, ...cuts].entries()) stdout.push(output.subarray(from, cuts[at]));
  await loop();
  return { heard, ended };
}

describe("the graphics-use program's output", () => {
  it(`is heard up to its first broken line, over every cut of up to ${LINES} lines into up to ${CHUNKS} chunks`, async () => {
    const wrong: string[] = [];
    let cases = 0;
    for (let length = 1; length <= LINES; length++)
      for (const list of listsOf(length)) {
        const output = Buffer.from(list.map((kind, at) => `${KINDS[kind](at)}\n`).join(""));
        const broken = list.findIndex((kind) => kind !== "answers");
        const whole = [{ busy: 0.21 }, { busy: 0.22 }, { busy: 0.23 }].slice(
          0,
          broken < 0 ? length : broken,
        );
        const every = [...cutsOf(output.length, CHUNKS)];
        cases += every.length;
        const got = await Promise.all(every.map((cuts) => hear(output, cuts)));
        for (const [at, { heard, ended }] of got.entries())
          if (JSON.stringify(heard) !== JSON.stringify(whole) || ended !== broken >= 0)
            wrong.push(
              `${list.join(", ")} cut at ${every[at]}: ${JSON.stringify(heard)}, ${ended}`,
            );
      }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(cases).toBe(10_117);
  });
});
