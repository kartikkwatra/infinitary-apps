import { describe, expect, it } from "vitest";
import {
  type HookedClient,
  readJobsInShorterPages,
  waitOutGitHub,
} from "../scripts/github-patience.mjs";
import { refusedOnRerun, withPagedJobs } from "./helpers/pagedJobs";

type Wrapper = Parameters<HookedClient["hook"]["wrap"]>[1];

/**
 * Release run 47240127936, Alpha from main run 117: its resolve job read main
 * run 47237761277's jobs, GitHub answered 502 "Server Error" during its own
 * Actions incident, and github-script, sent with no retries, failed the cut.
 * The request and answer below are the ones its log printed.
 */
const jobs = {
  method: "GET",
  url: "/repos/{owner}/{repo}/actions/runs/{run_id}/jobs",
  owner: "infinitary-labs",
  repo: "infinitary-apps",
  run_id: 47237761277,
  filter: "latest",
  per_page: 100,
};
const jobsUrl =
  "https://api.github.com/repos/infinitary-labs/infinitary-apps/actions/runs/47237761277/jobs?filter=latest&per_page=100";
/** Octokit's RequestError as github-script printed it; a lost connection comes as status 500. */
const answer = (status: number, message: string, method = "GET", url = jobsUrl) =>
  Object.assign(new Error(message), {
    name: "HttpError",
    status,
    request: { method, url },
    response: { status, url, data: { message } },
  });
const listed = {
  status: 200,
  data: { total_count: 29, jobs: [{ name: "Main push · Start the alpha cut" }] },
};

/** The patience installed on a client, sent the way Octokit sends a request through it. */
function installed() {
  let wrapper: Wrapper | undefined;
  let clock = 0;
  const pauses: number[] = [];
  const lines: string[] = [];
  waitOutGitHub(
    {
      hook: {
        wrap: (name, wrap) => {
          expect(name).toBe("request");
          wrapper = wrap;
        },
      },
    },
    {
      pause: async (ms) => {
        pauses.push(ms);
        clock += ms;
      },
      now: () => clock,
      log: (line) => lines.push(line),
    },
  );
  const send = (
    answers: Array<Error | typeof listed>,
    options: Record<string, unknown> & { method: string; url: string } = jobs,
  ) => {
    const asked: number[] = [];
    const request = async () => {
      asked.push(clock);
      const next = answers.length > 1 ? answers.shift() : answers[0];
      if (next instanceof Error) throw next;
      return next;
    };
    if (!wrapper) throw new Error("waitOutGitHub installed no request wrapper.");
    return { result: wrapper(request, options), asked };
  };
  return { send, pauses, lines };
}

describe("a release step's GitHub reads wait out GitHub not answering", () => {
  it("asks again 30 seconds after each server error and returns GitHub's answer", async () => {
    const { send, pauses, lines } = installed();
    const read = send([answer(502, "Server Error"), answer(502, "Server Error"), listed]);
    await expect(read.result).resolves.toBe(listed);
    expect(read.asked).toEqual([0, 30_000, 60_000]);
    expect(pauses).toEqual([30_000, 30_000]);
    expect(lines).toEqual([
      `GitHub gave HTTP 502 for GET ${jobsUrl} after 0s; it is not answering, so the read is tried again in 30s.`,
      `GitHub gave HTTP 502 for GET ${jobsUrl} after 30s; it is not answering, so the read is tried again in 30s.`,
    ]);
  });

  it.each([
    [500, "fetch failed"],
    [503, "Service Unavailable"],
    [504, "Gateway Timeout"],
    [408, "Request Timeout"],
    [429, "Too Many Requests"],
  ])("waits out HTTP %i (%s)", async (status, message) => {
    const { send } = installed();
    const read = send([answer(status, message), listed]);
    await expect(read.result).resolves.toBe(listed);
    expect(read.asked).toEqual([0, 30_000]);
  });

  it("fails 30 minutes after the read began, naming the read", async () => {
    const { send, pauses } = installed();
    const read = send([answer(502, "Server Error")]);
    await expect(read.result).rejects.toThrow(
      `GitHub still gave HTTP 502 for GET ${jobsUrl} after 1800s of waiting; it is not answering.`,
    );
    // Asked at 0s and every 30s through 1800s.
    expect(read.asked).toHaveLength(61);
    expect(pauses).toHaveLength(60);
  });

  it.each([
    [401, "Bad credentials"],
    [403, "Resource not accessible by integration"],
    [404, "Not Found"],
    [422, "Unprocessable Entity"],
  ])("fails at once on HTTP %i (%s), an answer about the read", async (status, message) => {
    const { send, pauses } = installed();
    const refusal = answer(status, message);
    const read = send([refusal, listed]);
    await expect(read.result).rejects.toBe(refusal);
    expect(read.asked).toEqual([0]);
    expect(pauses).toEqual([]);
  });

  it("sends a write once, since a server error does not say whether GitHub took it", async () => {
    const { send, pauses } = installed();
    const dispatchUrl =
      "https://api.github.com/repos/infinitary-labs/infinitary-apps/actions/workflows/release.yml/dispatches";
    const lost = answer(502, "Server Error", "POST", dispatchUrl);
    const dispatch = send([lost, listed], {
      method: "POST",
      url: "/repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches",
      owner: "infinitary-labs",
      repo: "infinitary-apps",
      workflow_id: "release.yml",
      ref: "main",
    });
    await expect(dispatch.result).rejects.toBe(lost);
    expect(dispatch.asked).toEqual([0]);
    expect(pauses).toEqual([]);
  });
});

const rerun = { run_id: 52654949307, attempt_number: 2, per_page: 100 };
const jobMethods = {
  rest: { actions: { listJobsForWorkflowRunAttempt: "jobs of an attempt" } },
};

// Batch #3274's run 52303939541 and batch #3569's run 52654949307: once a
// failed job had run again, GitHub refused every page of 100 of the run's
// jobs, and the steps that asked for nothing shorter failed or waited out
// their patience.
describe("a run's jobs GitHub refuses a hundred at a time", () => {
  it("are read at once in shorter pages, with no wait", async () => {
    const { github, asked } = withPagedJobs(
      jobMethods,
      Array.from({ length: 94 }, (_, at) => at + 1),
      refusedOnRerun,
    );
    waitOutGitHub(github, {
      pause: async () => {
        throw new Error("The read waited, though GitHub gives the shorter pages.");
      },
      log: () => {},
    });
    await expect(github.paginate("jobs of an attempt", rerun)).resolves.toHaveLength(94);
    expect(asked).toEqual([
      "/runs/52654949307/attempts/2/jobs?per_page=100",
      "/runs/52654949307/attempts/2/jobs?per_page=50&page=1",
      "/runs/52654949307/attempts/2/jobs?per_page=50&page=2",
    ]);
  });

  it("fail the read 30 minutes on when GitHub refuses the shortest pages too", async () => {
    const { github, asked } = withPagedJobs(jobMethods, [1], () => true);
    let clock = 0;
    waitOutGitHub(github, {
      pause: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      log: () => {},
    });
    await expect(github.paginate("jobs of an attempt", rerun)).rejects.toThrow(
      "GitHub still gave HTTP 502 for GET https://api.github.com/repos/infinitary-labs/infinitary-apps/actions/runs/52654949307/attempts/2/jobs?per_page=25&page=1 after 1800s of waiting; it is not answering.",
    );
    expect(asked.slice(0, 4).map((url) => url.split("?")[1])).toEqual([
      "per_page=100",
      "per_page=50&page=1",
      "per_page=25&page=1",
      "per_page=25&page=1",
    ]);
  });

  /**
   * The rule: a step that lists a run's jobs gets every job once, in order, or
   * its read fails, however many jobs the run has and from whichever page on
   * GitHub refuses each length ("every job of the run is still read, and a
   * list that stays unreadable still fails").
   *
   * A bounded check: every run of 0 to 201 jobs, with GitHub refusing pages of
   * 100, of 50 and of 25 each from any page on, or never.
   */
  it("are each read once and in order, or the read fails, for every run of up to 201 jobs", async () => {
    let read = 0;
    let failed = 0;
    for (let count = 0; count <= 201; count++) {
      const every = Array.from({ length: count }, (_, at) => at + 1);
      const pages = (perPage: number) => Math.max(1, Math.ceil(count / perPage));
      for (let hundreds = 1; hundreds <= pages(100) + 1; hundreds++)
        for (let fifties = 1; fifties <= pages(50) + 1; fifties++)
          for (let shortest = 1; shortest <= pages(25) + 1; shortest++) {
            const refusedFrom = new Map([
              [100, hundreds],
              [50, fifties],
              [25, shortest],
            ]);
            const { github } = withPagedJobs(
              jobMethods,
              every,
              (perPage, page) => page >= Number(refusedFrom.get(perPage)),
            );
            readJobsInShorterPages(github, { log: () => {} });
            const listed = await github.paginate("jobs of an attempt", rerun).catch(() => null);
            // GitHub gives the whole list when some length reaches past the last page.
            const given = hundreds > pages(100) || fifties > pages(50) || shortest > pages(25);
            if (listed) read++;
            else failed++;
            if (given ? listed?.join() !== every.join() : listed !== null)
              throw new Error(
                `${count} jobs, refused from page ${hundreds} of 100, ${fifties} of 50 and ${shortest} of 25: read ${listed}`,
              );
          }
    }
    expect({ read, failed }).toEqual({ read: 7_162, failed: 5_211 });
  });
});
