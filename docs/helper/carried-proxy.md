# The proxy a background program uses

launchd,
systemd and Task Scheduler start `<app> run` and `<app> work run` with their own environment,
never that of the window or command that asked.
So whatever starts one of them first keeps the proxy it was started with,
and the program takes it up as it starts (`src/core/helper/carriedProxy.ts`),
before it makes a request or starts another program.
The first mate,
its crew's commands and every other program the app starts then have it from `hostEnv()`.

- **A closed list.**
  `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY`, in capitals or small letters, and `NODE_USE_ENV_PROXY`.
  No other variable crosses.
- **An owner-only file, never the agent's own definition.**
  A proxy address can hold a password,
  `launchctl print` and `systemctl show` say what a definition sets,
  and Task Scheduler could take it only on a command line.
  `carried-proxy.json` sits in the data folder for `<app> run`, and in the work folder for `<app> work run`.
  No failure to read or write it says a value.
- **Exactly what was kept.**
  The names kept replace every listed name the service manager itself holds.
  With none kept,
  the service manager's own stay,
  so `systemctl --user import-environment` still works.
- **Loopback stays direct.**
  With a proxy address,
  `127.0.0.1`,
  `localhost` and `::1` join the no-proxy list,
  as for a proxy from Claude Code's settings (`src/core/loopbackDirect.ts`).
- **The app's own requests** follow it only with `NODE_USE_ENV_PROXY=1`, Node's own rule, and Amazon Bedrock's never do.
- **Only a program its service manager started takes it up.**
  One started by hand has its own terminal's environment.

## Which start decides

- The window's start of the command, `start-at-boot`, and a join each keep their own proxy, and one with none clears the earlier one.
- A start at login, a restart after a failure and an update on a computer that runs work keep nothing, so they use the last one kept.
- The first start after the app updates itself on a Mac or Windows keeps the earlier proxy even with none of its own:
  its installer opens the new window without the environment the person started the old one with.
  The app takes no part in an upgrade the person runs, such as Homebrew's, so a start without a proxy after one clears it like any other.
- A first mate that moves to a computer that runs work, or joins the work beside it, keeps its own proxy in the data folder.
  The work's file stays in the work folder while its service may still start again,
  and is deleted at the hand-over's last step (`finishHandOver`).
- `start-at-boot --off`, letting the command's agent go and leaving a joined computer take the file away.
- A window that opens beside a program already running changes nothing, and does not say that its own proxy differs.

A project's container gets only its listed variables (`docs/worker-environments.md`),
and a task's browser goes through its connection guard (`docs/task-browser.md`),
so neither uses this proxy.
A proxy only in a shell's startup files is not read.

`carriedProxy.bounded.test.ts` checks which proxy a program gets over every order of its listed starts,
and `tests/e2e/window-starts-run.spec.ts` that a crewmate's command has it.
