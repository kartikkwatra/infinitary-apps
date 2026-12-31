/**
 * Outside issues #2815 and #3701: a refused summary was read by its words
 * alone, and "Summarization failed: 400: {...}" was not among them, so it was
 * sent again without end. The approved goal reads a refusal "however the
 * provider words it". Pi's own clients against a loopback server, whose
 * answers are the ones #2815's reproduction recorded from each.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Api, Model } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { streamSimple as streamAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as streamCompletions } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as streamResponses } from "@earendil-works/pi-ai/api/openai-responses";
import { afterEach, describe, expect, it } from "vitest";
import { customApiStream } from "./customApiStream";
import { createCustomApiTransport } from "./customApiTransport";
import type { ObservedRequest } from "./piEvents";
import { observeRequests } from "./requestObserver";
import type { ModelRuntime } from "./types";

type Answer = { status: number; body: string; type?: string };
const json = (status: number, body: object): Answer => ({ status, body: JSON.stringify(body) });
const stream = (...events: { type: string }[]): Answer => ({
  status: 200,
  type: "text/event-stream",
  body: events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
});

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const CLIENTS = {
  "openai-completions": streamCompletions,
  "openai-responses": streamResponses,
  "anthropic-messages": streamAnthropic,
} as const;
type ClientApi = keyof typeof CLIENTS;

function modelOf(api: Api, baseUrl: string): Model<Api> {
  return {
    id: "scratch-model",
    name: "Scratch model",
    api,
    provider: "scratch",
    baseUrl,
    reasoning: false,
    input: ["text"],
    contextWindow: 200_000,
    maxTokens: 4_000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

/** The observer's record of one request `serve` failed. */
async function failedRequest(
  serve: ModelRuntime["streamSimple"],
  model: Model<Api>,
): Promise<ObservedRequest | undefined> {
  const observed = observeRequests({ streamSimple: serve } as ModelRuntime);
  const context = normalizeContext({
    messages: [{ role: "user", content: "Sum up.", timestamp: 1 }],
  });
  const reply = await observed.runtime
    .streamSimple(model, context, { cacheRetention: "none" })
    .result();
  expect(reply.stopReason).toBe("error");
  return observed.requests.at(-1);
}

/** A loopback server that gives every request `answer`; its address. */
async function serving(answer: Answer): Promise<string> {
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(answer.status, { "Content-Type": answer.type ?? "application/json" });
      response.end(answer.body);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The same through Pi's own client for `api`, from a server that gives `answer`. */
async function answered(api: ClientApi, answer: Answer): Promise<ObservedRequest | undefined> {
  const serve = CLIENTS[api] as unknown as ModelRuntime["streamSimple"];
  return failedRequest(
    (model, context, options) =>
      serve(model, context, { ...options, apiKey: "made-up", maxRetries: 0 }),
    modelOf(api, await serving(answer)),
  );
}

const MEMORY = {
  type: "invalid_request_error",
  message: "Not enough free memory to read this prompt.",
};
const BUSY = { message: "The model is busy. Try again later." };
const ANSWERS: Record<string, [Answer, refused: boolean]> = {
  "a 400 with its reason": [json(400, { type: "error", error: MEMORY }), true],
  "a 400 whose body is a web page": [
    { status: 400, body: "<html>refused</html>", type: "text/html" },
    true,
  ],
  "a 400 with no body": [{ status: 400, body: "" }, true],
  "a 404 for the model": [
    json(404, { error: { type: "not_found_error", message: "No such model" } }),
    true,
  ],
  // As OpenRouter documents a flagged input.
  "a 403 from its moderation": [
    json(403, { error: { code: 403, message: "Your input was flagged", metadata: {} } }),
    true,
  ],
  "a firewall's block page (403)": [
    { status: 403, body: "<html><h1>403 Forbidden</h1></html>", type: "text/html" },
    true,
  ],
  "a 400 worded as forbidden": [
    json(400, { error: { ...MEMORY, message: "access_denied: this prompt is forbidden" } }),
    true,
  ],
  "a key it does not accept (401)": [
    json(401, { error: { type: "authentication_error", message: "invalid x-api-key" } }),
    false,
  ],
  "a request over its size (413)": [
    json(413, {
      error: { type: "request_too_large", message: "Request exceeds the maximum size" },
    }),
    false,
  ],
  "too many requests (429)": [
    json(429, { error: { type: "rate_limit_error", message: "Too many requests" } }),
    false,
  ],
  "an outage (503)": [json(503, { error: BUSY }), false],
};

describe("whether a failed request was refused", () => {
  for (const api of Object.keys(CLIENTS) as ClientApi[])
    for (const [name, [answer, refused]] of Object.entries(ANSWERS))
      it(`${api}: ${name} is ${refused ? "a refusal" : "none"}`, async () => {
        expect((await answered(api, answer))?.refused).toBe(refused ? true : undefined);
      });

  it("reads the code of a failure that came after the server had answered 200", async () => {
    const anthropic = (error: object) =>
      answered("anthropic-messages", stream({ type: "error", ...{ error } }));
    expect((await anthropic(MEMORY))?.refused).toBe(true);
    expect((await anthropic({ type: "overloaded_error", ...BUSY }))?.refused).toBeUndefined();
    const openai = (code: string) =>
      answered(
        "openai-responses",
        stream({
          type: "response.failed",
          ...{ response: { id: "r", status: "failed", error: { code, message: "Failed." } } },
        }),
      );
    expect((await openai("invalid_prompt"))?.refused).toBe(true);
    expect((await openai("server_error"))?.refused).toBeUndefined();
  });

  it("reads a custom connection's status, since its words for a 404 name none", async () => {
    const custom = async (status: number) => {
      const baseUrl = await serving(json(status, { error: BUSY }));
      const transport = createCustomApiTransport({
        baseUrl,
        mode: "local",
        credential: { kind: "local-no-key" },
      });
      const model = modelOf("openai-completions", baseUrl);
      const stream = customApiStream(async () => ({
        transport,
        release: () => transport.close(),
        generation: {
          protocol: "openai-completions",
          model: model.id,
          limits: { context: model.contextWindow, output: model.maxTokens },
          storage: { kind: "no-store" },
        },
      }));
      return failedRequest(stream as unknown as ModelRuntime["streamSimple"], model);
    };
    expect((await custom(400))?.refused).toBe(true);
    expect((await custom(404))?.refused).toBe(true);
    expect((await custom(403))?.refused).toBe(true);
    expect((await custom(401))?.refused).toBeUndefined();
    expect((await custom(503))?.refused).toBeUndefined();
  });
});
