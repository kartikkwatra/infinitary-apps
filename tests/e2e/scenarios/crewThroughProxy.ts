import type { Scenario } from "../mockProvider";
import { calledTool } from "../providerRequest";

/** A crewmate whose commission carries this phrase reads `address` with curl from its own shell, then reports. */
export const CREW_THROUGH_PROXY_MARKER = "read the page through the proxy";

export function crewThroughProxy(address: string): Scenario {
  return () =>
    ({ body, isFirstmate, wantsStream, hasToolResults }) => {
      if (isFirstmate || !wantsStream || !body.includes(CREW_THROUGH_PROXY_MARKER))
        return undefined;
      if (!hasToolResults)
        return { calls: [{ name: "bash", args: { command: `curl -sS -m 20 '${address}'` } }] };
      if (calledTool(body, "report")) return { text: "done" };
      return { calls: [{ name: "report", args: { text: "The page is read." } }] };
    };
}
