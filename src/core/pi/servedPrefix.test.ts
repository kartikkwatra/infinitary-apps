import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ServedPrefix } from "./servedPrefix";

// A Pi session hashed its whole conversation as each prompt was served, in
// the listeners of Pi's own event, and held the core's main thread for tens
// to hundreds of milliseconds a prompt on long crew conversations. The
// fingerprint must stay the one the decision record keeps
// (docs/provenance-capture.md, `served.prompt.prefix`): the message count and
// sha256 of the JSON of the live messages the prompt was appended to, after
// any failed-turn thinking strip.

/** Messages in the shapes Pi keeps in a session's live state. */
const at = Date.UTC(2026, 11, 20, 9, 49, 21);
const usage = {
  input: 1520,
  output: 212,
  cacheRead: 90_112,
  cacheWrite: 0,
  reasoning: 64,
  totalTokens: 91_844,
  cost: { input: 0.0019, output: 0.0021, cacheRead: 0.0113, cacheWrite: 0, total: 0.0153 },
};
const reply = (stopReason: string, content: object[], extra: object = {}) => ({
  role: "assistant",
  content,
  api: "openai-codex-responses",
  provider: "openai-codex",
  model: "gpt-6.2-sol",
  usage,
  stopReason,
  timestamp: at + 4000,
  ...extra,
});
const thinking = {
  type: "thinking",
  thinking: "**Checking the branch**",
  thinkingSignature: "gAAAAABp",
};
const toolCall = {
  type: "toolCall",
  id: "call_Qm3t|fc_0a1b",
  name: "bash",
  arguments: { command: "git status --short", description: "Show working tree status" },
};
const system = () => ({
  role: "system",
  content: "",
  sections: { preamble: "You are a crewmate.", cwd: "Current working directory: /work" },
  timestamp: at,
});
const prompt = (words: string) => ({
  role: "user",
  content: [{ type: "text", text: words }],
  timestamp: at + 1000,
});
const failedReply = () =>
  reply("error", [thinking, { type: "text", text: "" }], {
    errorMessage: "Response incomplete: max_time_limit",
  });
const callReply = () => reply("toolUse", [thinking, toolCall]);
const toolResult = () => ({
  role: "toolResult",
  toolCallId: toolCall.id,
  toolName: "bash",
  content: [{ type: "text", text: " M src/core/pi/session.ts\n" }],
  details: {},
  isError: false,
  timestamp: at + 6000,
});
const answer = () =>
  reply("stop", [{ type: "text", text: "The branch has one changed file.", textSignature: "sig" }]);
const summary = () => ({
  role: "compactionSummary",
  summary: "## Goal\nFinish the served prompt fix.",
  tokensBefore: 182_204,
  timestamp: at + 9000,
});

/** The fingerprint as the record defines it: the whole chain, serialized at once. */
function whole(chain: readonly object[]) {
  return {
    messageCount: chain.length,
    sha256: createHash("sha256").update(JSON.stringify(chain)).digest("hex"),
  };
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * What happens to a session's live messages between a prompt being served
 * and its owner reading the fingerprint: Pi appends a message (a failed
 * reply with thinking, a tool call, its result, an answer, in turn), writes a
 * summary or drops a message by a context edit (each a new array, as Pi
 * replaces its state's messages), the session strips failed thinking in
 * place, Pi serves a prompt, the event loop takes a turn, or the owner reads.
 */
const STEPS = ["append", "summary", "edit", "strip", "serve", "turn", "read"] as const;
type Step = (typeof STEPS)[number];
const BOUND = 5;

function* sequences(length: number): Generator<Step[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const head of sequences(length - 1)) for (const step of STEPS) yield [...head, step];
}

describe("a Pi session's served prefix", () => {
  it(`fingerprints the messages each prompt followed as their whole JSON, in every order of up to ${BOUND} steps`, async () => {
    const appended = [failedReply, callReply, toolResult, answer];
    let cases = 0;
    for (let length = 0; length <= BOUND; length += 1) {
      for (const steps of sequences(length)) {
        const served = new ServedPrefix();
        // A resumed conversation whose failed reply still holds its thinking.
        let live: object[] = [system(), prompt("Fix the stall."), failedReply(), answer()];
        let says = 0;
        let latest: { chain: readonly object[]; before: object[] } | undefined;
        const read = () => {
          if (!latest) return;
          // The messages as they stand now, which a strip may have changed in place.
          expect(served.fingerprint(latest.chain), steps.join(" ")).toEqual(whole(latest.before));
        };
        for (const step of [...steps, "read" as const]) {
          if (step === "append") live.push((appended[says++ % appended.length] as () => object)());
          if (step === "summary") live = [live[0] as object, summary(), ...live.slice(-2)];
          if (step === "edit") live = live.filter((_, index) => index !== 2);
          if (step === "strip") served.stripFailedThinking(live);
          if (step === "serve") {
            const before = live.slice();
            const message = prompt(`Wake ${cases}: report where the work stands.`);
            live.push(message);
            latest = { chain: served.take(live, message), before };
          }
          if (step === "turn") await turn();
          if (step === "read") read();
        }
        served.release();
        cases += 1;
      }
    }
    // Every sequence of 0 to 5 of the 7 steps: 1 + 7 + 49 + 343 + 2401 + 16807.
    expect(cases).toBe(19_608);
  });

  it("serializes nothing as a prompt is served, and the read serializes only what the read-ahead left", async () => {
    const serialized = new Map<object, number>();
    const counted = (message: object) => {
      const proxy: object = new Proxy(message, {
        get(target, key, receiver) {
          if (key === "toJSON") serialized.set(proxy, (serialized.get(proxy) ?? 0) + 1);
          return Reflect.get(target, key, receiver);
        },
      });
      return proxy;
    };
    const live = [system(), prompt("Fix the stall."), callReply(), toolResult(), answer()].map(
      counted,
    );
    const before = live.slice();
    const message = prompt("Wake 2: report where the work stands.");
    live.push(message);
    const served = new ServedPrefix();
    const chain = served.take(live, message);
    expect(serialized.size).toBe(0);
    await turn();
    await turn();
    // Other work ran while the read-ahead was still reading.
    expect(serialized.size).toBeGreaterThan(0);
    expect(serialized.size).toBeLessThan(before.length);
    const fingerprint = served.fingerprint(chain);
    expect(before.map((entry) => serialized.get(entry))).toEqual([1, 1, 1, 1, 1]);
    expect(fingerprint).toEqual(whole(before));
  });
});
