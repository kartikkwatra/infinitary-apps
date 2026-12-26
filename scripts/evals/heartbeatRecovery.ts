import { cutHost, scenario } from "./heartbeatHandoffs.ts";
import { recoveryCuts } from "./heartbeatRecoveryCuts.ts";
export const evaluation = {
  name: "heartbeat-recovery",
  cases: recoveryCuts.flatMap((cut) =>
    (["index", "product"] as const).map((arm) => scenario(cut, arm)),
  ),
  host: cutHost(recoveryCuts),
  firstmateCalls: 8,
  wholeAllowances: true,
  providerReruns: 0,
};
