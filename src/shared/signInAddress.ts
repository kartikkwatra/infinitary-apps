/**
 * The longest address a sign-in's browser may bring back to the first mate's
 * computer (`inf:integrations:sign-in-return`). Identity services put
 * one-time codes of several thousand characters in it.
 */
export const SIGN_IN_ADDRESS_MAX = 16_384;

/** The longest one a home that does not list `long-sign-in-returns` takes. */
export const SIGN_IN_ADDRESS_MAX_BEFORE = 4_096;

/**
 * The room a sign-in's loopback listener gives a request's line and headers.
 * Node's own 16 KB counts the headers too, so it answers a blank 431 to an
 * address `SIGN_IN_ADDRESS_MAX` still allows, before any code here sees it.
 */
export const SIGN_IN_RETURN_HEADER_BYTES = 4 * SIGN_IN_ADDRESS_MAX;

/** The longest address of a page the first mate opens in a browser, a sign-in's among them. */
export const SIGN_IN_PAGE_MAX = 8_192;

/**
 * Why the first mate's computer did not take what the browser brought back:
 * it is too old for so long an address, the address is over
 * `SIGN_IN_ADDRESS_MAX`, or it turned the return away or was out of reach.
 */
export const RETURN_REFUSALS = ["older-there", "too-long", "not-taken"] as const;
export type ReturnRefusal = (typeof RETURN_REFUSALS)[number];
