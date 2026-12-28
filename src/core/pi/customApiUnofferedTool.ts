import { type AssistantMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { CustomApiError } from "./customApiPolicy";
import type { CustomGeneration } from "./customApiProtocol";

/**
 * How many replies in a row may call a tool the request did not offer before
 * the turn fails. Pi answers each such call "not found" and asks again at
 * once, so a server that never corrects itself would loop without end.
 */
export const UNOFFERED_TOOL_REPLIES_MAX = 3;

/** The turn ended at the bound; its words carry nothing from the reply. */
class UnofferedToolError extends CustomApiError {
  constructor() {
    super("incompatible");
    // i18n-exempt: a failed turn's raw words, as every other custom connection failure records them (customApiPolicy.ts)
    this.message =
      "The model kept calling tools it was not offered, after being told each time. Review the connection or choose another model.";
  }
}

type Messages = CustomGeneration["context"]["messages"];

/** Whether a reply calls a tool that the messages before it did not offer. */
function callsUnoffered(reply: AssistantMessage, before: Messages): boolean {
  const offered = new Set(getCurrentTools(before).map((tool) => tool.name));
  return reply.content.some((block) => block.type === "toolCall" && !offered.has(block.name));
}

/**
 * Lets a call to a tool that was not offered through, so the session answers
 * it to the model and the turn goes on, until the replies just before this one
 * did the same `UNOFFERED_TOOL_REPLIES_MAX` times in a row.
 *
 * The count is read from the conversation, so it holds across a retry and a
 * reopened session: a refused reply never joins the conversation, and the
 * next try gets one more reply rather than a fresh allowance. Another model's
 * replies do not count against the one the person moved to.
 */
export function assertUnofferedToolBound(message: AssistantMessage, input: CustomGeneration): void {
  const { messages } = input.context;
  if (!callsUnoffered(message, messages)) return;
  // A request with no tools, such as a summary, has no loop to answer the call.
  if (getCurrentTools(messages).length === 0) throw new CustomApiError("incompatible");
  let earlier = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const reply = messages[index];
    if (reply?.role !== "assistant" || ["error", "aborted"].includes(reply.stopReason)) continue;
    if (reply.model !== input.model || !callsUnoffered(reply, messages.slice(0, index))) return;
    if (++earlier === UNOFFERED_TOOL_REPLIES_MAX) throw new UnofferedToolError();
  }
}
