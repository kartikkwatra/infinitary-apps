# A read of many runs

`infinitary-forge-axi workflow` takes `--run-id` up to 50 times and reads those runs together (`docs/forge.md`, "Reading many runs together").
Its template says so in `--run-id`'s placeholder, so a crewmate reads it before its first call.

The answer holds `count` and `runs`, each run with the fields its own read gives.
A run that could not be read has its `run_id` and the words why in `result`.
`not_shown` names the runs left out of an answer that grew too long.
Its help names one failed job's log to read, and past what a shell shows whole it names a file to send the answer to.
