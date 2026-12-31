import { SHARE_SERVICE_ADDRESS } from "../cardLinks/shareService";

/**
 * Tells Infinitary Labs' counter that a listed item was added
 * (docs/sharing.md, "The add count"): one request whose body is the item's id
 * and nothing else, tried once. The service answers a body holding anything
 * more with a refusal, so the two sides keep each other to it.
 */

export const ADD_COUNTER_URL = `${SHARE_SERVICE_ADDRESS}/v1/adds`;

const SEND_TIMEOUT_MS = 10_000;

export function addCounterAt(
  url: string,
  fetchImpl: typeof fetch = (input, init) => globalThis.fetch(input, init),
): (id: string) => Promise<void> {
  return async (id) => {
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        // Named, so the request says no more of this computer than any other's: Node adds its own version otherwise.
        headers: { "Content-Type": "application/json", "User-Agent": "infinitary" },
        body: JSON.stringify({ id }),
        // The id goes to this address and to none it might point at.
        redirect: "error",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      await response.body?.cancel();
    } catch {
      // Dropped: a count kept to try again would be a record of what was added here.
    }
  };
}
