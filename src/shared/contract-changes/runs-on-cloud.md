A project's `runsOn` and a task's own `runs_on_ask` may name `cloud`, a cloud sandbox at whichever connected account takes the task, and `inf:devices:runs-on` takes the same word.
A project's `runsIn` then names only a place on a computer, and `cloud` in a saved `runsIn` is read as `runsOn`.
`inf:repos:configure` still takes `runsIn: "cloud"`, which sets Runs on.
A card's host button may carry two new operations: `allow-cloud`, the person's yes to a project's code going to one cloud account, and `cloud-to-computer`, which starts the tasks it lists on a computer.

A view without this change gets such a project with `runsOn: null` and `runsIn: "cloud"`, as it was before, and a place on a computer it saves for that project's Runs in also takes the project out of the cloud.
Its card draws both buttons without what they do, and the click acts at the home.
A task's Runs on row reaches every view as its label and source, already worded by the home.
A computer that runs work gets no task that runs in a cloud sandbox, so it reads neither word.
A home without this change refuses `cloud` in `inf:devices:runs-on` and changes nothing, and a newer window offers it there no Cloud sandbox in Runs on.
