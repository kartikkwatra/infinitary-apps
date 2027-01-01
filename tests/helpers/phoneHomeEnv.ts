import { standInDnsSd } from "./dnsSdStandIn";

/** What one part's home starts with beyond every other part's. */
export type PhoneHomeStarts = {
  /** INF-3563: accounts, projects, usage and automations, for the Settings pages part. */
  settings?: boolean;
  /** INF-5265: the name a second computer beside it gives itself (tests/helpers/phoneSecondHome.ts). */
  name?: string;
  launch?: boolean;
  /** A live voice model picked (tests/helpers/phoneCall.ts). */
  call?: boolean;
  /** The real command process, without which no crewmate is given a browser (tests/helpers/phoneBrowser.ts). */
  browser?: boolean;
};

/**
 * What a phone test home's core reads from its process, set before the core starts: the connection's
 * loopback port and a dns-sd stand-in that finds no Mac nearby.
 */
export function setPhoneHomeEnv(port: number): void {
  process.env.INFINITARY_CONNECTION_LOOPBACK_PORT = String(port);
  process.env.INFINITARY_DNS_SD = standInDnsSd([]);
}
