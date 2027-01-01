import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Google's own Chat Completions address as a Gemini 3 or 4 model answers there
 * (outside issue #2667), typed from Google's pages on thought signatures
 * (docs.cloud.google.com/vertex-ai/generative-ai/docs/thought-signatures and
 * aistudio.google.com/docs/thought-signatures):
 *
 * - A signature sits at `tool_calls[].extra_content.google.thought_signature`,
 *   on the first call of a reply alone when the reply holds several.
 * - Only the current turn is checked, everything after the newest user
 *   message: the first call of each of its steps must carry its own signature,
 *   or the request is refused with a 400.
 *
 * The stream is shaped as one captured from that address
 * (discuss.ai.google.dev/t/109823): a call arrives whole in one entry with no
 * `index`, every chunk counts usage, and the reply ends on "stop", calls or not.
 */
export const GEMINI = "models/gemini-4-carbon";
/** A model on the same address that signs nothing and asks for nothing back. */
export const GEMMA = "models/gemma-4-31b-it";

type GoogleCall = { name: string; args: object };
export type GoogleReply = GoogleCall[] | string | { fails: number };

type SentCall = {
  id: string;
  function: { name: string };
  extra_content?: { google?: { thought_signature?: string } };
};
type GoogleMessage = { role: string; tool_calls?: SentCall[] };
type GoogleBody = { model: string; messages: GoogleMessage[] };

export type GoogleChatServer = {
  baseUrl: string;
  /** Every chat request, in order. */
  requests: GoogleBody[];
  /** What each refused request was told, in order. */
  refusals: string[];
  /** The signature each call id was sent with, none for a call that got none. */
  issued: Map<string, string | undefined>;
  close: () => Promise<void>;
};

const CHECK_TEXT = "FIRSTMATE_CUSTOM_API_OK";

/** `reply` answers every request that is not Save's check, told how many steps the turn already has. */
export async function startGoogleChatServer(
  reply: (request: { steps: number; model: string }) => GoogleReply,
): Promise<GoogleChatServer> {
  const requests: GoogleBody[] = [];
  const refusals: string[] = [];
  const issued: GoogleChatServer["issued"] = new Map();

  const missing = (body: GoogleBody): string | undefined => {
    const turn = body.messages.findLastIndex((message) => message.role === "user") + 1;
    for (const [index, message] of body.messages.entries()) {
      const first = message.tool_calls?.[0];
      if (index < turn || !first) continue;
      const signature = first.extra_content?.google?.thought_signature;
      if (!signature || signature !== issued.get(first.id))
        return `Function call is missing a thought_signature in functionCall parts. This is required for tools to work correctly, and missing thought_signature may lead to degraded model performance. Additional data, function call \`default_api:${first.function.name}\` , position ${index + 1}. please refer to https://ai.google.dev/gemini-api/docs/thought-signatures for more details.`;
    }
    return undefined;
  };

  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (request.method === "GET") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ data: [{ id: GEMINI }, { id: GEMMA }] }));
      return;
    }
    const body = JSON.parse(raw) as GoogleBody;
    requests.push(body);
    const signs = body.model === GEMINI;
    const refusal = signs ? missing(body) : undefined;
    if (refusal) {
      refusals.push(refusal);
      refuse(response, 400, refusal, "INVALID_ARGUMENT");
      return;
    }
    const answer = raw.includes("synthetic API connection check")
      ? checkReply(raw)
      : reply({ steps: steps(body), model: body.model });
    if (!Array.isArray(answer) && typeof answer !== "string") {
      refuse(response, answer.fails, "The model is overloaded.", "UNAVAILABLE");
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    if (typeof answer === "string") {
      response.end(stream(body.model, [{ role: "assistant", content: answer }]));
      return;
    }
    const calls = answer.map((call, index) => {
      const id = `function-call-${5_873_527_561 + issued.size}`;
      const signature =
        signs && index === 0
          ? Buffer.from(`thought ${id} `.repeat(9)).toString("base64")
          : undefined;
      issued.set(id, signature);
      return {
        ...(signature ? { extra_content: { google: { thought_signature: signature } } } : {}),
        function: { arguments: JSON.stringify(call.args), name: call.name },
        id,
        type: "function",
      };
    });
    response.end(
      stream(
        body.model,
        calls.map((call) => ({ role: "assistant", tool_calls: [call] })),
      ),
    );
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1beta/openai`,
    requests,
    refusals,
    issued,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((done) => server.close(() => done()));
    },
  };
}

/** How many answered steps of calls the current turn holds. */
function steps(body: GoogleBody): number {
  const turn = body.messages.findLastIndex((message) => message.role === "user") + 1;
  return body.messages.slice(turn).filter((message) => message.tool_calls?.length).length;
}

function checkReply(raw: string): GoogleReply {
  if (raw.includes("image_url")) return "unknown";
  if (raw.includes('"role":"tool"')) return CHECK_TEXT;
  return [{ name: "firstmate_echo", args: { text: CHECK_TEXT } }];
}

function refuse(response: ServerResponse, code: number, message: string, status: string): void {
  response.writeHead(code, { "Content-Type": "application/json; charset=UTF-8" });
  response.end(JSON.stringify([{ error: { code, message, status } }]));
}

function stream(model: string, deltas: object[]): string {
  const chunk = (delta: object, finish?: string) =>
    `data: ${JSON.stringify({
      choices: [{ delta, ...(finish ? { finish_reason: finish } : {}), index: 0 }],
      created: 1_763_623_955,
      id: "E8QeabuMK8WMjMcPsam5sQw",
      model,
      object: "chat.completion.chunk",
      usage: { completion_tokens: 28, prompt_tokens: 116, total_tokens: 660 },
    })}\n\n`;
  return `${deltas.map((delta) => chunk(delta)).join("")}${chunk({ role: "assistant" }, "stop")}data: [DONE]\n\n`;
}

/** What a request sends back for each step of calls: every call's id and the signature on it. */
export function signedSteps(body: GoogleBody): [id: string, signature: string | undefined][][] {
  return body.messages.flatMap((message) =>
    message.tool_calls?.length
      ? [
          message.tool_calls.map((call): [string, string | undefined] => [
            call.id,
            call.extra_content?.google?.thought_signature,
          ]),
        ]
      : [],
  );
}
