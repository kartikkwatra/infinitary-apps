import type { OpenRouterRefusal } from "@shared/authFailure";
import type {
  DecisionAnswer,
  DecisionCaller,
  DecisionQuestion,
  DecisionState,
} from "@shared/decisions";
import { classifyWithProvider } from "../pi/decisionModels";
import type { ModelRuntime } from "../pi/types";
import {
  abstentionOf,
  DECIDE_TIMEOUT_MS,
  type DecisionModel,
  type DecisionRun,
  failedAnswer,
  questionVersion,
} from "./decisionModel";

/**
 * A decision model a signed-in account's Pi catalog lists, such as
 * OpenRouter's or OpenCode Go's, asked through that account's runtime.
 */
export class ProviderDecisionModel implements DecisionModel {
  readonly native = true;
  readonly id: string;
  readonly pick: string;
  constructor(
    private readonly options: {
      provider: string;
      model: string;
      selectAccount: (taskId: string) => string | undefined | Promise<string | undefined>;
      runtimeFor: (accountId: string) => Promise<ModelRuntime>;
      onUnauthorized?: (accountId: string) => Promise<unknown>;
      /** Names a 402 or 403 by its body, where the provider documents one (`ProviderSpendingLimits.refused`). */
      onRefused?: (
        accountId: string,
        status: number,
        body: string | undefined,
      ) => Promise<OpenRouterRefusal | undefined>;
      baseUrl?: string;
    },
  ) {
    this.id = options.provider;
    this.pick = `${options.provider}/${options.model}`;
  }

  async decide(
    caller: DecisionCaller,
    state: DecisionState,
    questions: Record<string, DecisionQuestion>,
    signal: AbortSignal,
  ): Promise<DecisionRun> {
    const served = Object.fromEntries(
      Object.entries(questions).map(([id, question]) => [
        id,
        {
          type: "choice" as const,
          instructions: question.instructions,
          criteria: Object.fromEntries(
            Object.entries(question.criteria).filter(
              ([option]) => question.explicitAbstention || option !== question.abstain,
            ),
          ),
        },
      ]),
    );
    const versions = Object.fromEntries(
      Object.entries(questions).map(([id, question]) => [
        id,
        questionVersion(question, JSON.stringify(served[id])),
      ]),
    );
    const { provider } = this.options;
    const source = this.pick;
    const fail = (reason: string): DecisionRun => ({
      answers: Object.fromEntries(
        Object.entries(questions).map(([id, question]) => [
          id,
          failedAnswer(question, reason, versions[id] ?? question.version, source),
        ]),
      ),
      usage: [],
    });
    const stopReason = () =>
      signal.aborted && signal.reason?.name !== "TimeoutError" ? "aborted" : "timeout";
    if (signal.aborted) return fail(stopReason());
    if (Object.values(questions).some((question) => question.type !== "choice"))
      return fail("unsupported-question");
    const bound = AbortSignal.any([signal, AbortSignal.timeout(DECIDE_TIMEOUT_MS)]);
    // Covers account runtime creation too, even when it ignores cancellation.
    let stop!: () => void;
    const stopped = new Promise<DecisionRun>((resolve) => {
      stop = () => resolve(fail(stopReason()));
      bound.addEventListener("abort", stop, { once: true });
    });
    const work = async (): Promise<DecisionRun> => {
      const selecting = this.options.selectAccount(caller.taskId ?? caller.purpose);
      const accountId = selecting instanceof Promise ? await selecting : selecting;
      if (bound.aborted) return fail(stopReason());
      if (!accountId) return fail("no-account");
      const runtime = await this.options.runtimeFor(accountId);
      if (bound.aborted) return fail(stopReason());
      const call = await classifyWithProvider(
        runtime,
        provider,
        this.options.model,
        {
          state: Object.fromEntries(
            Object.entries(state.facts).filter(([, value]) => value !== null && value !== ""),
          ),
          questions: served,
        },
        bound,
        DECIDE_TIMEOUT_MS,
        this.options.baseUrl,
      );
      if (!call) return fail("no-model");
      const { result, status, oversized, served: answeredBy } = call;
      // Recorded under the model the reply says answered (an alias such as
      // `~typesafe/jev-latest` resolves to a dated model), else the pick.
      const usage = call.usage
        ? [
            {
              accountId,
              model: { provider, id: this.options.model },
              usage: answeredBy
                ? { ...call.usage, models: [{ ...call.usage, model: answeredBy }] }
                : call.usage,
            },
          ]
        : [];
      if (result.stopReason !== "stop") {
        // A reply past the limit is refused unread whatever its status, as
        // Jev's is, so it is never a verdict on the credential.
        const refusal =
          (status === 402 || status === 403) && !oversized
            ? await this.options.onRefused?.(accountId, status, call.refused).catch(() => undefined)
            : undefined;
        if ((status === 401 && !oversized) || refusal?.kind === "sign_in")
          void this.options.onUnauthorized?.(accountId).catch(() => {});
        // `refused`: a 4xx about the request itself, such as a model that
        // answers yes/no alone; 401, 402, 403 and 429 are about the account,
        // and 408 is OpenRouter's request timeout, never a verdict on the model.
        const reason = bound.aborted
          ? stopReason()
          : oversized
            ? "oversized"
            : status === 401 || refusal?.kind === "sign_in"
              ? "unauthorized"
              : status === 402 || refusal?.kind === "spending_limit"
                ? "no-credit"
                : status === 429
                  ? "rate-limited"
                  : status === 529
                    ? "overloaded"
                    : status === 408
                      ? "timeout"
                      : status === 200
                        ? "schema"
                        : status !== undefined && status >= 400 && status < 500 && status !== 403
                          ? "refused"
                          : "provider";
        return { ...fail(reason), usage };
      }
      const answers: Record<string, DecisionAnswer> = {};
      for (const [id, question] of Object.entries(questions)) {
        const answer = result.answers[id];
        const version = versions[id] ?? question.version;
        const servedSource = `${provider}/${answeredBy ?? result.model}`;
        if (
          answer?.type !== "choice" ||
          !Object.hasOwn(served[id]?.criteria ?? {}, answer.choice) ||
          !Number.isFinite(answer.confidence) ||
          answer.confidence < 0 ||
          answer.confidence > 1
        ) {
          answers[id] = failedAnswer(question, "schema", version, servedSource);
        } else {
          const abstained = answer.confidence < 0.6;
          answers[id] = {
            value: abstained ? abstentionOf(question) : answer.choice,
            outcome: abstained ? "abstained" : "answered",
            source: servedSource,
            version,
            detail: `p=${answer.confidence.toFixed(2)}${abstained ? " below 0.6" : ""}`,
          };
        }
      }
      return { answers, usage };
    };
    try {
      return await Promise.race([work().catch(() => fail("provider")), stopped]);
    } finally {
      bound.removeEventListener("abort", stop);
    }
  }
}
