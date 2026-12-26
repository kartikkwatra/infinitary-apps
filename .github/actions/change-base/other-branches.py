"""Name the commits on stdin that another branch of this repository pushed for its own check.

A branch built on a batch's or a practice version skips its other steps only
when the batch's run is sure to check it: a held batch's fix, or a change the
batch line told to rebuild on that version. Each of those adds only its own
commits over the version. A new change started on another change's approved
version, which itself sits on a batch's or practice version, carries that
change's commits too, and nothing makes the batch check it before its own
approval, so it runs every step. GitHub's record of ci.yml's runs tells the
two apart: every push of a task branch starts a run naming its head, so a
commit another branch's run named is that branch's work.

Reads the candidate commits, one full id per line, from stdin, and prints
`<commit> <branch>` for each one a ci.yml run of this repository named from a
branch other than OWN_BRANCH, the default branch or a batch branch. Exits 3
with a warning when the runs cannot all be read within the deadline, or when
there are more candidates than it reads, so the branch check runs every step.

With --size-passed it finds where the size headroom starts instead: given the
commits under the branch's newest, newest first, it prints `<commit> <branch>`
for the first one that another branch pushed and whose own check let its size
through, and nothing when there is none. The check let it through when its
size headroom succeeded, or when its code checks passed with that step skipped,
as they do on a held batch's fix or a told rebuild, whose growth the check
leaves to the batch. A failed or unfinished check lets nothing through, so its
growth still counts against the branch above it. It looks at the newest MOST
commits alone.
"""

import json
import os
import sys
import threading
import urllib.parse
import urllib.request

BATCH_PREFIX = "infinitary-batch/"
# The push's code checks job and its size headroom step, as ci.yml names them.
CODE_CHECKS = "Branch push · Code checks (Linux)"
SIZE_STEP = "Size headroom"
# A fix or a told rebuild adds a few commits; one past this reads as another
# change's work, rather than a slow search every job waits on.
MOST = 30
# Every job of the branch check waits on this step, as on earlier-versions.py,
# whose deadline it shares. BATCH_RUNS_DEADLINE_SECONDS shortens it in tests.
DEADLINE_SECONDS = float(os.environ.get("BATCH_RUNS_DEADLINE_SECONDS", "20"))


def reader():
    api = os.environ.get("GITHUB_API_URL", "https://api.github.com")
    repository = os.environ["GITHUB_REPOSITORY"]
    token = os.environ.get("BATCH_RUNS_TOKEN", "")

    def read(path, query):
        request = urllib.request.Request(
            f"{api}/repos/{repository}/actions/{path}?{urllib.parse.urlencode(query)}",
            headers={"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"},
        )
        if token:
            request.add_header("Authorization", f"Bearer {token}")
        with urllib.request.urlopen(request, timeout=DEADLINE_SECONDS) as answer:
            return json.load(answer)

    return read


def other_runs(read, commit):
    """The ci.yml runs of `commit` from another task branch of this repository."""
    own = {os.environ.get("OWN_BRANCH", ""), os.environ.get("DEFAULT_BRANCH") or "main"}
    listed = read("workflows/ci.yml/runs", {"head_sha": commit, "per_page": "100"})["workflow_runs"]
    return [
        run
        for run in listed
        if run.get("head_sha") == commit
        and (run.get("head_repository") or {}).get("full_name") == os.environ["GITHUB_REPOSITORY"]
        and (run.get("head_branch") or "") not in own
        and not (run.get("head_branch") or "").startswith(BATCH_PREFIX)
    ]


def named_by_others(read, candidates):
    return [f"{commit} {runs[0]['head_branch'] or ''}" for commit in candidates if (runs := other_runs(read, commit))]


def let_through(read, run):
    jobs = read(f"runs/{run['id']}/jobs", {"per_page": "100"})["jobs"]
    for job in jobs:
        if job.get("name") != CODE_CHECKS:
            continue
        for step in job.get("steps") or []:
            if step.get("name") == SIZE_STEP:
                return step.get("conclusion") == "success" or (
                    step.get("conclusion") == "skipped" and job.get("conclusion") == "success"
                )
    return False


def size_passed(read, candidates):
    for commit in candidates[:MOST]:
        # Only a push measures its branch as a change: a request by hand that
        # asks for no branch check skips the size headroom and still passes.
        pushes = [run for run in other_runs(read, commit) if run.get("event") == "push"]
        for run in pushes:
            if let_through(read, run):
                return [f"{commit} {run['head_branch']}"]
        if pushes:
            print(
                f"::notice title=Size of the change below::Commit {commit}, which branch "
                f"{pushes[0]['head_branch']} pushed, has not passed the size headroom on its own check, so its "
                "lines count as this branch's. Run this check again once that one has passed.",
                file=sys.stderr,
            )
    return []


def main():
    size_only = sys.argv[1:] == ["--size-passed"]
    unread = (
        "so the size headroom counts every line since the change's base"
        if size_only
        else "so this check runs every step"
    )
    candidates = [line.strip() for line in sys.stdin if line.strip()]
    if len(candidates) > MOST and not size_only:
        print(
            f"::warning title=Another change's work::This branch adds {len(candidates)} commits over the "
            f"version it is built on, more than the {MOST} this check reads, so it runs every step.",
            file=sys.stderr,
        )
        sys.exit(3)
    found = {}

    def run():
        try:
            found["named"] = (size_passed if size_only else named_by_others)(reader(), candidates)
        except Exception as error:  # noqa: BLE001 - any failure takes the stricter reading above
            found["error"] = error

    # A daemon thread, so a read still arriving at the deadline is abandoned
    # when the script exits rather than holding the step open.
    worker = threading.Thread(target=run, daemon=True)
    worker.start()
    worker.join(DEADLINE_SECONDS)
    if "named" not in found:
        reason = found.get("error") or f"no answer within {DEADLINE_SECONDS:g} seconds"
        print(
            f"::warning title=Branch runs unread::Could not read whose checks named this branch's commits "
            f"({reason}), {unread}.",
            file=sys.stderr,
        )
        sys.exit(3)
    for line in found["named"]:
        print(line)


main()
