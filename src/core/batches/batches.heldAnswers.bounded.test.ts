import type { BatchChange } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { failed, REPO, setup } from "../../../tests/helpers/batchesHarness";

// Intent: INF-20166 lets answers to a held batch overlap while one of them combines it, so what
// goes up must not depend on how they interleave. The rules, in plain words:
// 1. The last answer the app took decides what goes up: Try again carries the batch's changes
//    not sent back; a send-back carries the rest; a send-back that declares its own fix, or a
//    repair's declared pass, carries nothing, and the batch stays held at its version.
// 2. It goes up once, however a combine was cut, a push lost or the app restarted between.
// 3. Once nothing runs, nothing is left asked to go up.
// 4. A version carrying a change sent back never merges.
//
// Bounded check: every sequence of up to `BOUND` events below, on the real `Batches` over its
// saved record and stand-in host, from a batch of two held for a failed build. Every combine
// waits until the sequence ends, the app restarts or a push is lost, which lets the waiting
// combine go on and loses its push, so answers land while one combines and after a push is
// kept. An answer the app closed on before answering may or may not have been saved, so a
// sequence with one is judged by rules 2 and 3 alone.

const PARSER: BatchChange = {
  taskId: "t-parser",
  branch: "inf/parser-dates",
  head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  title: "fix(parser): read dates with a time zone",
  body: "- Dates with a time zone are read as written.",
  at: 1_000,
};
const EXPORT: BatchChange = {
  taskId: "t-export",
  branch: "inf/export-csv",
  head: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  title: "feat(export): add a CSV export",
  body: "- A report exports as CSV.",
  at: 2_000,
};
const FIX = "t-fix";

type Answer = "try-again" | "send-back" | "send-back with its fix" | "declared pass";
type Event = Answer | "a pass" | "a cut combine" | "a lost push" | "restart";
const EVENTS: readonly Event[] = [
  "try-again",
  "send-back",
  "send-back with its fix",
  "declared pass",
  "a pass",
  "a cut combine",
  "a lost push",
  "restart",
];
const BOUND = 3;

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

async function held() {
  const home = setup();
  void home.approve(PARSER);
  void home.approve(EXPORT);
  await home.pass();
  home.host.report([failed("build")]);
  await home.pass();
  // Ready to merge, so a credited held version would merge and a wrong one shows.
  home.host.ready("clean");
  return home;
}

async function play(sequence: readonly Event[]): Promise<string[]> {
  const broken: string[] = [];
  const home = await held();
  const { head } = home.open();
  const pushes = home.heard.pushes.length;
  let letGo = home.slowRead("combine");
  let cuts = 0;
  let restarts = 0;
  const answers: { answer: Answer; app: number; out: { done: boolean; value?: unknown } }[] = [];
  const ask = (answer: Answer, asked: Promise<unknown>) => {
    const out: { done: boolean; value?: unknown } = { done: false };
    asked.then(
      (value) => Object.assign(out, { done: true, value }),
      () => Object.assign(out, { done: true }),
    );
    answers.push({ answer, app: restarts, out });
  };
  const sendBack = {
    action: "send-back" as const,
    head,
    changes: [{ taskId: EXPORT.taskId, reason: "fails" }],
  };
  for (const event of sequence) {
    switch (event) {
      case "try-again":
        ask(event, home.batches.answer(REPO, { action: "try-again", head }));
        break;
      case "send-back":
        ask(event, home.batches.answer(REPO, sendBack));
        break;
      case "send-back with its fix":
        ask(event, home.batches.answer(REPO, sendBack, FIX, FIX));
        break;
      case "declared pass":
        ask(event, home.batches.declarePassed(REPO, head));
        break;
      case "a pass":
        void home.pass().catch(() => {});
        break;
      case "a cut combine":
        cuts += 1;
        home.whileCombining(() => {
          if (cuts === 0) return;
          cuts -= 1;
          throw new Error("git was cut");
        });
        break;
      case "a lost push":
        // The push and the one try after it in the same turn, from the combine waiting now.
        home.cutPushes("lost", "lost");
        letGo();
        letGo = home.slowRead("combine");
        break;
      case "restart":
        letGo();
        restarts += 1;
        await home.restart().catch(() => {});
        letGo = home.slowRead("combine");
        break;
    }
    for (let hop = 0; hop < 5; hop++) await settle();
  }
  letGo();
  cuts = 0;
  for (let pass = 0; pass <= sequence.length + 2; pass++) await home.pass().catch(() => {});
  for (let hop = 0; hop < 5; hop++) await settle();

  // Answered once everything settled: a refusal in words, anything else taken, a push cut after
  // the answer was saved included.
  const unheard = answers.filter(({ out }) => !out.done);
  if (unheard.some(({ app }) => app === restarts))
    broken.push(`2: ${unheard[0]?.answer} was never answered`);
  const taken = answers
    .filter(({ out }) => out.done && out.value === undefined)
    .map(({ answer }) => answer);
  const last = taken.at(-1);
  const sentBack = taken.some((answer) => answer.startsWith("send-back"));
  const goesUp = last === "try-again" || last === "send-back";
  const went = home.heard.pushes.length - pushes;
  if (went > 1) broken.push(`2: it went up ${went} times`);
  if (unheard.length) {
    if (home.record().goesUp) broken.push("3: a combine is still asked for");
    return broken;
  }
  if (goesUp && went === 0) broken.push(`1: ${last}, taken last, never went up`);
  if (!goesUp && went > 0) broken.push(`1: ${last ?? "no answer"}, taken last, went up`);
  if (goesUp && went === 1) {
    const members = home.record().open?.members.map((member) => member.taskId);
    const expected = sentBack ? [PARSER.taskId] : [PARSER.taskId, EXPORT.taskId];
    if (JSON.stringify(members) !== JSON.stringify(expected))
      broken.push(`1: it went up with ${members?.join(" and ") ?? "nothing"}`);
  }
  const mergedHeld = [...home.host.pulls.values()].some(
    (pull) => pull.merged && pull.head === head,
  );
  if (sentBack && mergedHeld) broken.push("4: the version carrying a change sent back merged");
  if (home.record().goesUp) broken.push("3: a combine is still asked for");
  return broken;
}

function* sequences(length: number): Generator<Event[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const head of sequences(length - 1)) for (const event of EVENTS) yield [...head, event];
}

describe("answers to a held batch, across every short order", () => {
  it("carries out the last answer taken, once, whatever combine, push or restart comes between", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const failures: string[] = [];
    let tried = 0;
    for (let length = 1; length <= BOUND; length++)
      for (const sequence of sequences(length)) {
        tried += 1;
        for (const words of await play(sequence)) failures.push(`${sequence.join(", ")}: ${words}`);
      }
    vi.restoreAllMocks();
    // A few of each rule's, so one rule's many cannot hide another's.
    const shown = ["1", "2", "3", "4"].flatMap((rule) =>
      failures.filter((failure) => failure.includes(`: ${rule}: `)).slice(0, 3),
    );
    expect(shown).toEqual([]);
    expect(tried).toBe(8 + 8 ** 2 + 8 ** 3);
  }, 300_000);
});
