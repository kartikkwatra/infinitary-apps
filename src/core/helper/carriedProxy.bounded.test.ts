import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  carriedProxy,
  holdCarriedProxy,
  keepCarriedProxy,
  takeUpCarriedProxy,
} from "./carriedProxy";

/**
 * Bounded check of the fix for infinitary-labs/infinitary-apps#2149: the
 * program a service manager starts gets the proxy setup its starter had and
 * nothing else of that environment, loopback stays direct, and a start
 * without a proxy leaves none, except the first one after an update.
 *
 * Every order of one or two starts, each with one of the environments
 * below, and of three with the first three of them, with an update before
 * each start or not, over a service manager holding a proxy of its own or
 * none, on macOS, Linux and Windows. The expected setups are typed here
 * beside each environment.
 */

const ADDRESS = "http://dev:pw@proxy.example.com:8080";
const LOOPBACK = "127.0.0.1,localhost,::1";
const OTHER = { PATH: "/usr/bin", AWS_SECRET_ACCESS_KEY: "made-up", http_proxy_password: "pw" };

type Setup = Record<string, string>;
/** A starter's environment, and the setup its program is to run with; null for none of its own. */
const STARTERS: { env: Setup; posix: Setup | null; windows: Setup | null }[] = [
  { env: {}, posix: null, windows: null },
  { env: { HTTPS_PROXY: " " }, posix: null, windows: null },
  {
    env: { HTTPS_PROXY: ADDRESS },
    posix: { HTTPS_PROXY: ADDRESS, NO_PROXY: LOOPBACK, no_proxy: LOOPBACK },
    windows: { HTTPS_PROXY: ADDRESS, NO_PROXY: LOOPBACK },
  },
  {
    env: { http_proxy: ADDRESS, all_proxy: ADDRESS, no_proxy: "git.example.com, .corp" },
    posix: {
      http_proxy: ADDRESS,
      all_proxy: ADDRESS,
      no_proxy: `git.example.com,.corp,${LOOPBACK}`,
    },
    windows: {
      HTTP_PROXY: ADDRESS,
      ALL_PROXY: ADDRESS,
      NO_PROXY: `git.example.com,.corp,${LOOPBACK}`,
    },
  },
  {
    env: { HTTP_PROXY: ADDRESS, NO_PROXY: "*", NODE_USE_ENV_PROXY: "1" },
    posix: { HTTP_PROXY: ADDRESS, NO_PROXY: "*", NODE_USE_ENV_PROXY: "1" },
    windows: { HTTP_PROXY: ADDRESS, NO_PROXY: "*", NODE_USE_ENV_PROXY: "1" },
  },
  // No address, so there is nothing to keep loopback out of.
  {
    env: { NO_PROXY: "git.example.com" },
    posix: { NO_PROXY: "git.example.com" },
    windows: { NO_PROXY: "git.example.com" },
  },
];
const MANAGERS: Setup[] = [{}, { HTTP_PROXY: "http://manager.example.com:3128", NO_PROXY: "old" }];

type Start = { starter: (typeof STARTERS)[number]; updated: boolean };
const STARTS: Start[] = STARTERS.flatMap((starter) =>
  [false, true].map((updated) => ({ starter, updated })),
);
/** No proxy, a blank one and one address: every way a third start can differ from the two before it. */
const FEW = STARTS.slice(0, 6);
const ORDERS: Start[][] = [
  ...STARTS.map((first) => [first]),
  ...STARTS.flatMap((first) => STARTS.map((second) => [first, second])),
  ...FEW.flatMap((first) => FEW.flatMap((second) => FEW.map((third) => [first, second, third]))),
];

it("gives the program its starter's proxy setup and nothing else, and none after a start without one", async () => {
  const dataDir = scratchDir("infinitary-carried-proxy-");
  let cases = 0;
  for (const platform of ["darwin", "linux", "win32"] as const)
    for (const order of ORDERS) {
      await keepCarriedProxy(dataDir, {});
      let wanted: Setup | null = null;
      for (const { starter, updated } of order) {
        if (updated) await holdCarriedProxy(dataDir);
        await keepCarriedProxy(dataDir, carriedProxy({ ...OTHER, ...starter.env }, platform));
        const own = platform === "win32" ? starter.windows : starter.posix;
        wanted = own ?? (updated ? wanted : null);
      }
      // Taking the setup up only reads what the starts kept, so both managers take up one play of an order.
      for (const manager of MANAGERS) {
        cases += 1;
        const env: NodeJS.ProcessEnv = { PATH: "/bin", ...manager };
        await takeUpCarriedProxy(dataDir, env, platform);
        const expected = { PATH: "/bin", ...(wanted ?? manager) };
        const same = (setup: NodeJS.ProcessEnv) => JSON.stringify(Object.entries(setup).sort());
        if (same(env) !== same(expected))
          expect(env, JSON.stringify({ platform, manager, order })).toEqual(expected);
      }
    }
  expect(cases).toBe(3 * 2 * (12 + 12 ** 2 + 6 ** 3));
});
