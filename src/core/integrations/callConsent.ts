import type { ReviewVerdict } from "@shared/actionGate";
import { type AllowWhy, dayStart } from "@shared/allowMenu";
import type { ApprovalMode } from "@shared/approvalMode";
import { type IntegrationYeses, lastingYes, scopeOf } from "../yeses/integrationYeses";
import {
  type ActionCover,
  type ActionWrite,
  type AnswersField,
  cover,
  type ModeKeep,
  type OutsideCaller,
  onlyAnswers,
  shapeFacts,
} from "../yeses/outsideYeses";
import type { IntegrationActionSpec, IntegrationAnswer, IntegrationCaller } from "./binding";
import { INTEGRATIONS_COMMAND } from "./commandWords";
import type { IntegrationRow as Row } from "./connectionNames";
import type { AskedCall } from "./keptAsks";
import { placeAsks } from "./placeAsks";
import type { IntegrationsServiceOptions } from "./serviceTypes";
import { whyActionAsks } from "./whyAsks";

/**
 * The facts the one consent check (`cover`, src/core/yeses/outsideYeses.ts)
 * reads of an integration call: who calls, under which crew's mode, the
 * connection and action, and the yeses kept for it, each read only when the
 * check's order reaches it. The integrations service gathers them here and
 * acts on the check's answer.
 */
export class CallConsent {
  constructor(
    private readonly yeses: IntegrationYeses,
    private readonly options: Pick<
      IntegrationsServiceOptions,
      "store" | "crew" | "readers" | "asks" | "shapeOf" | "now"
    >,
  ) {}

  /** The caller is an unsafe data reader's task (docs/agents-reach.md, "An unsafe data reader"). */
  isReader(caller: IntegrationCaller): boolean {
    return caller.kind === "task" && this.options.readers?.is(caller.taskId) === true;
  }

  /** The caller is a task told to change nothing, whose changes and sends no lasting yes covers. */
  onlyAnswers(caller: IntegrationCaller): boolean {
    return onlyAnswers(this.outside(caller));
  }

  /**
   * What an ask's card offers past Only this time: the scope, always for a
   * crewmate and for the first mate or a panel where Always allow keeps a
   * place or none, and what Always allow saves (INF-7339 piece 2). A task
   * told to change nothing is offered no lasting yes, which would not cover it.
   */
  offered(caller: IntegrationCaller, spec: IntegrationActionSpec, input: unknown, words?: string) {
    const own = scopeOf(spec, input);
    const scope = words === undefined ? own : { ...own, words };
    const always =
      spec.effect !== "reads" && this.onlyAnswers(caller)
        ? ("none" as const)
        : lastingYes(spec, scope);
    return {
      ...(caller.kind === "task" || always ? { scope } : {}),
      ...(always ? { always } : {}),
    };
  }

  /** A crewmate's asked call with why it asks; a reader's own card says why it always does. */
  withWhy<Call extends Pick<AskedCall, "caller" | "connection" | "spec" | "input">>(
    asked: Call,
    decided: { mode?: ModeKeep; onlyAnswers?: boolean },
  ): Call & { why?: AllowWhy } {
    const { caller, connection, spec, input } = asked;
    if (caller.kind !== "task" || this.isReader(caller)) return asked;
    const now = (this.options.now ?? Date.now)();
    const { place } = scopeOf(spec, input);
    return {
      ...asked,
      why: whyActionAsks({
        connection,
        action: spec.name,
        ...(place ? { place } : {}),
        ...decided,
        allowances: this.yeses.taskYesesNow(caller.taskId, connection, spec),
        past: this.options.asks?.past?.(caller.taskId, dayStart(now)),
        now,
      }),
    };
  }

  /** The crew's mode on the computer a task runs on; the first mate and a panel work under none. */
  mode(taskId: string): ApprovalMode {
    return this.options.crew?.mode(taskId) ?? "full";
  }

  /** The action gate's reviewer on one of a task's writes; with no reviewer here it gives no answer. */
  review(taskId: string, call: { tool: string; input: string }): Promise<ReviewVerdict> {
    return this.options.crew?.review(taskId, call) ?? Promise.resolve("failed");
  }

  /** The caller as the one check reads it. */
  outside(caller: IntegrationCaller): OutsideCaller {
    return caller.kind === "task"
      ? {
          kind: "task",
          taskId: caller.taskId,
          reader: this.isReader(caller),
          mode: this.mode(caller.taskId),
          ...shapeFacts(this.options.shapeOf?.(caller.taskId)),
        }
      : { kind: caller.kind };
  }

  /** This connection's action as the one check reads it. */
  write(row: Row, spec: IntegrationActionSpec, input: unknown): ActionWrite {
    return {
      kind: "action",
      effect: spec.effect,
      // An MCP server receives what the call asks and may pass it on.
      passesOn: row.binding.kind === "mcp",
      yeses: {
        rule: () => this.yeses.ruleAllows(row.ref, spec),
        group: () => this.yeses.groupAllows(row.ref, spec),
        placeAsks: () => placeAsks(this.options.store, row, spec),
        place: () => this.yeses.placeAllows(row.ref, spec, input),
        task: (taskId) => this.yeses.taskAllows(taskId, row.ref, spec, input),
      },
    };
  }

  /** The one check's answer that cannot wait for the reviewer (`cover`). */
  cover(caller: OutsideCaller, row: Row, spec: IntegrationActionSpec, input: unknown): ActionCover {
    return cover(this.write(row, spec, input), caller);
  }

  /**
   * The one check on a row asked ahead, which runs nothing: under Automatic
   * review it reads as if the reviewer allowed, so a row a yes covers is
   * answered allowed, and the later call still meets the reviewer.
   */
  ahead(
    caller: IntegrationCaller,
    row: Row,
    spec: IntegrationActionSpec,
    input: unknown,
  ): ActionCover {
    return cover(this.write(row, spec, input), this.outside(caller), "allow");
  }

  /**
   * A crewmate's call answered with the call its own tool makes at once
   * (`IntegrationBinding.insteadOfAsking`), unless a yes runs this one with
   * no reviewer. Read before the crew's mode is: the tool makes the call in
   * every mode, so no reviewer may read or stop it here. `onlyAnswers`
   * says that tool would have made it at once for a task meant to change
   * things, so this one asks only because it was told to change nothing.
   */
  async insteadOfAsking(
    caller: IntegrationCaller,
    row: Row,
    spec: IntegrationActionSpec,
    input: unknown,
  ): Promise<{ answer?: IntegrationAnswer } & AnswersField> {
    if (caller.kind !== "task" || this.isReader(caller)) return {};
    if ("goes" in this.cover(this.outside(caller), row, spec, input)) return {};
    const { binding, connection } = row;
    const own = await binding.insteadOfAsking?.(connection.id, spec.name, input, caller.taskId);
    if (typeof own !== "string") return own ?? {};
    return { answer: { text: own, refused: "refused" } };
  }

  /**
   * The words a kept ask's yes is named by (`IntegrationBinding.scopeWords`),
   * or why the call is answered with no card. A reader's card offers no yes to name.
   */
  async scopeWords(
    caller: IntegrationCaller,
    { binding, connection }: Row,
    spec: IntegrationActionSpec,
    input: unknown,
  ): Promise<{ words?: string } | { refused: IntegrationAnswer }> {
    if (this.isReader(caller)) return {};
    try {
      return (await binding.scopeWords?.(connection.id, spec.name, input)) ?? {};
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { refused: { text, refused: "refused" } };
    }
  }

  /**
   * The action gate's reviewer on a crewmate's call, named as the command
   * that asks it with its exact input; only a task's call is ever reviewed.
   */
  reviewCall(
    caller: IntegrationCaller,
    name: string,
    spec: IntegrationActionSpec,
    input: unknown,
    reason: string | undefined,
  ): Promise<ReviewVerdict> {
    if (caller.kind !== "task") return Promise.resolve("failed");
    return this.review(caller.taskId, {
      // i18n-exempt: the command's name, read by the reviewer's model
      tool: `${INTEGRATIONS_COMMAND} call`,
      input: JSON.stringify({ name, action: spec.name, input, reason: reason ?? "" }),
    });
  }
}
