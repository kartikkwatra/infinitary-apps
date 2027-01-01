import type { GitHubStub } from "./githubStubTypes";

/**
 * The stand-in's running measurement runs (`GitHubStub.serveWorkflowEvidence` with
 * `running`): run 10 on the default branch and run 11 on the branch `ownBranch` names when
 * asked, neither with a job yet.
 */
export function runningRuns() {
  let running: Parameters<GitHubStub["serveWorkflowEvidence"]>[1];
  return {
    set: (next: typeof running) => {
      running = next;
    },
    /** Answers a read of a running run through `send`, and says whether it did. */
    answer(rest: string, run: { html_url: string }, send: (status: number, json: unknown) => void) {
      if (!running) return false;
      if (rest === "/actions/runs/10/jobs" || rest === "/actions/runs/11/jobs")
        send(200, { jobs: [], total_count: 0 });
      else if (rest === "/actions/runs/10")
        send(200, { ...run, status: "in_progress", conclusion: null });
      else if (rest === "/actions/runs/11")
        send(200, {
          ...run,
          id: 11,
          status: "in_progress",
          conclusion: null,
          head_branch: running.ownBranch(),
          html_url: run.html_url.replace(/10$/, "11"),
        });
      else return false;
      return true;
    },
  };
}
