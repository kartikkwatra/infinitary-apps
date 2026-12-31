"""Read the completed manual branch check whose scope covers this push."""

import json
import os
import re
import sys
import threading
import urllib.parse
import urllib.request

PREFIX = "Manual request · "
CODE = PREFIX + "Code checks (Linux)"
REQUIRED = {
    CODE,
    PREFIX + "Tests a change reaches (Linux)",
    PREFIX + "Build and critical path (Linux)",
    PREFIX + "Journeys list (Linux)",
}
MATRIX = (PREFIX + "Browser tests (Linux; group ", PREFIX + "Tests a change reaches (Linux; part ")


def covered(name):
    return name in REQUIRED or name.startswith(MATRIX)


def scope_passed(job, base, code_scope):
    if job["conclusion"] != "success":
        return False
    prefix = f"Full branch scope ({base}"
    if job["name"] == CODE:
        # The code checks also read current main and the size base. The other
        # jobs only need those two versions to have been recorded, not a match.
        scope = re.escape(f"Full branch scope ({code_scope}") if code_scope else (
            re.escape(prefix) + r" [0-9a-f]{40} [0-9a-f]{40}"
        )
    else:
        scope = re.escape(prefix)
    return any(
        step["conclusion"] == "success" and re.fullmatch(scope + r"\)", step["name"])
        for step in job["steps"]
    )


def jobs_of(read, path, **query):
    # Stand-in release jobs can take a full branch check past GitHub's page
    # size. Do not mistake its first page for all the jobs in the attempt.
    jobs = []
    total = None
    for page in range(1, 4):
        result = read(path, {**query, "per_page": 100, "page": page})
        if total is None:
            total = result["total_count"]
            if type(total) is not int or not 0 <= total <= 300:
                return None
        batch = result["jobs"]
        if result["total_count"] != total or len(batch) != min(100, total - len(jobs)):
            return None
        jobs.extend(batch)
        if len(jobs) == total:
            return jobs
    return None


def source(read, head, repository, scope, code_scope):
    runs = read("actions/workflows/ci.yml/runs", {
        "head_sha": head, "event": "workflow_dispatch", "status": "success", "per_page": 5,
    })["workflow_runs"]
    for run in runs:
        if not (
            run["head_sha"] == head
            and run["event"] == "workflow_dispatch"
            and run["status"] == "completed"
            and run["conclusion"] == "success"
            and run["head_repository"]["full_name"] == repository
            and type(run["id"]) is int and run["id"] > 0
            and type(run["run_attempt"]) is int and run["run_attempt"] > 0
        ):
            continue
        # An attempt's own jobs, not the latest job of each name across attempts:
        # a rerun of only some jobs cannot attest that it ran the whole check.
        attempt = f"{run['id']}/attempts/{run['run_attempt']}"
        jobs = jobs_of(read, f"actions/runs/{attempt}/jobs")
        if jobs is None:
            continue
        checked = [job for job in jobs if covered(job["name"])]
        names = {job["name"] for job in checked}
        if not REQUIRED <= names or not all(any(name.startswith(kind) for name in names) for kind in MATRIX):
            continue
        # A successful hold job can post a failing status, rather than failing
        # the run. Leave that attempt to the ordinary push check too.
        if any(job["name"].startswith(PREFIX + "Hold for ") and job["conclusion"] != "skipped" for job in jobs):
            continue
        if run["run_attempt"] > 1:
            # A failed-jobs rerun can miss just one matrix part, including
            # an extra part whose size is not known until the check runs.
            all_jobs = jobs_of(read, f"actions/runs/{run['id']}/jobs", filter="all")
            if all_jobs is None or any(
                covered(job["name"]) and job["name"] not in names for job in all_jobs
            ):
                continue
        if all(scope_passed(job, scope, code_scope) for job in checked):
            return attempt
    return ""


def main():
    repository = os.environ["GITHUB_REPOSITORY"]
    api = os.environ["GITHUB_API_URL"]
    token = os.environ["BATCH_RUNS_TOKEN"]

    def read(path, query):
        request = urllib.request.Request(
            f"{api}/repos/{repository}/{path}?{urllib.parse.urlencode(query)}",
            headers={"Accept": "application/vnd.github+json", "Authorization": f"Bearer {token}",
                     "X-GitHub-Api-Version": "2022-11-28"},
        )
        with urllib.request.urlopen(request, timeout=4) as answer:
            return json.load(answer)

    def unread():
        print("::warning title=Manual branch proof unread::This push runs its own checks.", file=sys.stderr, flush=True)

    # The socket timeout also allows a slow response that never finishes.
    def expire():
        unread()
        os._exit(1)

    timer = threading.Timer(5, expire)
    timer.daemon = True
    timer.start()
    try:
        print(source(read, os.environ["GITHUB_SHA"], repository, *sys.argv[1:]))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        unread()
        return 1
    finally:
        timer.cancel()
    return 0


if __name__ == "__main__":
    sys.exit(main())
