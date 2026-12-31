# A step's own session

GitHub's hosted Linux machines keep the runner's own programs in one process group and session with every step.
So a test there that hangs up,
stops or kills its own process group (`kill(0, …)`),
or a hang-up the kernel sends that group,
ends the runner:
no time limit fires,
the job stays for about an hour and its log answers 404 (INF-16208,
where ten of 64 journey groups were lost that way).

Every Linux step that runs Vitest, Playwright or `pnpm check` therefore runs in a session of its own, through util-linux's `setsid --wait`, which passes on how its command ended.
A hung-up step fails at once with exit 129 and a killed one with 137, each with its log; a stopped one ends at its time limit, and the job's next steps run.

- `scripts/on-screen.sh` starts every journey command that way.
- Every other such step names `setsid --wait bash --noprofile --norc -eo pipefail {0}` as its `shell`, which keeps the pipefail of `shell: bash`.
- The browser tests put `setsid --wait` before the shell that gives them [one more try](stale-generated-files.md), so a hang-up ends that shell too and gets no second try.
- `.github/actions/batch-confirm`, which Macs run too, puts `setsid --wait` before its Linux command, since macOS has no `setsid`.
- A step whose tests run in a container (`share-page.yml`) needs none of this: its programs have process groups of their own.

A cancel and a time limit end such a step as they end any other: GitHub's runner signals the step's own process, then kills that process alone, never its group.

## Their time limits

A stopped test ends no other way, so each of these steps has a time limit near what its work takes, its own or its job's.
A group of the whole journey suite takes 15 to 31 minutes on Linux and ends at 60, a fresh-start group too; `pnpm check` takes three to five and a half and ends at 15.
The other steps' limits are in `docs/testing.md`, "Journey waits and check limits".

`tests/own-session-steps.test.ts` finds every such step in the workflows and actions, runs each one's script with a stand-in test that hangs up its own group, and holds each to its limit.
