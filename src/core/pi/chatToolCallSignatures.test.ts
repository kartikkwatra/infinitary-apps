import {
  type AssistantMessage,
  type Context,
  type Model,
  normalizeContext,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { stream as streamCompletions } from "@earendil-works/pi-ai/api/openai-completions";
import { describe, expect, it } from "vitest";
import { chatFrame } from "../../../tests/helpers/customApiDialect";

/**
 * Outside issue #2667: Google's own Chat address puts a Gemini 3 or 4 call's
 * thought signature at `tool_calls[].extra_content.google.thought_signature`
 * and refuses the turn's call sent back without it. Pi's Chat adapter, as
 * patched (patches/@earendil-works__pi-ai@1.10.0.patch), keeps the signature
 * on the call and sends it back unchanged, only for a call that came with one.
 */

const model: Model<"openai-completions"> = {
  id: "models/gemini-4-carbon",
  name: "models/gemini-4-carbon",
  api: "openai-completions",
  provider: "fm-custom-google",
  baseUrl: "http://127.0.0.1:9/v1beta/openai",
  reasoning: false,
  input: ["text"],
  contextWindow: 1_000_000,
  maxTokens: 64_000,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const user = { role: "user" as const, content: "Check both flights.", timestamp: 0 };

type SentAssistant = {
  tool_calls: { id: string; function: { arguments: string }; extra_content?: unknown }[];
  reasoning_details?: unknown;
};

/** Sends one request with these reply deltas; the request body Pi sent and the message it read. */
async function exchange(context: Context, deltas: object[]) {
  const bodies: { messages: ({ role: string } & SentAssistant)[] }[] = [];
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(JSON.parse(String(init?.body)));
    const sse = `${deltas.map((delta) => chatFrame(delta)).join("")}${chatFrame({}, "stop")}data: [DONE]\n\n`;
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  };
  const message = await streamCompletions(model, normalizeContext(context), {
    apiKey: "lab-key",
    fetch: fetch as typeof globalThis.fetch,
  }).result();
  return { messages: bodies[0]?.messages ?? [], message };
}

/** The assistant message sent back once every call of `reply` has its result, the reply saved and read first. */
async function sentBack(reply: AssistantMessage): Promise<SentAssistant> {
  const saved = JSON.parse(JSON.stringify(reply)) as AssistantMessage;
  const results = saved.content
    .filter((block): block is ToolCall => block.type === "toolCall")
    .map((call) => ({
      role: "toolResult" as const,
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: "text" as const, text: "On time" }],
      isError: false,
      timestamp: 0,
    }));
  const next = await exchange({ messages: [user, saved, ...results] }, [{ content: "Both fly." }]);
  const assistant = next.messages.find((message) => message.role === "assistant");
  if (!assistant) throw new Error("The replay sent no assistant message");
  return assistant;
}

const shapes = ["captured", "indexed", "arguments-split", "signed-last", "unsigned"] as const;
type Shape = (typeof shapes)[number];

/** One call as a server streams it, `captured` being the entry Google's address was seen to send. */
function streamed(shape: Shape, index: number, signature: string): object[] {
  const id = `function-call-${index}`;
  const args = JSON.stringify({ flight: `AA${index} "ü" 航班` });
  const signed = { extra_content: { google: { thought_signature: signature } } };
  const named = { id, type: "function", function: { name: "check_flight", arguments: args } };
  if (shape === "captured") return [{ role: "assistant", tool_calls: [{ ...signed, ...named }] }];
  if (shape === "indexed") return [{ tool_calls: [{ index, ...signed, ...named }] }];
  if (shape === "unsigned") return [{ tool_calls: [{ index, ...named }] }];
  if (shape === "signed-last")
    return [{ tool_calls: [{ index, ...named }] }, { tool_calls: [{ index, id, ...signed }] }];
  return [
    {
      tool_calls: [
        { index, ...signed, ...named, function: { name: "check_flight", arguments: "" } },
      ],
    },
    { tool_calls: [{ index, function: { arguments: args.slice(0, 7) } }] },
    { tool_calls: [{ index, function: { arguments: args.slice(7) } }] },
  ];
}

describe("Google's thought signature on a Chat tool call", () => {
  /**
   * Formal verification, bounded check. Rule: a signature the server put on a
   * tool call goes back unchanged on that same call after the reply is saved
   * and read, and a call the server did not sign is sent back with none. Every
   * reply of one to three calls in five shapes, run on the real patched
   * adapter; the expected answer is the generated calls themselves.
   */
  it("goes back on its own call for every reply of up to three calls", async () => {
    let replies: Shape[][] = [[]];
    let cases = 0;
    for (let length = 1; length <= 3; length++) {
      replies = replies.flatMap((reply) => shapes.map((shape) => [...reply, shape]));
      for (const reply of replies) {
        const signature = (index: number) => `CvcBAdHtim9+/${index}${reply[index]}==`;
        const { message } = await exchange(
          { messages: [user] },
          reply.flatMap((shape, index) => streamed(shape, index, signature(index))),
        );
        expect(message.errorMessage, reply.join(", ")).toBeUndefined();
        const { tool_calls } = await sentBack(message);
        expect(
          tool_calls.map(({ id, extra_content }) => ({ id, extra_content })),
          reply.join(", "),
        ).toEqual(
          reply.map((shape, index) => ({
            id: `function-call-${index}`,
            extra_content:
              shape === "unsigned"
                ? undefined
                : { google: { thought_signature: signature(index) } },
          })),
        );
        cases++;
      }
    }
    expect(cases).toBe(5 + 25 + 125);
  });

  it("is never made from the reasoning an older session kept for OpenRouter in the same place", async () => {
    const detail = { type: "reasoning.encrypted", id: "function-call-0", data: "gAAAAABpc2Vj" };
    const { message } = await exchange({ messages: [user] }, streamed("unsigned", 0, ""));
    for (const block of message.content)
      if (block.type === "toolCall") block.thoughtSignature = JSON.stringify(detail);
    const assistant = await sentBack(message);
    expect(assistant.reasoning_details).toEqual([detail]);
    expect(assistant.tool_calls[0]).not.toHaveProperty("extra_content");
  });
});
