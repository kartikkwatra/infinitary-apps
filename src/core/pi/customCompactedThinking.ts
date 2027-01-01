import { isDeepStrictEqual } from "node:util";
import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Model,
} from "@earendil-works/pi-ai";
import type { AgentSession, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { isCustomApiProvider } from "@shared/customApi";
import { customBoundThinkingRefusal } from "./customApiStream";
import type { ModelRuntime } from "./types";

type Messages = AgentSession["messages"];
type Content = Extract<Messages[number], { role: "assistant" }>["content"];

/** Marks in a session's record where Claude refused the thinking before it (`resendingWithoutThinking`). */
export const THINKING_REFUSED_ENTRY = "thinking-refused";

/**
 * The context a custom Anthropic Messages connection sends once Claude can no
 * longer accept its earlier thinking: every assistant turn from before the
 * record's latest compaction or refusal (`THINKING_REFUSED_ENTRY`), whichever
 * is later, loses its thinking blocks, signed and redacted alike, and keeps
 * every other block (outside issues #1393 and #3133).
 *
 * Claude binds a thinking block's signature to everything before it: the
 * instructions, the tools and the earlier messages. Pi's summary replaces
 * those messages, and an update, a tool or a setting changes the rest, so the
 * API refuses each earlier block as "bound to a different conversation", and
 * every retry sends the same blocks. Pi's own guard, `block_binding:
 * drop_block`, needs an `anthropic-beta` header the connection never
 * forwards. Removing the thinking is Anthropic's other remedy, and needs no
 * beta. Thinking produced after that point is bound to the conversation as
 * sent here, so it stays.
 *
 * The record's order decides which turns follow the point, never the
 * stamps: Pi stamps a summary and each turn in whole milliseconds, and the
 * first turn after a summary often starts in the summary's own millisecond.
 * A turn counts as following only when it matches, block for block, an
 * assistant message the record holds after the point, so a turn the record
 * cannot place loses its thinking, the remedy Claude's refusal names. The
 * match is by value: Pi's extension runner hands the context over as a
 * structured clone.
 *
 * Budget thinking (Pi's `enabled` type, models without adaptive thinking) is
 * left alone: it requires the final assistant turn of a tool loop to start
 * with its thinking, which a compaction in the middle of a run keeps, and
 * those models' blocks carry no such binding.
 */
export function withoutStaleThinking(
  messages: Messages,
  model: Model<Api> | undefined,
  thinkingLevel: string | undefined,
  record: Pick<SessionManager, "getBranch">,
): Messages {
  if (model?.api !== "anthropic-messages" || budgetThinking(model, thinkingLevel)) return messages;
  const branch = record.getBranch();
  const point = branch.findLastIndex((entry) => entry.type === "compaction" || refusal(entry));
  if (point < 0 && !messages.some((message) => message.role === "compactionSummary"))
    return messages;
  const following = turnsOf(point < 0 ? [] : branch.slice(point + 1));
  return messages.map((message) =>
    message.role === "assistant" &&
    hasThinking(message) &&
    !following
      .get(message.timestamp)
      ?.some((content) => isDeepStrictEqual(content, message.content))
      ? withoutThinking(message)
      : message,
  );
}

function refusal(entry: SessionEntry): boolean {
  return entry.type === "custom" && entry.customType === THINKING_REFUSED_ENTRY;
}

/** The content of each assistant message among the entries, by stamp. */
function turnsOf(entries: readonly SessionEntry[]) {
  const turns = new Map<number, Content[]>();
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const { timestamp, content } = entry.message;
    turns.set(timestamp, [...(turns.get(timestamp) ?? []), content]);
  }
  return turns;
}

function hasThinking(message: AssistantMessage): boolean {
  return message.content.some((block) => block.type === "thinking");
}

/** The reply with every block but its thinking, signed and redacted alike. */
export function withoutThinking(message: AssistantMessage): AssistantMessage {
  return { ...message, content: message.content.filter((block) => block.type !== "thinking") };
}

/**
 * A runtime that answers Claude's refusal of a custom connection's earlier
 * thinking by sending that request once more without any, and marks the point
 * in the session's record, so every later request, a reopened session's
 * included, leaves the same thinking out (`withoutStaleThinking`). Without
 * it the record keeps the refused thinking and no later request can pass
 * (outside issue #3133). A second refusal is the turn's own failure.
 *
 * The mark is written before the request goes again, so the reply it gets
 * stands after the mark and keeps its thinking. A custom connection publishes
 * nothing of a reply before it is whole (`customApiStream`), so a refusal is
 * its stream's only event and nothing was shown that the second reply repeats.
 */
export function resendingWithoutThinking(
  runtime: ModelRuntime,
  record: Pick<SessionManager, "appendCustomEntry">,
): ModelRuntime {
  const stream: ModelRuntime["streamSimple"] = (model, context, options) => {
    const first = runtime.streamSimple(model, context, options);
    if (
      model.api !== "anthropic-messages" ||
      !isCustomApiProvider(model.provider) ||
      budgetThinking(model, options?.reasoning) ||
      !context.messages.some((message) => message.role === "assistant" && hasThinking(message))
    )
      return first;
    const answer = createAssistantMessageEventStream();
    const run = async () => {
      for await (const event of first) {
        if (
          event.type !== "error" ||
          !customBoundThinkingRefusal(event.error) ||
          options?.signal?.aborted
        ) {
          answer.push(event);
          continue;
        }
        try {
          record.appendCustomEntry(THINKING_REFUSED_ENTRY);
        } catch (error) {
          // The request still goes again; the next refusal tries to save the mark once more.
          console.error("[session] could not save where thinking was refused", error);
        }
        const messages = context.messages.map((message) =>
          message.role === "assistant" ? withoutThinking(message) : message,
        );
        for await (const again of runtime.streamSimple(model, { ...context, messages }, options))
          answer.push(again);
      }
      answer.end();
    };
    void run();
    return answer;
  };
  return new Proxy(runtime, {
    get(target, property) {
      if (property === "streamSimple") return stream;
      if (property === "completeSimple")
        return (...args: Parameters<typeof stream>) => stream(...args).result();
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Pi's Messages writer sends `thinking: {type: "enabled", budget_tokens}` exactly then. */
function budgetThinking(model: Model<Api>, thinkingLevel: string | undefined): boolean {
  const compat = model.compat as { forceAdaptiveThinking?: boolean } | undefined;
  return (
    model.reasoning === true &&
    thinkingLevel !== undefined &&
    thinkingLevel !== "off" &&
    compat?.forceAdaptiveThinking !== true
  );
}
