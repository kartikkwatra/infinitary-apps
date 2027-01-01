import * as m from "@shared/i18n/messages.generated";
import type { SignInOrderChannel } from "@shared/signIns";

const MINUTE_MS = 60_000;

/** An order a computer answers from what it holds, or with one short save. */
const SHORT_ORDER_MS = 2 * MINUTE_MS;
/** One that installs a client or asks a provider or a person's own command. */
const SLOW_ORDER_MS = 10 * MINUTE_MS;

/**
 * How long any other order waits for its answer: a physical limit. A clone,
 * an install and a build answer only once done, so this ends only an order
 * nothing will answer.
 */
export const ORDER_ANSWER_LIMIT_MS = 120 * MINUTE_MS;

/**
 * The orders behind Settings' own rows, which a person waits on. An order
 * that may wait for a person to sign in keeps `ORDER_ANSWER_LIMIT_MS`.
 */
const SETTINGS_ORDER_LIMITS: Partial<Record<SignInOrderChannel, number>> = {
  "inf:sign-ins:missing-clients": SHORT_ORDER_MS,
  "inf:sign-ins:list": SHORT_ORDER_MS,
  "inf:sign-ins:answer": SHORT_ORDER_MS,
  "inf:sign-ins:cancel": SHORT_ORDER_MS,
  "inf:sign-ins:remove": SHORT_ORDER_MS,
  "inf:sign-ins:commit-identity": SHORT_ORDER_MS,
  "inf:sign-ins:forge-out": SHORT_ORDER_MS,
  "inf:sign-ins:keep-going": SHORT_ORDER_MS,
  "inf:sign-ins:allowance-reader": SHORT_ORDER_MS,
  "inf:sign-ins:use-on": SHORT_ORDER_MS,
  "inf:sign-ins:hold-refused": SHORT_ORDER_MS,
  "inf:sign-ins:try-again": SHORT_ORDER_MS,
  "inf:sign-ins:allow-new-project": SHORT_ORDER_MS,
  "inf:sign-ins:rename": SHORT_ORDER_MS,
  "inf:sign-ins:set-enabled": SHORT_ORDER_MS,
  "inf:sign-ins:pin": SHORT_ORDER_MS,
  "inf:sign-ins:read-allowance": SHORT_ORDER_MS,
  "inf:sign-ins:install-client": SLOW_ORDER_MS,
  "inf:sign-ins:allowance-reader-check": SLOW_ORDER_MS,
  "inf:sign-ins:model-check": SLOW_ORDER_MS,
};

export function orderLimitMs(channel: string): number {
  return SETTINGS_ORDER_LIMITS[channel as SignInOrderChannel] ?? ORDER_ANSWER_LIMIT_MS;
}

/**
 * A computer took an order and gave no answer in time, though its connection
 * stays. Not a `DeviceOutOfReachError`: nothing will reconnect, so a caller
 * that waits for that computer to come back would wait for good.
 */
export class OrderUnansweredError extends Error {
  constructor(computer: string, limitMs: number) {
    super(m.devicesOrderUnanswered({ computer, count: Math.round(limitMs / MINUTE_MS) }));
    this.name = "OrderUnansweredError";
  }
}
