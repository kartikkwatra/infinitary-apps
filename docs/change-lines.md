# Setting changes in line

Setting changes run one at a time, in the order asked, so each reads what the one before it saved and each Activity line names one change.
No change that waits on something outside this computer's own saved settings holds the rest for good.

## The lines

`ChangeLines` (`src/core/dispatcher/changeLines.ts`) holds a line per place a change waits on.

- A change of this computer's own settings, a direction's Keep included, waits in this computer's line.
- A change that another computer must answer,
  such as its account's name, its commit identity or its built-in Tailscale,
  waits only behind that computer's others.
- Delete outside words now and the length kept files stay ask every computer in reach, so each has a line.
- A kept job's Check and Remove run its own command, so each job has a line.
- Refresh and Check for new models save no setting and wait in no line.

A window's own settings,
project setup,
the voice model's download and an app's command keep the lines the dispatcher gives them (`route`,
`src/core/dispatcher.ts`),
and a sign-in that waits on a person waits in none.

## When a change gets no answer

- **It lets the next one go after two minutes** (`CHANGE_LINE_LIMIT_MS`).
  The change itself goes on, and what it saves late is kept when nobody chose since.
- **A late save never replaces a newer choice.**
  Every save of a setting,
  and of what a project's own settings page saves,
  passes `noteSave` (`src/core/storage/changeTurns.ts`),
  which refuses a let-go change's save where a later change, or no change at all, saved the same setting since it began.
  The refusal says that the newer choice was kept.
  A project's folder keeps the newer choice's git addresses too (`refuseLateAddress`, `src/core/workspace/repoRegistry.ts`).
  Other stores,
  such as Automation rules,
  runbooks,
  Knowledge and accounts,
  have no such check: a late save there lands as it comes.
- **A change given up before its turn never runs.**
  The first mate's `app_change` passes the signal its command was run with,
  so a cut turn takes its waiting change out of the line and the answer says that nothing was changed.
- **The first mate reads what it waits for.**
  A command that leaves its turn names the earlier change it waits behind,
  or the computer that has not answered (`src/core/orchestrator/commandHolds.ts`;
  `docs/firstmate-runaway-hardening.md`,
  "A command that does not answer").

## Limits on what a change asks

- An order to a computer that runs work has an answer limit for its kind (`orderLimitMs`, `src/core/connection/orderLimits.ts`):
  two minutes for what Settings' rows ask,
  ten for an install, a model check and an allowance reader's check,
  and two hours for every other order, since a clone, an install or a build answers only once done.
  Past it the asker gets `OrderUnansweredError`, which names the computer and says that it may still do what was asked.
  The connection stays, and an answer that comes later is ignored.
- This computer's window has 15 seconds to answer about Start at login (`START_AT_LOGIN_ANSWER_MS`).

## Tests

- `changeLines.bounded.test.ts` checks the line's rules in every order of six events that starts with a change.
- `core.changeLines.integration.test.ts` keeps a direction through the whole core while a paired computer, or this computer's window, never answers.
- `connection.work.test.ts` ends an unanswered order by the computer's name.
