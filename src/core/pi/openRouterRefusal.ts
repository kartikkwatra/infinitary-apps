import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Provider,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
  type CutOff,
  classifyOpenRouterRefusal,
  OPENROUTER_REFUSALS,
  type OpenRouterKeyAnswer,
  type OpenRouterRefusal,
  openRouterErrorWords,
  openRouterKeyReading,
} from "@shared/authFailure";
import { englishOf } from "@shared/i18n/said";
import { openRouterRefusalSaid } from "@shared/plainProblem";
import { CustomApiError } from "./customApiPolicy";
import { type CustomApiTransport, customRetryAfterMs, excerpt } from "./customApiTransport";

export const OPENROUTER_API = "https://openrouter.ai/api/v1";

const KEY_READ_TIMEOUT_MS = 5_000;
/** The wait before asking again when a busy key's refusal names none. */
const BUSY_WAIT_MS = 5_000;
/**
 * The longest one request waits for the key's other requests to finish. Past
 * it the turn fails and the app's own retry takes over, well before a turn's
 * quiet check.
 */
const BUSY_WAIT_MAX_MS = 2 * 60_000;

function keyReadSignal(signal?: AbortSignal): AbortSignal {
  return AbortSignal.any([AbortSignal.timeout(KEY_READ_TIMEOUT_MS), ...(signal ? [signal] : [])]);
}

/** What the key at `api` says of its limits. */
export async function readOpenRouterKey(
  api: string,
  key: string,
  signal?: AbortSignal,
  ask: typeof fetch = fetch,
): Promise<OpenRouterKeyAnswer> {
  try {
    const response = await ask(`${api.replace(/\/+$/, "")}/key`, {
      // i18n-exempt: an HTTP header
      headers: { accept: "application/json", authorization: `Bearer ${key}` },
      redirect: "error",
      signal: keyReadSignal(signal),
    });
    if (response.status === 401) return "rejected";
    return (response.ok && openRouterKeyReading(await response.json())) || "unread";
  } catch {
    return "unread";
  }
}

/** The refusal's meaning, reading the key at most once and only when the refusal leaves it open. */
export async function openRouterRefusalOf(
  status: number,
  body: unknown,
  readKey: () => Promise<OpenRouterKeyAnswer>,
): Promise<OpenRouterRefusal | undefined> {
  const first = classifyOpenRouterRefusal(status, body);
  if (first !== "read_key") return first;
  const settled = classifyOpenRouterRefusal(status, body, await readKey());
  return settled === "read_key" ? undefined : settled;
}

/** How long a busy key's request may still wait before it asks again, or undefined once its time is up. */
export function openRouterBusyWait(
  startedAt: number,
  retryAfterMs: number | undefined,
  now = Date.now(),
): number | undefined {
  const wait = retryAfterMs ?? BUSY_WAIT_MS;
  return now + wait - startedAt <= BUSY_WAIT_MAX_MS ? wait : undefined;
}

export function openRouterPause(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** The hold a refusal puts on its account, if any. */
export function openRouterCutOff(refusal: OpenRouterRefusal | undefined): CutOff | undefined {
  if (refusal?.kind !== "spending_limit") return undefined;
  return {
    class: "no_headroom",
    spendingLimit: true,
    ...(refusal.resetsAt !== undefined ? { resetsAt: refusal.resetsAt } : {}),
  };
}

const OPENROUTER_REFUSAL_DIAGNOSTIC = "openrouter_refusal";

/**
 * A refused turn's words and its typed fact. The words are the app's own, so
 * no reader of a failure's prose takes the 403 in OpenRouter's for a lost
 * sign-in; what OpenRouter said rides beside them.
 */
export function openRouterFailure(
  refusal: OpenRouterRefusal,
  reason?: string,
): Pick<AssistantMessage, "errorMessage" | "diagnostics"> {
  // The shape every other provider's refused key arrives in, so it takes the same way to a sign-in.
  // i18n-exempt: a provider failure's raw words; the feed line comes from the catalog
  if (refusal.kind === "sign_in") return { errorMessage: "401 Unauthorized" };
  return {
    errorMessage: englishOf(openRouterRefusalSaid(refusal.kind)),
    diagnostics: [
      {
        type: OPENROUTER_REFUSAL_DIAGNOSTIC,
        timestamp: Date.now(),
        details: { ...refusal, ...(reason ? { reason } : {}) },
      },
    ],
  };
}

/** What `openRouterFailure` left on a failed turn's message, as `turn_failed` carries it. */
export function openRouterFacts(
  message: Pick<AssistantMessage, "diagnostics">,
): { cutOff?: CutOff; serverReason?: string } | undefined {
  const details = message.diagnostics?.find(
    (entry) => entry.type === OPENROUTER_REFUSAL_DIAGNOSTIC,
  )?.details;
  const kind = OPENROUTER_REFUSALS.find((known) => known === details?.kind);
  if (!details || !kind) return undefined;
  const { resetsAt, reason } = details;
  const cutOff = openRouterCutOff({ kind, ...(typeof resetsAt === "number" ? { resetsAt } : {}) });
  return {
    ...(cutOff ? { cutOff } : {}),
    ...(typeof reason === "string" ? { serverReason: reason } : {}),
  };
}

/** A turn OpenRouter refused through a custom connection, named for what it is. */
export class OpenRouterRefusedError extends CustomApiError {
  constructor(
    readonly refusal: OpenRouterRefusal,
    error: CustomApiError,
  ) {
    super(error.category, error.status, undefined, undefined, error.reason);
  }
}

/** What the key of a custom connection at openrouter.ai says of its limits, through its own guarded transport. */
export async function readCustomOpenRouterKey(
  transport: Pick<CustomApiTransport, "request">,
  signal?: AbortSignal,
): Promise<OpenRouterKeyAnswer> {
  try {
    const response = await transport.request("key", undefined, keyReadSignal(signal));
    return openRouterKeyReading(await response.json()) ?? "unread";
  } catch (error) {
    return error instanceof CustomApiError && error.category === "key-rejected"
      ? "rejected"
      : "unread";
  }
}

/**
 * A custom connection's transport with OpenRouter's 402 and 403 named, as
 * `openRouterRefusalsNamed` names them on OpenRouter's own provider. The
 * transport settles a refusal before any reply reaches the turn, so a busy
 * key's request is asked again whole.
 */
export function openRouterTransport(transport: CustomApiTransport): CustomApiTransport {
  return {
    ...transport,
    request: async (operation, body, signal, ...rest) => {
      const startedAt = Date.now();
      for (;;) {
        try {
          return await transport.request(operation, body, signal, ...rest);
        } catch (error) {
          if (!(error instanceof CustomApiError) || error.openRouterBody === undefined) throw error;
          const refusal = await openRouterRefusalOf(error.status ?? 0, error.openRouterBody, () =>
            readCustomOpenRouterKey(transport, signal),
          );
          if (!refusal) throw error;
          if (refusal.kind === "sign_in") throw new CustomApiError("key-rejected", 401);
          const wait =
            refusal.kind === "busy" ? openRouterBusyWait(startedAt, error.retryAfterMs) : undefined;
          if (wait === undefined) throw new OpenRouterRefusedError(refusal, error);
          await openRouterPause(wait, signal).catch(() => {
            throw new CustomApiError("cancelled");
          });
        }
      }
    },
  };
}

type Refused = { refusal?: OpenRouterRefusal; reason?: string };

/** `ask`, naming in `seen` what a 402 or 403 it was answered means, and waiting out a busy key. */
function watched(ask: typeof fetch, seen: Refused): typeof fetch {
  return async (input, init) => {
    const startedAt = Date.now();
    for (;;) {
      seen.refusal = undefined;
      seen.reason = undefined;
      const response = await ask(input, init);
      if (response.status !== 402 && response.status !== 403) return response;
      const body = await response.text();
      const url = input instanceof Request ? input.url : String(input);
      const headers = new Headers(init?.headers);
      const key =
        headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? headers.get("x-api-key");
      const refusal = await openRouterRefusalOf(response.status, body, async () =>
        key
          ? readOpenRouterKey(
              url.replace(/\/(?:chat\/completions|messages)(?:\?.*)?$/, ""),
              key,
              init?.signal ?? undefined,
              ask,
            )
          : "unread",
      );
      if (refusal?.kind === "busy" && typeof init?.body === "string") {
        const wait = openRouterBusyWait(
          startedAt,
          customRetryAfterMs(response.headers.get("retry-after") ?? undefined),
        );
        if (wait !== undefined) {
          await openRouterPause(wait, init.signal);
          continue;
        }
      }
      const said = openRouterErrorWords(body);
      seen.refusal = refusal;
      seen.reason = said && !(key && said.includes(key)) ? excerpt(said) : undefined;
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }
  };
}

/**
 * OpenRouter's provider with each 402 and 403 named for what it is
 * (docs/quota.md, "A limit set at OpenRouter"). Every session, first mate's
 * and crew's, and every one-off request streams through it.
 */
export function openRouterRefusalsNamed(stock: Provider): Provider {
  const named =
    (stream: Provider["streamSimple"]): Provider["streamSimple"] =>
    (model, context, options?: SimpleStreamOptions) => {
      const seen: Refused = {};
      const source = stream(model, context, {
        ...options,
        fetch: watched(options?.fetch ?? fetch, seen),
      });
      const out = createAssistantMessageEventStream();
      void (async () => {
        for await (const event of source)
          out.push(
            event.type === "error" && event.reason === "error" && seen.refusal
              ? {
                  ...event,
                  error: { ...event.error, ...openRouterFailure(seen.refusal, seen.reason) },
                }
              : event,
          );
        out.end();
      })();
      return out;
    };
  return {
    ...stock,
    stream: named(stock.stream as Provider["streamSimple"]) as Provider["stream"],
    streamSimple: named(stock.streamSimple),
  };
}
