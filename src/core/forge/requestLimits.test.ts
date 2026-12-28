import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ForgeError } from "./forge";
import { BitbucketClient } from "./providers/bitbucket/client";
import { DataCenterClient } from "./providers/bitbucket/dataCenterClient";
import { conditionalGets } from "./providers/github/conditionalGets";
import { GitHubForge } from "./providers/github/githubForge";
import { GitLabClient } from "./providers/gitlab/client";

// Intent: a request to where the project lives fails at its time limit, its
// answer's body included, on every provider. Two crewmate requests once waited
// half a day on a GitHub read whose answer never finished reading.

const LIMIT_MS = 30_000;

type Stall = "no-answer" | "body-never-ends";

/**
 * A host that stalls every request. `body-never-ends` sends a JSON answer's
 * headers and a first part of its list, the way GitHub starts a run listing,
 * then never sends the rest.
 */
async function stallingHost(stall: Stall) {
  const open = new Set<ServerResponse>();
  let reached!: () => void;
  const requested = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const server = createServer((_req, res) => {
    open.add(res);
    if (stall === "body-never-ends") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ETag: '"w1"' });
      res.write('{"total_count":100,"workflow_runs":[{"id":1,"status":"completed"}');
    }
    reached();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requested,
    close: async () => {
      for (const res of open) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** The fetch each client is given, noting when an answer's headers reached it. */
function watchedFetch() {
  let arrived!: () => void;
  const headers = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await fetch(input, init);
    arrived();
    return response;
  }) as typeof fetch;
  return { fetcher, headers };
}

const token = async () => "fixture-token";

const clients: Record<string, (url: string, fetcher: typeof fetch) => () => Promise<unknown>> = {
  // The app's GitHub client reads through the shared conditional-read store, as it does at home.
  GitHub: (url, fetcher) => {
    const forge = new GitHubForge(
      { kind: "github", host: "github.com", dir: "" },
      { token, fetch: conditionalGets(fetcher), apiBaseUrl: url },
    );
    return () => forge.api.call("GET", "/repos/octo/meter/actions/runs?head_sha=abc&per_page=100");
  },
  GitLab: (url, fetcher) => {
    const client = new GitLabClient("gitlab.com", { token, fetch: fetcher, apiBaseUrl: url });
    return () => client.call("GET", "/projects/octo%2Fmeter/pipelines");
  },
  "Bitbucket Cloud": (url, fetcher) => {
    const client = new BitbucketClient("bitbucket.org", { token, fetch: fetcher, apiBaseUrl: url });
    return () => client.call("GET", "/repositories/octo/meter/pipelines");
  },
  "Bitbucket Data Center": (url, fetcher) => {
    const client = new DataCenterClient("bitbucket.example.com", {
      token,
      fetch: fetcher,
      serverUrl: url,
    });
    return () => client.call("GET", "/rest/api/latest/projects/OCTO/repos/meter/commits");
  },
};

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await close?.();
  close = undefined;
});

/**
 * `AbortSignal.timeout` on a clock the test moves, where an ordinary run's
 * load clock would count it (`requestDeadlinesOnLoadClock`).
 */
function deadlineClock() {
  let now = 0;
  let waiting: { at: number; controller: AbortController }[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    waiting.push({ at: now + ms, controller });
    return controller.signal;
  });
  return {
    advance(ms: number) {
      now += ms;
      const due = waiting.filter(({ at }) => at <= now);
      waiting = waiting.filter(({ at }) => at > now);
      for (const { controller } of due)
        controller.abort(
          new DOMException("The operation was aborted due to timeout", "TimeoutError"),
        );
    },
  };
}

/** Whether `pending` has settled, after the event loop has had its turn. */
async function settled(pending: Promise<unknown>): Promise<boolean> {
  let done = false;
  pending.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

describe("a request to where the project lives ends at its time limit", () => {
  for (const [name, client] of Object.entries(clients)) {
    for (const stall of ["no-answer", "body-never-ends"] as const) {
      it(`${name}: a host that ${stall === "no-answer" ? "never answers" : "never finishes the body"} fails as transient at ${LIMIT_MS / 1000} seconds`, async () => {
        const clock = deadlineClock();
        const host = await stallingHost(stall);
        close = host.close;
        const { fetcher, headers } = watchedFetch();
        const pending = client(host.url, fetcher)();
        pending.catch(() => {});
        await host.requested;
        if (stall === "body-never-ends") await headers;

        await expectTransientAtLimit(pending, clock);
      });
    }
  }
});

/** A request still pending just before its limit, and failed as transient at it. */
async function expectTransientAtLimit(
  pending: Promise<unknown>,
  clock: ReturnType<typeof deadlineClock>,
) {
  clock.advance(LIMIT_MS - 1);
  expect(await settled(pending)).toBe(false);
  clock.advance(1);
  const failure = await pending.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(failure).toBeInstanceOf(ForgeError);
  expect((failure as ForgeError).failure).toBe("transient");
  // The limit's own words, not a cut-off body that failed to parse.
  expect((failure as ForgeError).message).toContain(`within ${LIMIT_MS / 1000} seconds`);
}

// The incident's condition: the request's own abort no longer reaches the
// stuck read, so only the race on the answer and on its body can end it.
const deafFetches: Record<string, typeof fetch> = {
  "never answers": (() => new Promise<Response>(() => {})) as typeof fetch,
  "never finishes the body, and its cancel never settles": (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"workflow_runs":['));
        },
        pull: () => new Promise<void>(() => {}),
        cancel: () => new Promise<void>(() => {}),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch,
};

describe("a request that ignores its abort still ends at its time limit", () => {
  for (const [name, client] of Object.entries(clients)) {
    for (const [stall, fetcher] of Object.entries(deafFetches)) {
      it(`${name}: a request that ${stall} fails as transient at ${LIMIT_MS / 1000} seconds`, async () => {
        const clock = deadlineClock();
        const pending = client("http://127.0.0.1:9", fetcher)();
        pending.catch(() => {});
        await new Promise((resolve) => setImmediate(resolve));
        await expectTransientAtLimit(pending, clock);
      });
    }
  }
});

// Intent (INA-167): a request that never reached the host says why, on every
// provider; "fetch failed" alone hid a network fault for hours.
describe("a failed request names its cause", () => {
  for (const [name, client] of Object.entries(clients)) {
    it(`${name}: a refused connection`, async () => {
      const host = await stallingHost("no-answer");
      await host.close();
      const { port } = new URL(host.url);
      await expect(client(host.url, fetch)()).rejects.toMatchObject({
        failure: "transient",
        message: expect.stringContaining(
          `fetch failed: connect ECONNREFUSED 127.0.0.1:${port}`,
        ) as string,
      });
    });

    it(`${name}: a connect timeout`, async () => {
      // As Electron's fetch rejected with IPv6 lookups unanswered.
      const cause = Object.assign(
        new Error("Connect Timeout Error (attempted address: api.git.test:80, timeout: 10000ms)"),
        { name: "ConnectTimeoutError", code: "UND_ERR_CONNECT_TIMEOUT" },
      );
      const fetcher = async () => {
        throw new TypeError("fetch failed", { cause });
      };
      await expect(client("http://api.git.test", fetcher)()).rejects.toThrow(
        "fetch failed: Connect Timeout Error (attempted address: api.git.test:80, timeout: 10000ms) (UND_ERR_CONNECT_TIMEOUT)",
      );
    });

    it(`${name}: every address refused`, async () => {
      const cause = Object.assign(
        new AggregateError([
          new Error("connect ECONNREFUSED 2001:db8::1:443"),
          new Error("connect ECONNREFUSED 192.0.2.1:443"),
        ]),
        { code: "ECONNREFUSED" },
      );
      const fetcher = async () => {
        throw new TypeError("fetch failed", { cause });
      };
      await expect(client("http://api.git.test", fetcher)()).rejects.toThrow(
        "fetch failed: connect ECONNREFUSED 2001:db8::1:443; connect ECONNREFUSED 192.0.2.1:443",
      );
    });
  }
});
