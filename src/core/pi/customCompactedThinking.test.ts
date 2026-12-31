import { createHash } from "node:crypto";
import type { Api, AssistantMessage, Model, ToolResultMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { THINKING_REFUSED_ENTRY, withoutStaleThinking } from "./customCompactedThinking";

/**
 * The rule (docs/custom-api.md, outside issues #1393 and #3133): after a
 * compaction, or once Claude refused the thinking a conversation held, a
 * custom Messages connection with adaptive thinking sends no thinking from a
 * turn before the later of the two, and sends back the thinking of every turn
 * after it, whatever milliseconds Pi stamped the turns and the summary in.
 * Pi stamps both in whole milliseconds, and the first turn after a summary
 * often starts in the summary's own millisecond, so the stamps alone cannot
 * tell that turn from the turns kept before the summary.
 *
 * A bounded check: every session of up to five steps, each a tool turn, a
 * compaction or a refusal, with one or two of the last two, stamped from three successive
 * milliseconds without going back, keeping any turn before the latest
 * compaction or none, sent as Pi projects it and as an extension runner
 * clones it.
 */

afterEach(() => {
  vi.useRealTimers();
});

const BASE = Date.UTC(2026, 11, 18, 17, 42, 49, 230);

/** A Messages line whose check found adaptive thinking (`customApiCheck.ts`). */
const MODEL: Model<Api> = {
  id: "claude-opus-5-5",
  name: "claude-opus-5-5",
  api: "anthropic-messages",
  provider: "fm-custom-gateway",
  baseUrl: "http://127.0.0.1:4000/v1",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  contextWindow: 64_000,
  maxTokens: 16_000,
  compat: { forceAdaptiveThinking: true },
};

type Step = "turn" | "compaction" | "refusal";
const STEPS: Step[] = ["turn", "compaction", "refusal"];

function* sessions(longest: number): Generator<Step[]> {
  for (let length = 1; length <= longest; length++)
    for (let code = 0; code < STEPS.length ** length; code++) {
      const steps = Array.from(
        { length },
        (_, at) => STEPS[Math.floor(code / STEPS.length ** at) % STEPS.length] as Step,
      );
      const points = steps.filter((step) => step !== "turn").length;
      if (points >= 1 && points <= 2) yield steps;
    }
}

/** Every stamp sequence a clock that never goes back gives `length` steps across `span` milliseconds. */
function* clocks(length: number, span: number, from = 0): Generator<number[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (let at = from; at < span; at++)
    for (const rest of clocks(length - 1, span, at)) yield [at, ...rest];
}

/** One tool turn as Pi saves a Messages reply: signed thinking, redacted thinking on odd turns, a call. */
function turn(n: number, timestamp: number): AssistantMessage {
  const signature = createHash("sha256").update(`thought ${n}`).digest("base64url");
  return {
    role: "assistant",
    api: "anthropic-messages",
    provider: MODEL.provider,
    model: MODEL.id,
    responseId: `msg_01${signature.slice(0, 22)}`,
    content: [
      {
        type: "thinking",
        thinking: `Thought ${n}: read the next part.`,
        thinkingSignature: `sig-${signature}`,
      },
      ...(n % 2
        ? [
            {
              type: "thinking" as const,
              thinking: "[Reasoning redacted]",
              thinkingSignature: `EqQB${signature}`,
              redacted: true,
            },
          ]
        : []),
      { type: "toolCall", id: `toolu_${n}`, name: "session_read", arguments: { part: n + 1 } },
    ],
    usage: {
      input: 4_000 * (n + 1),
      output: 30,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 4_000 * (n + 1) + 30,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp,
  };
}

function read(n: number, timestamp: number): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: `toolu_${n}`,
    toolName: "session_read",
    content: [{ type: "text", text: `Part ${n + 1}:\n# Architecture` }],
    isError: false,
    timestamp,
  };
}

it("sends a turn's thinking exactly when the record holds the turn after the summary and the refusal", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const wrong: string[] = [];
  for (const steps of sessions(5)) {
    const latest = steps.lastIndexOf("compaction");
    const point = steps.findLastIndex((step) => step !== "turn");
    const before = steps
      .slice(0, Math.max(0, latest))
      .flatMap((step, n) => (step === "turn" ? [n] : []));
    for (const stamps of clocks(steps.length, 3))
      for (const kept of [undefined, ...before])
        for (const form of ["projected", "cloned"] as const) {
          vi.setSystemTime(BASE);
          const record = SessionManager.inMemory();
          record.appendMessage({
            role: "user",
            content: "Read every part with session_read, then say so.",
            timestamp: BASE,
          });
          const ids = new Map<number, string>();
          for (const [n, step] of steps.entries()) {
            const at = BASE + (stamps[n] ?? 0);
            vi.setSystemTime(at);
            if (step === "turn") {
              ids.set(n, record.appendMessage(turn(n, at)));
              record.appendMessage(read(n, at));
            } else if (step === "refusal") {
              record.appendCustomEntry(THINKING_REFUSED_ENTRY);
            } else {
              const keep = n === latest && kept !== undefined ? (ids.get(kept) ?? null) : null;
              record.appendCompaction(
                "## Goal\nRead every part.\n\n## Progress\nSome parts read.",
                keep,
                40_000,
              );
            }
          }
          const projected = record.buildSessionProjection().messages;
          const sent = withoutStaleThinking(
            form === "cloned" ? structuredClone(projected) : projected,
            MODEL,
            "medium",
            record,
          );
          const label = `${steps.join(",")} at +${stamps.join(",")} keeping ${kept ?? "none"} ${form}`;
          for (const message of sent) {
            if (message.role !== "assistant") continue;
            const call = message.content.find((block) => block.type === "toolCall");
            const n = Number(call?.id.replace("toolu_", ""));
            const saved = turn(n, BASE + (stamps[n] ?? 0)).content;
            const expected = n > point ? saved : saved.filter((block) => block.type !== "thinking");
            if (JSON.stringify(message.content) !== JSON.stringify(expected))
              wrong.push(`${label}: turn ${n} sent ${message.content.map((block) => block.type)}`);
          }
          const after = steps.flatMap((step, n) => (step === "turn" && n > latest ? [n] : []));
          const sentTurns = sent.flatMap((message) =>
            message.role === "assistant"
              ? message.content.flatMap((block) =>
                  block.type === "toolCall" ? [Number(block.id.replace("toolu_", ""))] : [],
                )
              : [],
          );
          if (!after.every((n) => sentTurns.includes(n)))
            wrong.push(`${label}: a turn after the summary is missing`);
        }
  }
  expect(wrong).toEqual([]);
});
