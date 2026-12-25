import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import net, { type Socket } from "node:net";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { hostEnv } from "../../src/core/hostEnv.ts";
import {
  type AdmissionTotals,
  INPUT_WINDOWS,
  InputAdmission,
  type InputUsage,
  inputBound,
  type RefusalReason,
  readAnswer,
  type Settlement,
} from "./inputAdmission.ts";

/**
 * The evaluation's input gate (docs/account-evaluation.md, "The input gate"): a company proxy on
 * this computer that a Claude client reaches through `HTTPS_PROXY`, trusting the gate's own
 * disposable certificate authority through `NODE_EXTRA_CA_CERTS`. The client keeps its
 * first-party address, so it sends what it sends a person's own sign-in; the gate opens only
 * connections to the Claude API, decides every Messages request before it leaves
 * (`InputAdmission`), forwards the client's bytes unchanged and reads what each answer reports.
 * It keeps no header, credential or body: each request's record is its method, path, model,
 * sizes and readings.
 */

const API_HOST = "api.anthropic.com";
const API_TARGET = `${API_HOST}:443`;
const HOP_HEADERS = new Set([
  "connection",
  "proxy-connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "proxy-authenticate",
  "host",
]);
const LOOPBACK = "localhost,127.0.0.1,::1";

export type InputGateOptions = {
  /** Input tokens, fresh plus cache read plus cache write, the run may read. */
  ceiling: number;
  maxRequests?: number;
  /** A scratch folder; the gate's certificate authority lives in a folder of its own inside, removed on close. */
  scratch: string;
  /** Where admitted requests go: the Claude API, unless a test names a stand-in. */
  upstream?: string;
  windows?: Readonly<Record<string, number>>;
  /** What happens to a connection to any other host: passed through unread (the default), or refused. */
  otherHosts?: "tunnel" | "refuse";
  /** Called once, at the first refusal, so a harness can end the run there. */
  onRefusal?: (request: GateRequest) => void;
};

export type GateRequest = {
  n: number;
  method: string;
  /** The path without its query, which can carry ids. */
  path: string;
  /** `metered`: a Messages request the gate admitted; `refused`: one it kept back; `passed`: anything else. */
  kind: "metered" | "refused" | "passed";
  model?: string;
  bytes: number;
  bound?: number;
  reason?: RefusalReason;
  status?: number;
  settled?: Settlement["kind"];
  /** What the request added to the run's input: its reading, its bound when unread, or nothing. */
  counted?: number;
  usage?: InputUsage;
  messageId?: string;
  startedAt?: number;
  endedAt?: number;
  meter?: NonNullable<ReturnType<typeof readAnswer>["meter"]>;
};

export type InputGate = {
  /** The environment a client needs to go through the gate; it replaces any proxy the person set. */
  env: Readonly<{
    HTTPS_PROXY: string;
    https_proxy: string;
    NO_PROXY: string;
    no_proxy: string;
    NODE_EXTRA_CA_CERTS: string;
  }>;
  totals(): AdmissionTotals;
  requests(): readonly GateRequest[];
  /** Hosts other than the API a client connected to through the gate, and whether each was refused. */
  otherConnections(): readonly { target: string; refused: boolean }[];
  /** Settles at the first refusal. */
  refused: Promise<GateRequest>;
  close(): Promise<void>;
};

export async function startInputGate(options: InputGateOptions): Promise<InputGate> {
  const admission = new InputAdmission(options.ceiling);
  const windows = options.windows ?? INPUT_WINDOWS;
  const upstream = new URL(options.upstream ?? `https://${API_HOST}`);
  const upstreamClient = upstream.protocol === "https:" ? https : http;
  const agent = new upstreamClient.Agent({ keepAlive: true });
  const folder = mkdtempSync(join(options.scratch, "input-gate-"));
  const authority = makeAuthority(folder);
  const requests: GateRequest[] = [];
  const others: { target: string; refused: boolean }[] = [];
  const sockets = new Set<Socket>();
  let onRefused!: (request: GateRequest) => void;
  const refused = new Promise<GateRequest>((resolve) => {
    onRefused = resolve;
  });
  let firstRefusal = true;
  let admittedRequests = 0;

  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };

  const api = https.createServer({ key: authority.key, cert: authority.cert, ALPNProtocols: ["http/1.1"] }, (request, response) => {
    void serve(request, response);
  });

  async function serve(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const method = request.method ?? "GET";
    const path = new URL(request.url ?? "/", `https://${API_HOST}`).pathname;
    const record: GateRequest = { n: requests.length + 1, method, path, kind: "passed", bytes: body.length };
    requests.push(record);
    if (method !== "POST" || !path.startsWith("/v1/messages") || path === "/v1/messages/count_tokens") {
      forward(request, body, response, record, undefined);
      return;
    }
    let parsed: unknown;
    if (path === "/v1/messages") {
      try {
        parsed = JSON.parse(decode(body, request.headers["content-encoding"]).toString("utf8"));
      } catch {
        parsed = undefined;
      }
    }
    if (isRecord(parsed) && typeof parsed.model === "string") record.model = parsed.model;
    const admitted = admission.admit(
      admittedRequests >= (options.maxRequests ?? Infinity) ? { refused: "request-ceiling" } :
        path === "/v1/messages" ? inputBound(parsed, windows) : { refused: "unmetered-endpoint" },
    );
    if (!admitted.admitted) {
      record.kind = "refused";
      record.reason = admitted.reason;
      record.status = 400;
      const message = `The evaluation's input gate kept this request back (${admitted.reason}); the run's input ceiling is ${options.ceiling} tokens.`;
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }));
      if (firstRefusal) {
        firstRefusal = false;
        onRefused(record);
        options.onRefusal?.(record);
      }
      return;
    }
    admittedRequests++;
    record.kind = "metered";
    record.startedAt = Date.now();
    record.bound = admitted.bound;
    const stream = isRecord(parsed) && parsed.stream === true;
    forward(request, body, response, record, (answer, status, headers, complete) => {
      const read = readAnswerSafely(answer, headers, stream || String(headers["content-type"]).includes("text/event-stream"));
      let settlement: Settlement = { kind: "unread" };
      if (read.usage) settlement = { kind: "usage", usage: read.usage };
      else if (complete && status >= 400 && isErrorBody(answer, headers)) settlement = { kind: "upstream-error" };
      record.settled = settlement.kind;
      if (read.usage) record.usage = read.usage;
      if (read.messageId) record.messageId = read.messageId;
      if (read.meter) record.meter = read.meter;
      record.endedAt = Date.now();
      record.counted = admission.settle(admitted.id, settlement);
    });
  }

  /**
   * Sends the client's request on with its own headers and body bytes, and its answer back as it
   * arrives. `settle` gets the answer's bytes once it ends, or once either side drops it.
   */
  function forward(
    request: IncomingMessage,
    body: Buffer,
    response: ServerResponse,
    record: GateRequest,
    settle: ((answer: Buffer, status: number, headers: IncomingHttpHeaders, complete: boolean) => void) | undefined,
  ) {
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined && !HOP_HEADERS.has(name)) headers[name] = value;
    }
    headers.host = upstream.host;
    if (body.length > 0 || request.headers["content-length"] !== undefined) {
      headers["content-length"] = String(body.length);
    }
    const target = new URL(request.url ?? "/", upstream);
    const answer: Buffer[] = [];
    let status = 0;
    let answerHeaders: IncomingHttpHeaders = {};
    let settled = false;
    const finish = (complete: boolean) => {
      if (settled) return;
      settled = true;
      settle?.(Buffer.concat(answer), status, answerHeaders, complete);
    };
    const outgoing = upstreamClient.request(target, { method: request.method, headers, agent }, (incoming) => {
      status = incoming.statusCode ?? 502;
      answerHeaders = incoming.headers;
      record.status = status;
      const back: Record<string, string | string[]> = {};
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined && !HOP_HEADERS.has(name)) back[name] = value;
      }
      response.writeHead(status, back);
      incoming.on("data", (chunk: Buffer) => {
        if (settle) answer.push(chunk);
        response.write(chunk);
      });
      incoming.on("end", () => {
        response.end();
        finish(true);
      });
      incoming.on("aborted", () => finish(false));
      incoming.on("error", () => {
        finish(false);
        response.destroy();
      });
    });
    outgoing.on("error", () => {
      finish(false);
      if (!response.headersSent) {
        record.status = 502;
        response.writeHead(502, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "The input gate could not reach the API." } }));
      } else {
        response.destroy();
      }
    });
    response.on("close", () => {
      if (!response.writableFinished) {
        outgoing.destroy();
        finish(false);
      }
    });
    outgoing.end(body);
  }

  const proxy = http.createServer((_request, response) => {
    response.writeHead(405, { "content-type": "text/plain" });
    response.end("The input gate carries only HTTPS connections.\n");
  });
  proxy.on("connection", track);
  proxy.on("connect", (request: IncomingMessage, socket: Socket, head: Buffer) => {
    const target = request.url ?? "";
    if (target === API_TARGET) {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) socket.unshift(head);
      api.emit("connection", socket);
      return;
    }
    const refuse = options.otherHosts === "refuse";
    others.push({ target, refused: refuse });
    const [host, port] = splitTarget(target);
    if (refuse || !host || !port) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const tunnel = net.connect(port, host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) tunnel.write(head);
      tunnel.pipe(socket);
      socket.pipe(tunnel);
    });
    track(tunnel);
    tunnel.on("error", () => socket.destroy());
    socket.on("close", () => tunnel.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", () => resolve());
  });
  const address = proxy.address();
  if (address === null || typeof address === "string") throw new Error("the input gate has no port");
  const proxyUrl = `http://127.0.0.1:${address.port}`;

  return {
    env: {
      HTTPS_PROXY: proxyUrl,
      https_proxy: proxyUrl,
      NO_PROXY: LOOPBACK,
      no_proxy: LOOPBACK,
      NODE_EXTRA_CA_CERTS: authority.certPath,
    },
    totals: () => admission.totals(),
    requests: () => requests,
    otherConnections: () => others,
    refused,
    close: async () => {
      const closed = new Promise<void>((resolve) => proxy.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      agent.destroy();
      await closed;
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

/**
 * A certificate authority made for this gate alone and a certificate it signs for the API's
 * host. Only a client handed `NODE_EXTRA_CA_CERTS` trusts it, and the folder holding its key goes
 * when the gate closes.
 */
function makeAuthority(folder: string): { key: string; cert: string; certPath: string } {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const run = (args: string[]) => execFileSync("openssl", args, { cwd: folder, env: hostEnv({ HOME: folder }), stdio: "pipe" });
  // The key identifiers are named: OpenSSL 4 and LibreSSL add none of their own, and a verifier
  // then cannot tie the host's certificate to this authority by key.
  writeFileSync(
    join(folder, "authority.cnf"),
    "[req]\ndistinguished_name=dn\nx509_extensions=ca\nprompt=no\n[dn]\nCN=Infinitary evaluation input gate\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n",
    { mode: 0o600 },
  );
  writeFileSync(
    join(folder, "host.ext"),
    `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:${API_HOST}\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n`,
    { mode: 0o600 },
  );
  run(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "authority.key", "-out", "authority.pem", "-days", "7", "-config", "authority.cnf"]);
  run(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", "host.key", "-out", "host.csr", "-subj", `/CN=${API_HOST}`]);
  run(["x509", "-req", "-in", "host.csr", "-CA", "authority.pem", "-CAkey", "authority.key", "-set_serial", "2", "-days", "7", "-out", "host.pem", "-extfile", "host.ext"]);
  chmodSync(join(folder, "authority.key"), 0o600);
  chmodSync(join(folder, "host.key"), 0o600);
  return {
    key: readFileSync(join(folder, "host.key"), "utf8"),
    cert: readFileSync(join(folder, "host.pem"), "utf8"),
    certPath: join(folder, "authority.pem"),
  };
}

function decode(body: Buffer, encoding: string | string[] | undefined): Buffer {
  const name = String(encoding ?? "").trim().toLowerCase();
  if (name === "" || name === "identity") return body;
  if (name === "gzip" || name === "x-gzip") return gunzipSync(body);
  if (name === "br") return brotliDecompressSync(body);
  if (name === "deflate") return inflateSync(body);
  throw new Error(`unreadable content encoding ${name}`);
}

function readAnswerSafely(answer: Buffer, headers: IncomingHttpHeaders, stream: boolean): ReturnType<typeof readAnswer> {
  try {
    return readAnswer(decode(answer, headers["content-encoding"]).toString("utf8"), stream, true);
  } catch {
    return {};
  }
}

function isErrorBody(answer: Buffer, headers: IncomingHttpHeaders): boolean {
  try {
    const body: unknown = JSON.parse(decode(answer, headers["content-encoding"]).toString("utf8"));
    return isRecord(body) && body.type === "error";
  } catch {
    return false;
  }
}

function splitTarget(target: string): [string, number] | [undefined, undefined] {
  const match = /^\[?([^\]]+?)\]?:(\d+)$/.exec(target);
  const [, host, port] = match ?? [];
  if (host === undefined || port === undefined) return [undefined, undefined];
  return [host, Number(port)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
