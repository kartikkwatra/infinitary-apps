import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SECONDARY_ANSWERED,
  SECONDARY_BODY,
  SECONDARY_HEADERS,
} from "../../../../../tests/helpers/githubRateLimitAnswers";
import { ForgeAllowanceSpent, ForgeError } from "../../forge";
import { GitHubForge } from "./githubForge";

/**
 * INF-16087: GitHub refuses a call for its secondary limit with a 403 or
 * 429 while calls are left, so the app typed it as a permission refusal or
 * a refused call, and a run watch that met one ended at once as unreadable.
 * GitHub's rate-limit page says to wait for its retry-after, otherwise
 * until its reset when no calls are left, and otherwise at least a minute.
 * The clock stands at the recorded answer's Date header.
 */
const ANSWERED = SECONDARY_ANSWERED;
const RUN = 18_993_001_244;

function forgeAnswering(status: number, headers: Record<string, string>, body: string) {
  return new GitHubForge(
    { kind: "github", host: "github.com", owner: "kunchenguid", name: "infinitary", dir: "/r" },
    {
      token: async () => "gho_fixture_owned_by_app",
      apiBaseUrl: "https://api.github.com",
      fetch: (async () => new Response(body, { status, headers })) as typeof fetch,
    },
  );
}

const refusal = (forge: GitHubForge) =>
  forge.workflows.run(RUN).then(
    () => undefined,
    (error: unknown) => error,
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ANSWERED);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("GitHub's rate-limit refusals (INF-16087)", () => {
  it("types the secondary limit with calls left as a wait of a minute, not a permission refusal", async () => {
    const caught = await refusal(forgeAnswering(403, SECONDARY_HEADERS, SECONDARY_BODY));
    expect(caught).toBeInstanceOf(ForgeAllowanceSpent);
    expect(caught).toMatchObject({
      failure: "permission",
      resetAt: ANSWERED + 60_000,
      message: `GitHub answered 403 to GET /repos/kunchenguid/infinitary/actions/runs/${RUN}: You have exceeded a secondary rate limit. Please wait a few minutes before you try again.`,
    });
  });

  it("types the same refusal as a 429 as the same wait", async () => {
    const caught = await refusal(forgeAnswering(429, SECONDARY_HEADERS, SECONDARY_BODY));
    expect(caught).toBeInstanceOf(ForgeAllowanceSpent);
    expect(caught).toMatchObject({ failure: "permission", resetAt: ANSWERED + 60_000 });
  });

  it("waits until the retry-after GitHub names, in seconds or as a date", async () => {
    const seconds = await refusal(
      forgeAnswering(403, { ...SECONDARY_HEADERS, "retry-after": "90" }, SECONDARY_BODY),
    );
    expect(seconds).toMatchObject({ resetAt: ANSWERED + 90_000 });
    const dated = await refusal(
      forgeAnswering(
        429,
        { ...SECONDARY_HEADERS, "retry-after": "Thu, 29 Sep 2022 12:58:19 GMT" },
        SECONDARY_BODY,
      ),
    );
    expect(dated).toMatchObject({ resetAt: Date.parse("2022-09-29T12:58:19Z") });
  });

  it("waits for the later of the retry-after and the reset when no calls are left", async () => {
    const caught = await refusal(
      forgeAnswering(
        403,
        {
          ...SECONDARY_HEADERS,
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1664458519",
          "retry-after": "30",
        },
        SECONDARY_BODY,
      ),
    );
    expect(caught).toMatchObject({
      resetAt: Date.parse("2022-09-29T13:35:19Z"),
      message: expect.stringContaining("(the hourly allowance is spent)"),
    });
  });

  it("keeps a 403 that refuses what was asked, with calls left, a permission refusal", async () => {
    const caught = await refusal(
      forgeAnswering(
        403,
        { ...SECONDARY_HEADERS, "x-ratelimit-resource": "core" },
        JSON.stringify({
          message: "Resource not accessible by integration",
          documentation_url:
            "https://docs.github.com/rest/actions/workflow-runs#get-a-workflow-run",
        }),
      ),
    );
    expect(caught).toBeInstanceOf(ForgeError);
    expect(caught).not.toBeInstanceOf(ForgeAllowanceSpent);
    expect(caught).toMatchObject({ failure: "permission" });
  });

  it("gives a raw API answer the seconds a retry-after date names", async () => {
    const forge = forgeAnswering(
      429,
      { ...SECONDARY_HEADERS, "retry-after": "Thu, 29 Sep 2022 12:58:19 GMT" },
      SECONDARY_BODY,
    );
    const answer = await forge.api.call("GET", `/repos/kunchenguid/infinitary/actions/runs/${RUN}`);
    expect(answer).toMatchObject({ status: 429, retryAfterSeconds: 180 });
  });
});
