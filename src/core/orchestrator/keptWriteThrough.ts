import type { ReviewVerdict } from "@shared/actionGate";
import type { ApprovalMode } from "@shared/approvalMode";
import type { ApiRoute } from "../forge";
import type { TaskService } from "../tasks/taskService";
import type { AnswersField, ApiCover, KeepReason } from "../yeses/outsideYeses";
import { coversRefusal } from "./cardYeses";
import type { WriteAskSent } from "./githubGateway";
import { noReasonWords, STANDING_NOT_OFFERED } from "./keptWriteYes";

/**
 * Where a write the task keeps becomes a request to a connection's write
 * action (the one consent model's part 3; docs/forge.md, "A write that
 * asks"): the integrations service, which is built after the gateway and
 * handed to it (`GithubGatewayService.handKeptWritesTo`).
 */
export type KeptWriteHand = {
  /**
   * The connection whose calls go through `signIn` (`forgeSignInKey`), by
   * its reference, when this task's kept writes ask through it: none where
   * no connection serves that sign-in, or the task runs on a computer whose
   * build keeps today's ask (docs/contract.md).
   */
  connection: (taskId: string, signIn: string) => string | undefined;
  /**
   * Call that connection's write action for the task, as its integrations
   * command would, with what github_write already found on it (`HandedWrite`).
   */
  ask: (
    taskId: string,
    connection: string,
    input: WriteCall,
    reason: string,
    standing?: string,
    handed?: HandedWrite,
  ) => Promise<{ text: string; refused?: string; asking?: boolean }>;
  /**
   * The crew's mode on the computer the task runs on, and the action gate's
   * reviewer for its write, which the one check reads before a yes in
   * words lets a kept write go (`coverReviewed`).
   */
  mode: (taskId: string) => ApprovalMode;
  review: (taskId: string, call: { tool: string; input: string }) => Promise<ReviewVerdict>;
  /** Record a write sent on a yes in words on the audit stream, as that connection's write. */
  sentOnWords?: (
    taskId: string,
    connection: string,
    input: WriteCall,
    outcome: "ran" | "refused" | "unknown",
  ) => void;
};

/**
 * What the one check already found on a write github_write hands on: the
 * reviewer's answer, so the reviewer is not asked again, and that it asks
 * only because the task was told to change nothing, which its card says.
 */
export type HandedWrite = { review?: ReviewVerdict } & AnswersField;

/** The write action's input: one JSON request. */
export type WriteCall = { method: string; path: string; body?: string };

function writeCall(route: ApiRoute, body: string | undefined): WriteCall {
  return { method: route.method, path: route.path, ...(body !== undefined ? { body } : {}) };
}

/**
 * A kept write as a request to its sign-in's connection write action
 * (`cover`'s `through`): the integrations service answers it with that
 * action's typed yeses and, where none covers it, the connection's approval
 * card with the crewmate's reason, so a held write gets the same answer
 * from either tool. Standing words ride only a write a yes in words could
 * pass, on a task whose project would keep them as its direction.
 */
export async function askThrough(
  hand: KeptWriteHand,
  tasks: Pick<TaskService, "get">,
  taskId: string,
  route: ApiRoute,
  covered: Extract<ApiCover, { asks: true }> & { through?: string },
  call: { body?: string; reason?: string; standing?: string },
): Promise<string> {
  const keep: KeepReason = covered.keep;
  const reason = call.reason?.trim();
  if (covered.through === undefined || !reason) return noReasonWords(keep.why);
  const offered = call.standing;
  const standing = offered && keep.soft && tasks.get(taskId)?.repoId ? offered : undefined;
  const unkept = standing === undefined ? undefined : coversRefusal(standing);
  // i18n-exempt: served to the crewmate as a tool answer
  if (unkept) return `Refused: ${unkept} Nothing was kept or sent.`;
  const answer = await hand.ask(
    taskId,
    covered.through,
    writeCall(route, call.body),
    reason,
    standing,
    {
      ...("review" in covered && covered.review ? { review: covered.review } : {}),
      ...(covered.onlyAnswers ? { onlyAnswers: true as const } : {}),
    },
  );
  const lines = [answer.text];
  // i18n-exempt: served to the crewmate as a tool answer
  if (answer.asking) lines.push(`It asked because ${keep.why}.`);
  if (offered && !standing) lines.push(STANDING_NOT_OFFERED);
  return lines.join("\n");
}

/**
 * A write sent once on a yes in words, on the audit stream as its
 * connection's write with the approval `words` (docs/audit-stream.md), the
 * way a call a typed yes let run names its source.
 */
export function auditSentOnWords(
  hand: KeptWriteHand | undefined,
  taskId: string,
  signIn: string,
  route: ApiRoute,
  call: { body?: string },
  sent: WriteAskSent,
): void {
  if (!hand?.sentOnWords || !sent.ask) return;
  const connection = hand.connection(taskId, signIn);
  if (connection === undefined) return;
  const outcome =
    sent.outcome.kind === "unknown" ? "unknown" : sent.ok ? "ran" : ("refused" as const);
  hand.sentOnWords(taskId, connection, writeCall(route, call.body), outcome);
}
