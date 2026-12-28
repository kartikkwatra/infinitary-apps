import dns from "node:dns";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { GitHubForge } from "../core/forge/providers/github/githubForge";
import { answerWithoutIpv6 } from "./addressLookup";

// Intent (INA-167): with a DNS server that never answers IPv6, requests to a
// project's host sent together all succeed over IPv4. Its name lookup is the
// stand-in, as Node's own behaves there: both families never answer, IPv4 does.

const callbackLookup = dns.lookup;
const promiseLookup = dns.promises.lookup;
afterEach(() => {
  dns.lookup = callbackLookup;
  dns.promises.lookup = promiseLookup;
  syncBuiltinESMExports();
});

it("reaches a project's host over IPv4 while the IPv6 half of its lookup hangs", async () => {
  const server = createServer((request, response) => response.end(JSON.stringify(request.url)));
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  dns.promises.lookup = ((_name: string, options: dns.LookupOptions) =>
    options.family === 4
      ? Promise.resolve([{ address: "127.0.0.1", family: 4 }])
      : new Promise(() => {})) as typeof dns.promises.lookup;
  answerWithoutIpv6();
  try {
    const forge = new GitHubForge(
      { kind: "github", host: "github.com", dir: "" },
      {
        token: async () => "fixture-token",
        apiBaseUrl: `http://api.git.test:${(server.address() as AddressInfo).port}`,
      },
    );
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => forge.api.call("GET", "/repos/octo/meter")),
    );
    expect(answers.map(({ status, body }) => [status, body])).toEqual(
      Array.from({ length: 8 }, () => [200, '"/repos/octo/meter"']),
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
