import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

/**
 * OpenRouter's refusals and its key read, as its documentation writes them
 * (openrouter.ai/docs: "Errors", "Limits", "Get current API key"), in front of
 * a stand-in that answers everything else. A test says what the key's limits
 * are; nothing here reaches openrouter.ai.
 */

export type OpenRouterAnswer = {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
};

/** A Chat Completions refusal: the reason rides `error.metadata`. */
export function chatRefusal(
  status: number,
  message: string,
  metadata?: Record<string, unknown>,
  headers?: Record<string, string>,
): OpenRouterAnswer {
  return {
    status,
    body: { error: { code: status, message, ...(metadata ? { metadata } : {}) } },
    ...(headers ? { headers } : {}),
  };
}

/** A Messages refusal, which names no `limit_source`. */
export function messagesRefusal(
  status: number,
  type: string,
  error_type: string,
  message: string,
): OpenRouterAnswer {
  return {
    status,
    body: { type: "error", error: { type, message, error_type }, request_id: null },
  };
}

export type KeyBudget = {
  scope: string;
  limit_usd: number;
  spend_usd: number;
  resets_at: string | null;
};

/** The key read's answer: the key's own limit, and every enforced budget it runs under. */
export function keyAnswer(
  own: { limit: number | null; remaining: number | null },
  budgets: KeyBudget[] = [],
): OpenRouterAnswer {
  return {
    status: 200,
    body: {
      data: {
        label: "sk-or-v1-000...000",
        limit: own.limit,
        limit_remaining: own.remaining,
        limit_reset: budgets.some((row) => row.scope === "key_limit" && row.resets_at)
          ? "daily"
          : null,
        usage: 0,
        is_free_tier: false,
        budgets: budgets.map((row) => ({
          ...row,
          remaining_usd: row.limit_usd - row.spend_usd,
          reset_interval: row.resets_at ? "daily" : null,
        })),
      },
    },
  };
}

export type OpenRouterStandIn = {
  port: number;
  /** What each model request is refused with; undefined lets it through. */
  refusal: OpenRouterAnswer | undefined;
  /** What the key read answers. */
  key: OpenRouterAnswer;
  /** Whether a request is held to the key's limits; every model request unless a test says fewer. */
  bills: (body: string) => boolean;
  /** Model requests it was asked for, refused or not. */
  asked: { path: string; refused: boolean; body: string; at: number }[];
  keyReads: number;
  close(): Promise<void>;
};

export async function startOpenRouterStandIn(upstreamPort: number): Promise<OpenRouterStandIn> {
  const answer = (res: ServerResponse, given: OpenRouterAnswer): void => {
    res.writeHead(given.status, { "content-type": "application/json", ...given.headers });
    res.end(JSON.stringify(given.body));
  };
  const forward = (req: IncomingMessage, raw: Buffer, res: ServerResponse): void => {
    const out = httpRequest(
      {
        host: "127.0.0.1",
        port: upstreamPort,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: `127.0.0.1:${upstreamPort}` },
      },
      (upstream) => {
        res.writeHead(upstream.statusCode ?? 502, upstream.headers);
        upstream.pipe(res);
      },
    );
    out.on("error", () => res.destroy());
    res.on("close", () => out.destroy());
    out.end(raw);
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (req.method === "GET" && path.endsWith("/key")) {
        stand.keyReads += 1;
        return answer(res, stand.key);
      }
      const raw = Buffer.concat(chunks);
      if (req.method !== "POST" || !/\/(?:chat\/completions|messages|systemone)$/.test(path))
        return forward(req, raw, res);
      const body = raw.toString("utf8");
      const refusal = stand.bills(body) ? stand.refusal : undefined;
      stand.asked.push({ path, refused: refusal !== undefined, body, at: Date.now() });
      if (refusal) answer(res, refusal);
      else forward(req, raw, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const stand: OpenRouterStandIn = {
    port: (server.address() as AddressInfo).port,
    refusal: undefined,
    key: keyAnswer({ limit: null, remaining: null }),
    bills: () => true,
    asked: [],
    keyReads: 0,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return stand;
}
