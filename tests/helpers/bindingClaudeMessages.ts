import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  beginAnthropicStream,
  finishAnthropicStream,
  writeAnthropicError,
  writeAnthropicEvent,
  writeAnthropicText,
  writeAnthropicToolUse,
} from "./anthropicDialect";

/**
 * An Anthropic Messages server that runs Claude's prefix check on thinking
 * (outside issues #1393 and #3133): it signs each thinking block it sends for
 * the instructions, the tools and every message of the request that asked for
 * it, and refuses a later request whose thinking block follows anything else,
 * in the API's own words ("Fix a thinking block bound to a different
 * conversation", Claude's docs). Cache markers are left out, as Claude leaves
 * them out. Adaptive thinking alone is checked: budget thinking, the models
 * without preserved thinking, carries no binding.
 *
 * A request whose tool list holds the check's `firstmate_echo` is answered as
 * Check model expects, one that offers `tool` is a turn, and any other is a
 * compaction summary. A turn asks `tool` for parts 1 to `calls`, one a
 * request, then answers in words.
 */
export type BindingMessagesOptions = {
  tool: string;
  calls: number;
};

export type BindingThinking = {
  /** The block's path, as the refusal names it. */
  at: string;
  /** The request that issued it, or none for a signature this server never sent. */
  issuedBy?: number;
  bound: boolean;
};

export type BindingRequest = {
  n: number;
  kind: "check" | "summary" | "turn";
  status: number;
  body: Record<string, unknown>;
  thinking: BindingThinking[];
};

export type BindingMessagesServer = {
  baseUrl: string;
  requests: BindingRequest[];
  close: () => Promise<void>;
};

/** How Pi opens the user message that carries its compaction summary. */
const SUMMARY_OPENING = "The conversation history before this point was compacted";

export const boundRefusal = (at: string) =>
  `${at}: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation. Remove the block, or set \`thinking.block_binding.prefix_mismatch_behavior\` to "drop_block".`;

function withoutCacheMarkers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCacheMarkers);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "cache_control")
      .map(([key, inner]) => [key, withoutCacheMarkers(inner)]),
  );
}

const blocks = (content: unknown) =>
  typeof content === "string" ? [{ type: "text", text: content }] : withoutCacheMarkers(content);

/** What Claude binds a thinking block to: the instructions, the tools and the messages before `end`. */
function conversation(body: Record<string, unknown>, end?: number): string {
  const messages = (body.messages ?? []) as Record<string, unknown>[];
  const before = {
    system: blocks(body.system ?? []),
    tools: withoutCacheMarkers(body.tools ?? []),
    messages: messages
      .slice(0, end)
      .map(({ role, content }) => ({ role, content: blocks(content) })),
  };
  return createHash("sha256").update(JSON.stringify(before)).digest("hex");
}

export async function startBindingMessages(
  options: BindingMessagesOptions,
): Promise<BindingMessagesServer> {
  const secret = randomBytes(16);
  const requests: BindingRequest[] = [];
  const issued = new Map<string, number>();
  let n = 0;
  const sign = (before: string, thought: string) =>
    `sig-${createHmac("sha256", secret).update(`${before}\n${thought}`).digest("base64url")}`;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
    const id = ++n;
    const messages = (body.messages ?? []) as Record<string, unknown>[];
    const tools = ((body.tools ?? []) as { name?: string }[]).map((tool) => tool.name);
    const kind = tools.includes("firstmate_echo")
      ? "check"
      : tools.includes(options.tool)
        ? "turn"
        : "summary";
    const mode = (body.thinking as { type?: string } | undefined)?.type;
    const request: BindingRequest = { n: id, kind, status: 200, body, thinking: [] };
    requests.push(request);
    for (const [i, message] of messages.entries()) {
      if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
      for (const [j, part] of (message.content as Record<string, unknown>[]).entries()) {
        if (part.type !== "thinking") continue;
        const signature = String(part.signature ?? "");
        const issuedBy = issued.get(signature);
        request.thinking.push({
          at: `messages.${i}.content.${j}`,
          ...(issuedBy !== undefined ? { issuedBy } : {}),
          bound: signature === sign(conversation(body, i), String(part.thinking ?? "")),
        });
      }
    }
    const unbound = request.thinking.find((block) => !block.bound);
    if (mode !== "enabled" && unbound) {
      request.status = 400;
      writeAnthropicError(res, 400, {
        type: "invalid_request_error",
        message: boundRefusal(unbound.at),
      });
      return;
    }
    beginAnthropicStream(res, Math.ceil(Buffer.byteLength(raw) / 4), id);
    let index = 0;
    if (mode !== undefined && mode !== "disabled") {
      const thought = `Thought ${id}: read the next part.`;
      const signature = sign(conversation(body), thought);
      issued.set(signature, id);
      writeAnthropicEvent(res, "content_block_start", {
        type: "content_block_start",
        index,
        content_block: { type: "thinking", thinking: "", signature: "" },
      });
      writeAnthropicEvent(res, "content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "thinking_delta", thinking: thought },
      });
      writeAnthropicEvent(res, "content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "signature_delta", signature },
      });
      writeAnthropicEvent(res, "content_block_stop", { type: "content_block_stop", index });
      index++;
    }
    const transcript = JSON.stringify(messages);
    if (kind === "check") {
      if (transcript.includes('"tool_result"')) {
        writeAnthropicText(
          res,
          index,
          transcript.includes('"type":"image"') ? "47" : "FIRSTMATE_CUSTOM_API_OK",
        );
        finishAnthropicStream(res, "end_turn", 8);
        return;
      }
      writeAnthropicToolUse(res, index, {
        id: `toolu_${id}`,
        name: "firstmate_echo",
        args: { text: "FIRSTMATE_CUSTOM_API_OK" },
      });
      finishAnthropicStream(res, "tool_use", 8);
      return;
    }
    if (kind === "summary") {
      writeAnthropicText(res, index, "## Goal\nRead every part.\n\n## Progress\nSome parts read.");
      finishAnthropicStream(res, "end_turn", 40);
      return;
    }
    // The part to read next follows the last one asked since the person's
    // prompt. A compaction summary is no prompt: the turns it kept still hold
    // the last call, so the count goes on across it.
    const prompt = messages.findLastIndex((message) => {
      const parts =
        typeof message.content === "string"
          ? [{ type: "text", text: message.content }]
          : (message.content as { type?: string; text?: string }[]);
      return (
        message.role === "user" &&
        !parts.some((part) => part.type === "tool_result") &&
        !parts.some((part) => part.text?.startsWith(SUMMARY_OPENING))
      );
    });
    const asked = messages
      .slice(prompt + 1)
      .flatMap((message) =>
        Array.isArray(message.content)
          ? (message.content as { type?: string; input?: { part?: number } }[])
          : [],
      )
      .filter((part) => part.type === "tool_use");
    const last = asked.at(-1)?.input?.part ?? 0;
    if (last < options.calls) {
      writeAnthropicToolUse(res, index, {
        id: `toolu_${id}`,
        name: options.tool,
        args: { part: last + 1 },
      });
      finishAnthropicStream(res, "tool_use", 30);
      return;
    }
    writeAnthropicText(res, index, "Every part is read.");
    finishAnthropicStream(res, "end_turn", 10);
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
