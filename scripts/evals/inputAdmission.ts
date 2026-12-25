/**
 * The admission rule of the evaluation's input gate (docs/account-evaluation.md, "The input
 * gate"): before a Claude client's request leaves the computer, the gate admits it only when the
 * input already counted, the bounds of the requests still running and this request's bound stay
 * within the run's ceiling. Input is every token a request reads: fresh, cache read and cache
 * write. Nothing here touches the network; `inputGate.ts` stands it on the client's traffic.
 */

/** Input tokens one request read, as the Messages API reports them. */
export type InputUsage = { fresh: number; cacheRead: number; cacheWrite: number };

/**
 * Each model's input window: the most input one request can read, since the API refuses a longer
 * one before the model runs. From Anthropic's model overview as of November 2026; a model missing
 * here is refused, since nothing bounds what its request reads.
 */
export const INPUT_WINDOWS: Readonly<Record<string, number>> = {
  "claude-fable-5-2": 1_000_000,
  "claude-mythos-5-2": 1_000_000,
  "claude-fable-5-1": 1_000_000,
  "claude-mythos-5-1": 1_000_000,
  "claude-fable-5": 1_000_000,
  "claude-opus-5-5": 1_000_000,
  "claude-opus-5": 1_000_000,
  "claude-opus-4-8": 1_000_000,
  "claude-opus-4-7": 1_000_000,
  "claude-opus-4-6": 1_000_000,
  "claude-sonnet-5-5": 1_000_000,
  "claude-sonnet-5": 1_000_000,
  "claude-sonnet-4-6": 1_000_000,
  "claude-haiku-5-5": 1_000_000,
  "claude-haiku-4-5": 200_000,
};

/** Why the gate kept a request from leaving. */
export type RefusalReason =
  /** Admitting it could take the run's input past its ceiling. */
  | "ceiling"
  | "request-ceiling"
  /** An earlier request was refused, so the run is over. */
  | "closed"
  /** The request names a model with no known input window. */
  | "unknown-model"
  /** A server-side tool or connector with no use limit could read input without end. */
  | "unbounded-server-tool"
  /** The body is not a Messages request the gate can read. */
  | "unreadable-request"
  /** A Messages endpoint the gate does not meter, such as a batch. */
  | "unmetered-endpoint";

export type RequestBound = { tokens: number } | { refused: RefusalReason };

/** Tool types the client runs itself: none of them makes the API sample again. */
const CLIENT_TOOL_TYPES = /^(custom$|bash_|text_editor_|computer_|memory_)/;

/**
 * The most input a Messages request body can read. One sampling step reads at most its model's
 * window. A server-side tool adds at most one step per allowed use, so it needs `max_uses`; a
 * server-side fallback adds one attempt per named model, or one for `"default"`, which the API
 * chooses. Each step or attempt is bounded by the widest window it could use.
 */
export function inputBound(
  body: unknown,
  windows: Readonly<Record<string, number>> = INPUT_WINDOWS,
): RequestBound {
  if (!isRecord(body) || typeof body.model !== "string") return { refused: "unreadable-request" };
  const models = [body.model];
  let attempts = 1;
  const fallbacks = body.fallbacks;
  if (Array.isArray(fallbacks)) {
    for (const fallback of fallbacks) {
      if (!isRecord(fallback) || typeof fallback.model !== "string") {
        return { refused: "unreadable-request" };
      }
      models.push(fallback.model);
    }
    attempts += fallbacks.length;
  } else if (fallbacks !== undefined && fallbacks !== null) {
    models.push(...Object.keys(windows));
    attempts += 1;
  }
  let widest = 0;
  for (const model of models) {
    const window = windows[model];
    if (window === undefined) return { refused: "unknown-model" };
    widest = Math.max(widest, window);
  }
  if (Array.isArray(body.mcp_servers) && body.mcp_servers.length > 0) {
    return { refused: "unbounded-server-tool" };
  }
  let steps = 1;
  if (body.tools !== undefined) {
    if (!Array.isArray(body.tools)) return { refused: "unreadable-request" };
    for (const tool of body.tools) {
      if (!isRecord(tool)) return { refused: "unreadable-request" };
      if (typeof tool.type !== "string" || CLIENT_TOOL_TYPES.test(tool.type)) continue;
      const uses = tool.max_uses;
      if (typeof uses !== "number" || !Number.isInteger(uses) || uses < 0) {
        return { refused: "unbounded-server-tool" };
      }
      steps += uses;
    }
  }
  return { tokens: widest * steps * attempts };
}

/** One request's admission, kept until it settles. */
export type Admission = { admitted: true; id: number; bound: number } | { admitted: false; reason: RefusalReason };

/** How a request the gate let through ended, as far as its answer showed. */
export type Settlement =
  /** The answer reported what the request read. */
  | { kind: "usage"; usage: InputUsage }
  /** The API answered with an error and no reading: it ran no model, so nothing is counted. */
  | { kind: "upstream-error" }
  /** No reading came back; the request counts at its bound. */
  | { kind: "unread" };

export type AdmissionTotals = {
  ceiling: number;
  /** Input counted for settled requests: their readings, or their bounds when unread. */
  counted: number;
  /** Bounds of the requests let through and still running. */
  reserved: number;
  admitted: number;
  refused: number;
  /** Settled requests counted at their bound because no reading came back. */
  unread: number;
  /** Settled requests whose reading passed their bound, which breaks the gate's premise. */
  overBound: number;
  /** The first refusal's reason, once the run is over. */
  closedBy?: RefusalReason;
};

export function inputTotal(usage: InputUsage): number {
  return usage.fresh + usage.cacheRead + usage.cacheWrite;
}

/**
 * The run's ledger. Admission and settlement are synchronous, so requests that arrive together
 * are decided one after another against the same totals. The first refusal closes the run:
 * every later request is refused too, so a capped run ends at one point and a later small
 * request cannot slip in after a larger one was kept back.
 */
export class InputAdmission {
  private counted = 0;
  private readonly running = new Map<number, number>();
  private nextId = 1;
  private admittedCount = 0;
  private refusedCount = 0;
  private unreadCount = 0;
  private overBoundCount = 0;
  private closedBy: RefusalReason | undefined;

  constructor(readonly ceiling: number) {
    if (!Number.isFinite(ceiling) || ceiling < 0) throw new Error(`input ceiling ${ceiling} is not a token count`);
  }

  admit(bound: RequestBound): Admission {
    const reason = this.refusalOf(bound);
    if (reason !== undefined) {
      this.refusedCount += 1;
      this.closedBy ??= reason;
      return { admitted: false, reason };
    }
    const tokens = (bound as { tokens: number }).tokens;
    const id = this.nextId++;
    this.running.set(id, tokens);
    this.admittedCount += 1;
    return { admitted: true, id, bound: tokens };
  }

  /** Counts a request let through; returns what it counted. A second settlement counts nothing. */
  settle(id: number, settlement: Settlement): number {
    const bound = this.running.get(id);
    if (bound === undefined) return 0;
    this.running.delete(id);
    let counted = 0;
    if (settlement.kind === "usage") {
      counted = inputTotal(settlement.usage);
      if (counted > bound) this.overBoundCount += 1;
    } else if (settlement.kind === "unread") {
      counted = bound;
      this.unreadCount += 1;
    }
    this.counted += counted;
    return counted;
  }

  totals(): AdmissionTotals {
    let reserved = 0;
    for (const bound of this.running.values()) reserved += bound;
    return {
      ceiling: this.ceiling,
      counted: this.counted,
      reserved,
      admitted: this.admittedCount,
      refused: this.refusedCount,
      unread: this.unreadCount,
      overBound: this.overBoundCount,
      ...(this.closedBy === undefined ? {} : { closedBy: this.closedBy }),
    };
  }

  private refusalOf(bound: RequestBound): RefusalReason | undefined {
    if (this.closedBy !== undefined) return "closed";
    if ("refused" in bound) return bound.refused;
    let reserved = 0;
    for (const running of this.running.values()) reserved += running;
    return this.counted + reserved + bound.tokens > this.ceiling ? "ceiling" : undefined;
  }
}

export type AnswerMeter = { model?: string; output?: number; cacheWrite5m?: number; cacheWrite1h?: number };

/**
 * What a Messages answer says the request read: the JSON body's `usage`, or for a stream the
 * last value each field took across `message_start` and `message_delta`. When `usage.iterations`
 * lists attempts, as server-side fallbacks do, their sum is the reading, since the top-level
 * figures cover only the attempt that answered. Also returns the message id the transcript keeps,
 * so a harness can match every transcript entry to a request the gate saw.
 */
export function readAnswer(text: string, stream: boolean, measure = false): { usage?: InputUsage; messageId?: string; meter?: AnswerMeter } {
  const usages: Record<string, unknown>[] = [];
  let messageId: string | undefined;
  let model: string | undefined;
  const take = (message: unknown) => {
    if (!isRecord(message)) return;
    if (typeof message.id === "string") messageId ??= message.id;
    if (typeof message.model === "string") model ??= message.model;
    if (isRecord(message.usage)) usages.push(message.usage);
  };
  if (stream) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      let event: unknown;
      try {
        event = JSON.parse(line.slice(5));
      } catch {
        continue;
      }
      if (!isRecord(event)) continue;
      if (event.type === "message_start") take(event.message);
      else if (event.type === "message_delta" && isRecord(event.usage)) usages.push(event.usage);
    }
  } else {
    try {
      take(JSON.parse(text));
    } catch {
      return {};
    }
  }
  const fields = { fresh: "input_tokens", cacheRead: "cache_read_input_tokens", cacheWrite: "cache_creation_input_tokens" } as const;
  let usage: InputUsage | undefined;
  for (const reported of usages) {
    const read =
      (Array.isArray(reported.iterations) && reported.iterations.length > 0
        ? sumIterations(reported.iterations, fields)
        : undefined) ?? pick(reported, fields);
    if (read === undefined) continue;
    usage = {
      fresh: read.fresh ?? usage?.fresh ?? 0,
      cacheRead: read.cacheRead ?? usage?.cacheRead ?? 0,
      cacheWrite: read.cacheWrite ?? usage?.cacheWrite ?? 0,
    };
  }
  const meter: AnswerMeter = {};
  if (measure) {
    if (model) meter.model = model;
    const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    const output = (row: Record<string, unknown>) => count(row.output_tokens);
    const cache = (key: string) => (row: Record<string, unknown>) => {
      if (row.cache_creation_input_tokens === 0) return 0;
      return isRecord(row.cache_creation) ? count(row.cache_creation[key]) : undefined;
    };
    for (const [key, get] of [
      ["output", output], ["cacheWrite5m", cache("ephemeral_5m_input_tokens")], ["cacheWrite1h", cache("ephemeral_1h_input_tokens")],
    ] as const) {
      for (const row of usages) {
        const values = Array.isArray(row.iterations) && row.iterations.length
          ? row.iterations.map((each) => isRecord(each) ? get(each) : undefined) : [get(row)];
        if (values.every((value) => value !== undefined)) meter[key] = values.reduce<number>((sum, value) => sum + value!, 0);
        else if (Array.isArray(row.iterations) && row.iterations.length) delete meter[key];
      }
    }
    if (usage && meter.cacheWrite5m !== undefined && meter.cacheWrite1h !== undefined &&
      meter.cacheWrite5m + meter.cacheWrite1h !== usage.cacheWrite) {
      delete meter.cacheWrite5m;
      delete meter.cacheWrite1h;
    }
  }
  return { ...(usage ? { usage } : {}), ...(messageId ? { messageId } : {}), ...(measure ? { meter } : {}) };
}

type Fields = { fresh: string; cacheRead: string; cacheWrite: string };

function pick(usage: Record<string, unknown>, fields: Fields): Partial<InputUsage> | undefined {
  const read: Partial<InputUsage> = {};
  for (const key of Object.keys(fields) as (keyof InputUsage)[]) {
    const value = usage[fields[key]];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) read[key] = value;
  }
  return Object.keys(read).length > 0 ? read : undefined;
}

function sumIterations(iterations: unknown[], fields: Fields): InputUsage | undefined {
  const sum: InputUsage = { fresh: 0, cacheRead: 0, cacheWrite: 0 };
  for (const iteration of iterations) {
    const read = isRecord(iteration) ? pick(iteration, fields) : undefined;
    if (read === undefined) return undefined;
    sum.fresh += read.fresh ?? 0;
    sum.cacheRead += read.cacheRead ?? 0;
    sum.cacheWrite += read.cacheWrite ?? 0;
  }
  return sum;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
