# A batch's jobs by name

A batch record takes an optional `jobs`: the names of the jobs the project's last finished batch ran, where no check names its workflow - GitLab's jobs, Bitbucket Pipelines' steps and GitHub's checks no workflow owns.
A batch hold's `notStarted` names such a job too, beside each workflow that never started and each check that was skipped.

A home without the change sends no `jobs`, and a view shows nothing of it.
A view without the change ignores `jobs`, and shows a job in `notStarted` as it shows a workflow there.
