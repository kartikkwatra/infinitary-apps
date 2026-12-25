import { readFileSync } from "node:fs";
import http, { type IncomingHttpHeaders } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import net from "node:net";
import tls from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { type InputGate, startInputGate } from "../scripts/evals/inputGate.ts";
import { scratchDir } from "./helpers/scratchDirs.ts";

// Intent: the approved paired comparison's input ceiling holds before a request leaves the
// computer, through a route that leaves what the client sends unchanged (INF-16004's goal:
// "enforce a fresh, cache-read and cache-write input ceiling before dispatch ... without changing
// the plain comparison prompt").

type Seen = { method: string; url: string; headers: IncomingHttpHeaders; body: Buffer };
type Answer = { status: number; headers: Record<string, string>; body: string };

const TOKEN = "sk-ant-oat01-input-gate-test-not-a-real-token";

/** A stand-in for the Claude API that keeps what it was sent and answers from a queue. */
async function standInApi(answers: Answer[]) {
  const seen: Seen[] = [];
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    seen.push({
      method: request.method ?? "",
      url: request.url ?? "",
      headers: request.headers,
      body: Buffer.concat(chunks),
    });
    if (request.url?.startsWith("/v1/messages/count_tokens")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"input_tokens":11}');
      return;
    }
    const answer = answers.shift() ?? { status: 500, headers: {}, body: "no answer queued" };
    response.writeHead(answer.status, answer.headers);
    response.end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    seen,
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function streamAnswer(id: string, usage: Record<string, number> | undefined): Answer {
  const start = {
    id,
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [],
    ...(usage ? { usage } : {}),
  };
  const body = [
    "event: message_start",
    `data: ${JSON.stringify({ type: "message_start", message: start })}`,
    "",
    "event: content_block_start",
    'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
    "",
    "event: content_block_delta",
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi — ok"}}',
    "",
    "event: message_delta",
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":4}}',
    "",
    "event: message_stop",
    'data: {"type":"message_stop"}',
    "",
    "",
  ].join("\n");
  return {
    status: 200,
    headers: { "content-type": "text/event-stream", "request-id": "req_stand_in" },
    body,
  };
}

/** One request to the API's host the way a client does it: CONNECT through the gate, then TLS trusting the gate's authority. */
async function throughGate(
  gate: InputGate,
  request: { method: string; path: string; headers?: Record<string, string>; body?: Buffer },
): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  const proxy = new URL(gate.env.HTTPS_PROXY);
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    http
      .request({
        host: proxy.hostname,
        port: proxy.port,
        method: "CONNECT",
        path: "api.anthropic.com:443",
      })
      .on("connect", (answer, tunnel) =>
        answer.statusCode === 200
          ? resolve(tunnel)
          : reject(new Error(`CONNECT ${answer.statusCode}`)),
      )
      .on("error", reject)
      .end();
  });
  const ca = readFileSync(gate.env.NODE_EXTRA_CA_CERTS, "utf8");
  return new Promise((resolve, reject) => {
    const outgoing = https.request(
      {
        host: "api.anthropic.com",
        method: request.method,
        path: request.path,
        headers: {
          ...request.headers,
          ...(request.body ? { "content-length": String(request.body.length) } : {}),
        },
        // No agent: Node uses `createConnection` only then, and the gate's authority is the one trusted root.
        createConnection: () => tls.connect({ socket, servername: "api.anthropic.com", ca }),
      },
      async (answer) => {
        const chunks: Buffer[] = [];
        for await (const chunk of answer) chunks.push(chunk as Buffer);
        socket.destroy();
        resolve({
          status: answer.statusCode ?? 0,
          headers: answer.headers,
          body: Buffer.concat(chunks),
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end(request.body);
  });
}

function messagesBody(model: string, text: string): Buffer {
  // Spacing and characters a re-encoding would change: the API must get these exact bytes.
  return Buffer.from(
    `{"model": "${model}",  "max_tokens":128000, "stream":true,\n "messages":[{"role":"user","content":"${text}"}]}`,
  );
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setUp(answers: Answer[], ceiling: number, otherHosts?: "tunnel" | "refuse") {
  const api = await standInApi(answers);
  cleanups.push(api.close);
  const gate = await startInputGate({
    ceiling,
    scratch: scratchDir("input-gate-"),
    upstream: api.origin,
    windows: { "claude-opus-5-5": 1000, "claude-haiku-5-5": 100 },
    otherHosts,
  });
  cleanups.push(gate.close);
  return { api, gate };
}

const headers = {
  authorization: `Bearer ${TOKEN}`,
  "anthropic-beta": "oauth-2025-04-20,prompt-caching-scope-2026-01-05",
  "anthropic-version": "2023-06-01",
  "content-type": "application/json",
  "x-claude-code-session-id": "5d0f2c1e-0000-4000-8000-000000000000",
};

describe("the input gate", () => {
  it("passes the client's request and the API's answer through byte for byte and keeps no header", async () => {
    const usage = {
      input_tokens: 3,
      cache_read_input_tokens: 400,
      cache_creation_input_tokens: 120,
      output_tokens: 1,
    };
    const answer = streamAnswer("msg_gate_1", usage);
    const { api, gate } = await setUp([answer], 5000);
    const body = messagesBody("claude-opus-5-5", "Reply with the word hi. ¿Sí? ✓");
    const result = await throughGate(gate, {
      method: "POST",
      path: "/v1/messages?beta=true",
      headers,
      body,
    });

    expect(result.status).toBe(200);
    expect(result.body.toString("utf8")).toBe(answer.body);
    expect(api.seen).toHaveLength(1);
    expect(api.seen[0]?.url).toBe("/v1/messages?beta=true");
    expect(api.seen[0]?.body.equals(body)).toBe(true);
    for (const [name, value] of Object.entries(headers))
      expect(api.seen[0]?.headers[name]).toBe(value);
    expect(gate.requests()).toEqual([
      {
        n: 1,
        method: "POST",
        path: "/v1/messages",
        kind: "metered",
        model: "claude-opus-5-5",
        bytes: body.length,
        bound: 1000,
        status: 200,
        settled: "usage",
        counted: 523,
        usage: { fresh: 3, cacheRead: 400, cacheWrite: 120 },
        messageId: "msg_gate_1",
        startedAt: expect.any(Number),
        endedAt: expect.any(Number),
        meter: { model: "claude-opus-5-5", output: 4 },
      },
    ]);
    expect(JSON.stringify(gate.requests())).not.toContain(TOKEN);
    expect(gate.totals()).toMatchObject({ counted: 523, reserved: 0, admitted: 1, refused: 0 });
  });

  it("answers a request that could pass the ceiling itself, and the API never sees it", async () => {
    const usage = {
      input_tokens: 10,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 290,
    };
    const { api, gate } = await setUp([streamAnswer("msg_gate_2", usage)], 1500);
    const first = await throughGate(gate, {
      method: "POST",
      path: "/v1/messages",
      headers,
      body: messagesBody("claude-opus-5-5", "one"),
    });
    expect(first.status).toBe(200);

    // 600 counted plus a 1000 bound passes 1500.
    const second = await throughGate(gate, {
      method: "POST",
      path: "/v1/messages",
      headers,
      body: messagesBody("claude-opus-5-5", "two"),
    });
    expect(second.status).toBe(400);
    expect(JSON.parse(second.body.toString("utf8"))).toMatchObject({
      type: "error",
      error: { type: "invalid_request_error" },
    });
    expect(await gate.refused).toMatchObject({
      n: 2,
      kind: "refused",
      reason: "ceiling",
      model: "claude-opus-5-5",
    });

    // Once one is refused the run is over, even for a side call that would fit; free counting still passes.
    const side = await throughGate(gate, {
      method: "POST",
      path: "/v1/messages",
      headers,
      body: messagesBody("claude-haiku-5-5", "title"),
    });
    expect(side.status).toBe(400);
    const counting = await throughGate(gate, {
      method: "POST",
      path: "/v1/messages/count_tokens",
      headers,
      body: messagesBody("claude-opus-5-5", "two"),
    });
    expect(counting.status).toBe(200);

    expect(api.seen.map((request) => request.url)).toEqual([
      "/v1/messages",
      "/v1/messages/count_tokens",
    ]);
    expect(gate.requests().map((request) => [request.kind, request.reason])).toEqual([
      ["metered", undefined],
      ["refused", "ceiling"],
      ["refused", "closed"],
      ["passed", undefined],
    ]);
    expect(gate.totals()).toMatchObject({
      counted: 600,
      reserved: 0,
      admitted: 1,
      refused: 2,
      closedBy: "ceiling",
    });
  });

  it("counts an answer with no reading at its bound and an API error at nothing", async () => {
    const overloaded = {
      status: 529,
      headers: { "content-type": "application/json" },
      body: '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
    };
    const { gate } = await setUp([streamAnswer("msg_gate_3", undefined), overloaded], 5000);
    await throughGate(gate, {
      method: "POST",
      path: "/v1/messages",
      headers,
      body: messagesBody("claude-opus-5-5", "a"),
    });
    const failed = await throughGate(gate, {
      method: "POST",
      path: "/v1/messages",
      headers,
      body: messagesBody("claude-haiku-5-5", "b"),
    });
    expect(failed.status).toBe(529);
    expect(gate.requests().map((request) => [request.settled, request.counted])).toEqual([
      ["unread", 1000],
      ["upstream-error", 0],
    ]);
    expect(gate.totals()).toMatchObject({ counted: 1000, unread: 1 });
  });

  it("refuses a batch and a model it has no window for without contacting the API", async () => {
    const { api, gate } = await setUp([], 5000);
    const batch = await throughGate(gate, {
      method: "POST",
      path: "/v1/messages/batches",
      headers,
      body: Buffer.from('{"requests":[]}'),
    });
    expect(batch.status).toBe(400);
    expect(gate.requests()[0]).toMatchObject({ kind: "refused", reason: "unmetered-endpoint" });
    expect(api.seen).toEqual([]);

    const { api: api2, gate: gate2 } = await setUp([], 5000);
    const unknown = await throughGate(gate2, {
      method: "POST",
      path: "/v1/messages",
      headers,
      body: messagesBody("claude-opus-9", "x"),
    });
    expect(unknown.status).toBe(400);
    expect(gate2.requests()[0]).toMatchObject({
      kind: "refused",
      reason: "unknown-model",
      model: "claude-opus-9",
    });
    expect(api2.seen).toEqual([]);
  });

  it("passes another host's connection through unread, or refuses it when told to", async () => {
    const echo = net.createServer((socket) => socket.pipe(socket));
    await new Promise<void>((resolve) => echo.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => echo.close(() => resolve())));
    const target = `127.0.0.1:${(echo.address() as AddressInfo).port}`;
    const connect = async (gate: InputGate) => {
      const proxy = new URL(gate.env.HTTPS_PROXY);
      return new Promise<{ status: number; echoed?: string }>((resolve, reject) => {
        http
          .request({ host: proxy.hostname, port: proxy.port, method: "CONNECT", path: target })
          .on("connect", (answer, socket) => {
            if (answer.statusCode !== 200) {
              socket.destroy();
              resolve({ status: answer.statusCode ?? 0 });
              return;
            }
            socket.once("data", (data) => {
              socket.destroy();
              resolve({ status: 200, echoed: data.toString("utf8") });
            });
            socket.write("opaque bytes");
          })
          .on("error", reject)
          .end();
      });
    };
    const { gate } = await setUp([], 5000);
    expect(await connect(gate)).toEqual({ status: 200, echoed: "opaque bytes" });
    expect(gate.otherConnections()).toEqual([{ target, refused: false }]);
    expect(gate.requests()).toEqual([]);

    const { gate: closed } = await setUp([], 5000, "refuse");
    expect(await connect(closed)).toEqual({ status: 403 });
    expect(closed.otherConnections()).toEqual([{ target, refused: true }]);
  });

  it("hands a client the proxy and the authority to trust, and removes the authority on close", async () => {
    const { gate } = await setUp([], 5000);
    expect(gate.env).toEqual({
      HTTPS_PROXY: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
      https_proxy: gate.env.HTTPS_PROXY,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
      NODE_EXTRA_CA_CERTS: expect.stringMatching(/authority\.pem$/),
    });
    expect(readFileSync(gate.env.NODE_EXTRA_CA_CERTS, "utf8")).toContain("BEGIN CERTIFICATE");
    await gate.close();
    cleanups.pop();
    expect(() => readFileSync(gate.env.NODE_EXTRA_CA_CERTS)).toThrow();
  });
});
