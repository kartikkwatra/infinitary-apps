/**
 * How a release or batch step's GitHub reads wait out GitHub not answering:
 * 30 seconds between tries, for up to 30 minutes a read, the patience of the
 * phone job's reads (scripts/phone-order.ts), since GitHub has answered server
 * errors for over twenty minutes during its own incidents.
 */
const GITHUB_PATIENCE = { pauseMs: 30_000, patienceMs: 30 * 60_000 };

/**
 * Main's sort's patience (main.yml): 30 seconds between tries, for up to 10
 * minutes a read. A sort that fails runs main's full check, which ends later
 * than 10 minutes of waiting would, so the sort waits that long first.
 */
export const SORT_PATIENCE = { pauseMs: 30_000, patienceMs: 10 * 60_000 };

/** A server error, a timeout or GitHub asking to slow down: none of them is an answer about what was read. */
const notAnswering = (status) => status >= 500 || status === 408 || status === 429;

/** A run's job list, of its newest attempt or a named one, by its address as Octokit's `paginate` sends it. */
const JOB_LIST = /\/actions\/runs\/\d+\/(?:attempts\/\d+\/)?jobs$/;

/** The fewest jobs a page is cut to: a rerun's page of 25 took GitHub 5 of the 10 seconds it allows an answer. */
const FEWEST_JOBS = 25;

/**
 * The address that reads a run's jobs on from the first job of the page at
 * `address`, in pages half as long; null for any other read and for a page
 * that is not cut further.
 */
function halfPage(address) {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  const half = Number(url.searchParams.get("per_page")) / 2;
  if (!JOB_LIST.test(url.pathname) || !Number.isInteger(half) || half < FEWEST_JOBS) return null;
  url.searchParams.set("per_page", String(half));
  url.searchParams.set("page", String(2 * Number(url.searchParams.get("page") ?? 1) - 1));
  return url.href;
}

/**
 * Make `github.paginate` read a run's jobs in shorter pages when GitHub answers
 * a page of them with a server error. GitHub gives up on an answer after about
 * ten seconds, and a run's second and later attempts take it longer: it
 * refused every page of 100 or 80 of batch run 52654949307's 94 jobs, for as
 * long as it was asked, and gave pages of 60 and fewer. The answer's own link
 * to the next page keeps the shorter length, so `paginate` still reads every
 * job; a step that reads one page without `paginate` gets a short one.
 */
export function readJobsInShorterPages(github, { log = (line) => console.log(line) } = {}) {
  github.hook.wrap("request", async (request, options) => {
    for (;;) {
      try {
        return await request(options);
      } catch (error) {
        const url = options.method === "GET" && error?.status >= 500 ? halfPage(options.url) : null;
        if (!url) throw error;
        log(`GitHub gave HTTP ${error.status} for GET ${options.url}; the run's jobs are read on in shorter pages, from ${url}.`);
        // Octokit hands every wrapper this one object and drops what a wrapper
        // passes on instead, so only a change to it reaches GitHub past the
        // wrappers github-script adds first.
        options.url = url;
      }
    }
  });
}

/**
 * Make every read an actions/github-script step's client sends wait out GitHub
 * not answering, each wait named in the log, until the read's patience runs
 * out. github-script sends each request once unless its `retries` input is set,
 * and then waits only seconds, so one 502 during a GitHub incident failed an
 * alpha's resolve job (release run 47240127936). Octokit reports a lost
 * connection as status 500, so that is waited out too. Any other answer, such
 * as a 404, fails at once, and a write is sent once: a server error does not
 * say whether GitHub took it. A run's job list is waited for only once GitHub
 * refused its shorter pages too (readJobsInShorterPages).
 */
export function waitOutGitHub(
  github,
  {
    patience = GITHUB_PATIENCE,
    pause = (ms) => new Promise((done) => setTimeout(done, ms)),
    now = Date.now,
    log = (line) => console.log(line),
  } = {},
) {
  // Added first, so it runs inside the wait: Octokit runs the wrapper added last first.
  readJobsInShorterPages(github, { log });
  github.hook.wrap("request", async (request, options) => {
    const read = options.method === "GET" || options.method === "HEAD";
    const started = now();
    for (;;) {
      try {
        return await request(options);
      } catch (error) {
        if (!read || !notAnswering(error?.status)) throw error;
        const what = `${options.method} ${error.request?.url ?? options.url}`;
        const elapsed = now() - started;
        const waited = Math.round(elapsed / 1000);
        if (elapsed >= patience.patienceMs)
          throw new Error(`GitHub still gave HTTP ${error.status} for ${what} after ${waited}s of waiting; it is not answering.`, { cause: error });
        log(`GitHub gave HTTP ${error.status} for ${what} after ${waited}s; it is not answering, so the read is tried again in ${patience.pauseMs / 1000}s.`);
        await pause(patience.pauseMs);
      }
    }
  });
}
