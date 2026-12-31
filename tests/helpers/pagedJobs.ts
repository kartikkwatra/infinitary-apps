import type { HookedClient } from "../../scripts/github-patience.mjs";

type Wrapper = Parameters<HookedClient["hook"]["wrap"]>[1];
type Asked = { run_id: number; attempt_number?: number; filter?: string; per_page: number };
type JobMethods = { listJobsForWorkflowRun?: unknown; listJobsForWorkflowRunAttempt?: unknown };
type Paginate = (method: never, parameters: never) => Promise<unknown[]>;

/**
 * GitHub refused the job list of batch run 52654949307's second attempt, 94
 * jobs, at 100 and at 80 a page with HTTP 502 "Server Error", and gave it at
 * 60, 50, 30, 25 and 10 (read on December 29, 2026).
 */
export const refusedOnRerun = (perPage: number) => perPage > 60;

/**
 * `client` with a run's jobs read over GitHub's pages: `paginate` asks for the
 * first page by its whole address and follows each answer's link to the next,
 * and a page `refuses` names answers 502. As in the pinned
 * actions/github-script, every request wrapper is handed the one options
 * object, whatever the wrapper outside it passes on.
 */
export function withPagedJobs<
  T extends { rest: { actions: JobMethods & object }; paginate?: Paginate },
>(client: T, jobs: unknown[], refuses: (perPage: number, page: number) => boolean) {
  const wrappers: Wrapper[] = [];
  const asked: string[] = [];
  const answer = async (url: string) => {
    asked.push(url.slice(url.indexOf("/runs/")));
    const at = new URL(url);
    const perPage = Number(at.searchParams.get("per_page"));
    const page = Number(at.searchParams.get("page") ?? 1);
    if (refuses(perPage, page))
      throw Object.assign(new Error("Server Error"), {
        name: "HttpError",
        status: 502,
        request: { method: "GET", url },
      });
    at.searchParams.set("page", String(page + 1));
    return {
      jobs: jobs.slice((page - 1) * perPage, page * perPage),
      link: page * perPage < jobs.length ? `<${at.href}>; rel="next"` : undefined,
    };
  };
  const { listJobsForWorkflowRun, listJobsForWorkflowRunAttempt } = client.rest.actions;
  const github = {
    ...client,
    paginate: async (method: unknown, parameters: Asked) => {
      if (method !== listJobsForWorkflowRun && method !== listJobsForWorkflowRunAttempt)
        return client.paginate?.(method as never, parameters as never);
      const { run_id, attempt_number, filter, per_page } = parameters;
      let url: string | undefined =
        `https://api.github.com/repos/infinitary-labs/infinitary-apps/actions/runs/${run_id}` +
        `${attempt_number ? `/attempts/${attempt_number}` : ""}/jobs?${filter ? `filter=${filter}&` : ""}per_page=${per_page}`;
      const listed: unknown[] = [];
      while (url) {
        const options = { method: "GET", url };
        const send = wrappers.reduce<() => Promise<unknown>>(
          (inner, wrapper) => () => wrapper(inner, options),
          () => answer(options.url),
        );
        const { jobs: some, link } = (await send()) as Awaited<ReturnType<typeof answer>>;
        listed.push(...some);
        url = /<([^>]+)>;\s*rel="next"/.exec(link ?? "")?.[1];
      }
      return listed;
    },
    hook: {
      wrap: (_name: "request", wrapper: Wrapper) => {
        wrappers.push(wrapper);
      },
    },
  };
  return { github, asked };
}
