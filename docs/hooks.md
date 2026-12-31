# Hooks

A person's own hooks hold for crew work on every model: Claude's client, Pi and Antigravity.
A hook is a command written for Claude Code's hooks, and Infinitary runs it itself at the action gate ([action gate](action-gate.md)), before each crewmate call and after it.
A hook before a call can stop it, or hold it for the captain's yes; a hook after a call can fail its result, and its words reach the crewmate with that result.
An organization's administrator can set hooks of their own in its policy, which run ahead of the person's on every model, except that on Claude one Claude Code's own managed settings also hold runs under Claude Code's rules ("An organization's hooks", below).

## The Hooks row

Settings, General has a Hooks row under Crew actions, off by default (`HooksRow.tsx`).
Turned on, it lists every hook found, each with:

- when it runs, before or after a call, and which calls it covers on every model, read from its matcher;
- its exact command, and each of its `args` in a box of its own;
- its `if` rule, when it has one, with a line saying Infinitary does not read it;
- each file the command names,
  with the first 16 hex characters of the SHA-256 of its bytes and a Read button that shows its text,
  as the source holds it at that fingerprint or as its kept copy (`inf:settings:hooks:file`),
  or says a program is not text;
- its time limit, its own or 60 seconds, at most 10 minutes;
- where it was found.

Above the list, a line says hooks run on the computer that runs the crewmate, in its working copy, that a program runs where it is installed, and that what programs do is not kept.
No hook runs until the person presses its Turn on.
A hook Infinitary does not run is listed as Not run,
with the reason:
another event than `PreToolUse` or `PostToolUse` (`Stop`,
`SessionStart` and the rest),
a hook type other than `command`,
`args` that is not a list of text,
a `shell` other than `bash` ("What a hook's fields do"),
a command longer than 8,192 characters with its `args`,
a command naming a file over 1 MiB under the home or project folder that is not a native program,
a command naming a file from the project's folder that has no kept copy,
which would run what the crewmate's working copy holds (a user hook's `$CLAUDE_PROJECT_DIR/...`,
`./...` or `../...` anywhere in the line,
or a relative path where the line names its program or the script a shell or interpreter runs,
such as `.claude/hooks/guard.sh` or `bash scripts/check.sh`,
or that script by its name alone,
as "A script named with no folder" says;
for a project hook,
such a file missing from the project's folder;
code given a shell inline whose first command runs such a file,
as "Kept copies" says;
with `args`,
as "What a hook's fields do" says),
a matcher that is not a regular expression,
a time limit that is not between 1 second and 10 minutes,
or more than 64 hooks.
A hook turned on before its source changed to one Infinitary cannot run shows Changed or Removed,
not Not run,
since its approved copy still runs or stops its calls (`hookRowState`,
`src/shared/hooks.ts`);
its row has no Turn on again, and where its words name that, they say to correct the hook first where it was found.
Turning the row off stops every hook at once and keeps what was turned on, so turning it on again restores them.
An organization's hooks list above the person's under Set by your organization, whether the row is on or off, read-only, each with its sources ("An organization's hooks").

## Where hooks come from

`findHooks` (`src/core/hooks/hookSources.ts`) reads three sources, each time the list is read:

- The `hooks` key of the person's Claude Code user settings, read through the client library's own settings reader, its user tier alone.
  That reader refuses the whole file when one hook's `args` is not a list of text or its `shell` is neither `bash` nor `powershell`, so none of the file's hooks is listed.
- Each project's `.claude/settings.json` and `.claude/settings.local.json`, read from the project's own folder, never a task's working copy; a project's hook covers only that project's tasks.
- Hooks written in the row's Add a hook form, kept in Settings.

A crewmate cannot add, change or turn on a hook: it writes only in its working copy, which is never a source.
The first mate reads the list through the `hooks` catalog line and says which hooks are on; its offer opens Settings, General, and it never turns one on.
Plugin hooks never reach a crewmate.

## What a hook's fields do

Infinitary reads a person's or a project's hook in Claude Code's own shape ([hooks reference](https://code.claude.com/docs/en/hooks)),
and `readHooksKey` (`src/core/hooks/hookSources.ts`) reads each field.

### A hook with args

`args` makes a hook Claude Code's exec form: `command` is one program, started with exactly those arguments and no shell, and `args: []` is that form too.
Infinitary starts it the same way (`execForm`, `src/core/hooks/hookRunner.ts`), or lists it as Not run, or stops the call it covers; it never runs the command alone.

- Each argument reaches the program as written and in its order, spaces, quotes, `~`, `$HOME` and an empty one included.
  Two things take the place of what was written: `${CLAUDE_PROJECT_DIR}` becomes the working copy, as in Claude Code, and an argument that names a kept file becomes its kept copy's path.
- A file counts for a kept copy when the program or one whole argument is its path,
  or when it is the script a shell or interpreter runs,
  by any name (`hookArgsFiles`,
  `src/core/hooks/hookCommand.ts`).
  A project hook's relative path is read from the project's folder, unless an option before it, such as `ruby -C`, has the program run in another.
  A native program there runs where it is installed, as "Kept copies" says.
- It is Not run when the crewmate's working copy would decide what runs:
  a program at a relative path,
  a script a shell or interpreter runs that is not named by a full path,
  such as `python3` with `guard.py` or `~/guard.py`,
  code given a shell inline whose first command runs a file from the project's folder,
  or any other argument that starts with `${CLAUDE_PROJECT_DIR}`,
  `$CLAUDE_PROJECT_DIR`,
  `./` or `../`,
  each only when it has no kept copy.
  On Windows a path takes either slash,
  so `.\` and `..\` count as `./` and `../` do,
  in a command line too,
  and a program named from a drive's own folder,
  such as `C:guard.exe`,
  is at a relative path.
- The value of a shell's or interpreter's option,
  in the next argument, as after `--env-file`,
  or in the option's own, as in `ruby -rset`,
  is neither the script nor inline code,
  so the script after it is still checked,
  in a command line too (`argumentReader`,
  `src/core/hooks/hookCommand.ts`).
  An option missing from `OPTION_VALUE` there has the argument after it read as the script: a full path or a kept file there leaves the script after it unchecked.
- A program that starts another is read as itself alone: with `env`, `python3` and `guard.py`, the script is not checked and has no kept copy.
- A program that is not installed is a hook that cannot start, so it stops the call.
  So is a `.cmd` or `.bat` file on Windows, which only `cmd.exe` can start; Claude Code cannot start one with `args` either.
- `args` that is not a list of text is Not run.

A change to any argument shows Changed.
A hook turned on while Infinitary did not read `args` or `shell` was shown and kept as its command alone,
so it shows Changed and stops every call it covers,
which the first mate reads as `stops-every-call`,
with words that name the field,
until the person turns it off,
or on again once its source holds a hook Infinitary can run (`HomeHooks.readMissedFields`,
[saved data](saved-data/hook-fields.md)).

### Its shell

Without `args`, `command` is a line for a shell.
With no `shell`, or `bash`, the line runs in the system shell ("Where it runs"): `sh` on a Mac or Linux, as in Claude Code, and `cmd.exe` on Windows, where Claude Code uses Git Bash.
Any other `shell`, such as `powershell`, is Not run.
Beside `args`, `shell` does nothing, as in Claude Code.

### Its if rule

Infinitary does not read `if`, the permission rule that narrows a hook to some calls in Claude Code.
Such a hook runs on every call its matcher covers, its row shows the rule and says so, and a change to the rule alone is not shown as Changed.

## Kept copies

Turning a hook on keeps a copy of its command and of each file its command names but a native program (`HomeHooks`,
`src/core/hooks/homeHooks.ts`,
the one writer,
under `userData/hooks/files/<sha256>/<name>`).
A file counts when a word of the command, quotes taken off, names a regular file under the home folder or the project's folder, directly or through `~`, `$HOME` or `$CLAUDE_PROJECT_DIR` (`hookCommandFiles`, `src/core/hooks/hookCommand.ts`).
The command that runs names each kept copy in place of the file; what the named programs read when they run is not kept.
Code a shell or interpreter is given inline,
such as `bash -c '...'` or `node -e '...'`,
is kept as text and runs as written,
with `args` or as a line,
so a file it names has no kept copy and is read as it is when the hook runs.
A shell's code whose first command runs a file from the project's folder,
such as `bash -c '.claude/hooks/guard.sh'` or `bash -c 'python3 guard.py'`,
is Not run,
since the crewmate's working copy holds that file.
A variable set before that command, such as `LOG=/tmp/guard.log`, is not the file it runs.

A file that counts and is a native program,
such as python.org's Python installed for one account or a version manager's Node,
is not copied,
whatever its size:
it runs where it is installed,
by the path the command names,
since it loads the libraries beside it and a copy may not start.
On Windows a native program is a file ending in `.exe` or `.com`;
on a Mac it is a Mach-O file and on Linux an ELF one,
read from its first bytes,
so a script with a `#!` line,
a `.cmd` or a `.bat` is copied (`needsItsFolder`,
`src/core/programFile.ts`,
which a secret's recipient reads too).
Turning the hook on records the program's fingerprint, and the runner reads the program again right before each run (`otherProgram`, `src/core/hooks/hookRunner.ts`).
When its bytes differ, or it is gone, the hook is one that cannot start: it stops the call before it and fails the result after it, and never runs the changed program.
So an update to the program shows Changed and stops every call the hook covers until the person presses Turn on again.
Only the program's own file is checked: the libraries beside it are not, nor is a program outside the two folders or one the command names without a path.
A program counts only when the command names it by its full file name.
On Windows a full path without the ending (`C:\Users\sam\Python313\python guard.py`) and,
on every system,
a path through a variable other than the ones above (`%LOCALAPPDATA%\Programs\Python\Python313\python.exe`) name no file the list finds,
so such a program is not listed,
runs where it is installed and is not checked.
A hook an earlier version turned on,
which ran its program from a copy,
runs it in place from the first start of a version with this rule,
with no new Turn on (`placePrograms`,
`src/core/hooks/homeHooks.ts`).

Of the files that count, only kept copies and unchanged programs run.

### A script named with no folder

A word with no folder in it, such as `guard.py`, counts as a file only where the line runs it as a script (`lineWords`, `src/core/hooks/hookCommand.ts`):

- It is the first argument that is not an option after `sh`,
  `bash`,
  `zsh`,
  `dash`,
  `node`,
  `bun`,
  `python`,
  `python3`,
  `ruby` or `perl`,
  or the file that program reads with `<`,
  as in `python3 guard.py`,
  `bash -e "guard"` and `bash < guard.sh`.
  The program may be named by its path, with a version (`python3.12`), or as `nodejs` or `py`.
  It may stand behind a redirection (`2>/dev/null python3 guard.py`),
  a variable (`LINT=1 python3 guard.py`),
  `env`,
  `nohup`,
  `nice`,
  `exec`,
  `command` or `time` with their options (`nice -n 10 python3 guard.py`),
  `!`,
  `{` or a word such as `if`.
  After `env`, a word that starts with `$`, as in `env $(cat .env) python3 guard.py`, is read as its settings, so the next word may be the program.
  A line broken after a backslash is read as one line.
- After `bun` the name needs an ending, as in `bun guard.ts`, since `bun lint` runs a package's script.

Such a name is the project folder's file: a project hook keeps a copy of it, and a user hook, or a project hook whose folder holds no such file, is Not run, as for any project file with no kept copy.

#### After the line changes folder

A line may change folder with `cd`,
`chdir` or `pushd`,
or for one program with `env -C`,
`ruby -C` or `bun --cwd`.
Infinitary reads the change as made, and undoes it after `popd` or the closing parenthesis it was made in.
There a relative path or a name alone is never looked up in the project's top folder,
where another file may have that name:

- In a folder of the project,
  or one Infinitary cannot tell (`cd "$DIR"`),
  the script has no kept copy,
  so `cd .claude/hooks && node index.js` is Not run.
- In an absolute folder or one under the home folder,
  as in `cd ~/.claude/hooks && python3 guard.py`,
  a name alone is not a project file.
  The hook runs it there with no kept copy, and the row lists no fingerprint for it.

#### Words left as they are

Every other word with no folder is left as it is,
such as an argument after the script,
an option's value (`python3 -W ignore`),
a module after `-m` or code after `-c`, also when joined to it (`python3 -mjson.tool data.json`), but for the first command of a shell's code,
as above,
a word in a comment or in text over several lines, in quotes or after `<<`,
a path that starts with a substitution or a variable such as `%USERPROFILE%` (but not `%CLAUDE_PROJECT_DIR%` or `%CD%`),
and any argument of a program not named above (`npx eslint index.js`).
Where Infinitary cannot tell whether such a program runs the word as a script,
the row says nothing about it:
it lists a fingerprint only for each file it keeps a copy of and each program it checks,
so a script with no such line has no kept copy.
A command inside a double-quoted substitution, as in `out="$(python3 guard.py)"` is not read either,
nor a script given with `<` before the program's name (`< guard.py python3`),
nor one whose quotes open on the line that ends quoted text over several lines.
An option Infinitary does not know is read as one that takes no value.
After a program named above,
its value is then read as the script:
the row says Not run,
that the command names a project file Infinitary cannot keep a copy of,
or, when the project's folder holds a file by that name, lists that file's fingerprint and not the script's.
After `env`,
`nice`,
`exec` or `time`,
as in `env -S "python3 guard.py"`,
its value is read as the program,
and the row says nothing about the script.

A hook turned on by a version that did not read its script's name was kept with no copy of that script.
It stops every call it covers,
and fails every result after one,
with words that name the script,
until the person turns it on again or off (`unkeptScript`).
Its row says so beside Changed or Removed,
and names Turn on again only where it has that button:
for a hook whose command still names a file with no kept copy,
as every user hook of this kind does,
it says to turn the hook off,
or to write the script's full path in its command and turn it on again,
and for another without the button, to turn it off.
The first mate reads such a hook as `stops-every-call`.

### When its source changes

A source that changed since,
in its command,
`args`,
matcher,
time limit or any file's bytes,
shows Changed beside the approved copy,
which keeps running until the person presses Turn on again,
but for one that stops its calls as above or as "A hook with args" says;
one whose command can no longer be turned on shows Changed with the reason beside the approved copy,
which keeps running until turned off;
a hook no longer found shows Removed and keeps running until turned off.
When a program the approved hook runs changed or is gone,
the hook stops its calls instead,
and the row says so (`stopsCalls`,
read with the runner's own check),
with what ends it:
Turn on again where the row has that button,
else Turn off.
Turn on names the fingerprint of what the person saw, and the home refuses it when the source changed since.
The kept copies cross with the record in a home move and stream to each computer that keeps a copy of it (`RECORD_ROOTS`, [devices](devices.md)).

### Paths on Windows

On Windows `cmd.exe` runs a hook's line, so Infinitary reads a path in it as `cmd.exe` does (`fromProjectOnWindows`, `src/core/hooks/hookCommand.ts`):

- A relative path follows the rule above with either slash.
  `scripts\guard.cmd`,
  `.\guard.cmd` and `node scripts\guard.js` name the project folder's file as `scripts/guard.cmd` does,
  and so does a path from a drive's current folder,
  such as `C:scripts\guard.cmd`.
  Its kept copy runs, or the hook is Not run.
- `%CLAUDE_PROJECT_DIR%` and `%CD%` before a slash name the project's folder, and `~\` the home folder, for a kept copy.
- `cmd.exe` expands neither `~` nor `$HOME`, nor a `%NAME%` the computer does not have, so a path under one of those that has no kept copy is Not run.
- A path under a variable the computer has, such as `%USERPROFILE%\hooks\guard.cmd`, runs the file it leads to, with no kept copy and no fingerprint; one written with `/` is Not run.

The computer that runs a line reads it once more (`windowsWorkingCopyWord`),
since a line may have been kept on a Mac or Linux computer,
where `\` parts no folders,
or by a version that did not read its path.
A hook with `args` is read again the same way.
A hook that names a project file there with no kept copy stops every call it covers,
and fails every result after one,
with words that name the file,
until the person turns it on again with a path that has a kept copy or a full path,
or turns it off.
An organization's hook is read by the same rule, so one that names such a file is refused as "An organization's hooks" says.

## An organization's hooks

An administrator sets hooks in the policy key `hooks`, in Claude Code's own `hooks` shape ([administrator policy](managed-policy.md)), so a company's Claude Code hooks carry over unchanged.
Every source's hooks join, each hook once, and an unreadable source adds none; a task runs the hooks of its effective policy, the strictest of its home's and its computer's (`taskPolicy`).
Infinitary reads them from its own policy, never from Claude Code's settings files.

Each `command` hook at `PreToolUse` or `PostToolUse` runs ahead of the person's hooks at every crewmate call it covers, whether or not Hooks is on (`organizationRuns`, `src/core/hooks/organizationHooks.ts`).
It runs as written, with no kept copy, since the administrator installed what it runs: each program the line runs, and each script a shell or interpreter it names runs, is an absolute path, and no word names a file from the project's folder (`organizationCommandProblem`, `src/core/hooks/hookCommand.ts`).
A hook written another way stops every call it covers,
and fails every result after one,
rather than being left out,
so a policy written wrong fails closed:
a command that is missing,
not absolute or from the project's folder,
a matcher that is not a regular expression (it then covers every call),
a time limit not between 1 second and 10 minutes,
`args`,
or a `shell` other than `bash`,
`shell` with a value that is not text included.
With no `shell`, or `bash`, the line runs in the system shell ("Where it runs").
Another event or hook type is listed as Not run and does nothing.
Infinitary does not read Claude Code's `if` filter: such a hook runs on every call its matcher covers, and its Settings row shows the rule and says so.
Its answers are read as the person's are ("Answers"), except on Claude for a hook left to the client (below); an organization's stop or ask is the answer without the person's hooks running, and after a call the organization's hooks run first and every hook still runs.

`allowManagedHooksOnly: true` keeps only the organization's hooks: the person's and projects' hooks run nowhere, the Hooks switch shows Off with the policy's sources, and every change to the list is refused with `PolicyLocked` (`HomeHooks`).
The person's approved copies stay kept, and run again once the key goes.
On a computer that runs work, that computer's own policy's hooks join those the home sent, and its own `allowManagedHooksOnly` leaves only the organization's (`homeCrewHooks`, `src/core/helper/homeActionGate.ts`).

On Claude, a hook the client's own managed tier already runs in every session is left to the client, so the same command never gates one call twice (`clientRunsOnce`, `src/core/claude/claudeOrganizationHooks.ts`): the managed tier's command hooks with the same event, matcher and command that stop every call they cover, unless that tier sets `disableAllHooks`; a tier hook marked `async`, `asyncRewake` or `once`, or limited by `if`, stops no call or only some, so the organization's hook still runs at the gate ([harness policies](harness-policies.md), "Claude Code's hooks").
Such a hook is run by Claude's client under Claude Code's own rules instead of the ones above: a time limit, or a program that cannot start (exit 126 or 127), lets the call run; its ask is not held for the captain's yes under Full access; it runs beside the person's hooks rather than before them, so its stop does not keep theirs from running; and its stop writes no action-gate line on the task's timeline.
The Settings list and the organization's policy row say so in one line each.

## The wire

A hook reads Claude Code's hook input on standard input and answers as Claude Code reads an answer, so a script written for Claude Code works unchanged on every model (`src/core/hooks/hookWire.ts`).
Each runtime's calls are named as Claude Code names them: Pi's `bash`, `read`, `write`, `edit`, `grep`, `find` and `ls` become `Bash`, `Read`, `Write`, `Edit` or `MultiEdit`, `Grep`, `Glob` and `LS` with Claude Code's field names, Antigravity's calls by their protocol kind, and the app's own tools `mcp__infinitary__<name>`.
A crewmate calls the app's tools as commands (`docs/axi-commands.md`,
"Served as commands") in its shell,
so a hook sees each such call as `Bash` with the command line,
never as `mcp__infinitary__<name>`.
The exceptions are a Claude crewmate under a Claude Code policy whose sandbox lets no command out, an unsafe data reader and a crewmate whose computer has no task channel: each runs the app's commands through the app's own tool, so a hook sees each such line as `mcp__infinitary__app_command` with the line in its `command` (`docs/axi-commands.md`, "Under a sandbox policy" and "With no task channel").
A Claude crewmate's call that runs inside its task's environment is named and answered as the client's own: `Read`, `Edit`, `Write` or `Bash`, never the app's tool that ran it.
A path is absolute, from the working copy when the call named it relative.
`cwd` and `CLAUDE_PROJECT_DIR` are the task's working copy, and `session_id` is the crewmate's conversation.

## Answers

The organization's hooks whose matcher covers the call run at once, then every turned-on hook of the person's that covers it (`beforeCall`, `afterCall`, `src/core/hooks/hookStep.ts`).

Before a call:

- Exit 2, `deny`, `block` or `continue: false` stops the call, and no yes lifts it.
- `ask` stops the call until the captain's yes on a consent card covers that exact call, once, as any gate stop's yes does.
- `allow` never skips a later step of the gate.
- Any other non-zero exit lets the call go on to the gate, as Claude Code does, and the crewmate reads the hook's words: with the call's result on Claude and Pi, or with the gate's stop, and leading the next prompt on Antigravity.
- A hook that cannot start, whose kept copy is missing, whose program changed, or that runs past its time limit stops the call.

When hooks disagree, a stop wins over an ask.
After a call, exit 2, `decision: "block"`, `continue: false`, a hook that cannot start or one past its limit fails the result: the crewmate reads the call as failed with the hook's words.
`additionalContext` joins the result's words.

A hook's stop, ask or failed result is a line on the task's timeline, with step `hook`, the hook's source and command, and its answer.

## Where it runs

Hooks run on the computer that runs the crewmate, under its task's process root, with the system shell, or with none for a hook with `args` (`runHook`, `src/core/hooks/hookRunner.ts`).
On Windows that shell is `cmd.exe`, which answers a program it cannot find or start with exit 1, the code a hook's own failure gives, where `sh` answers 126 or 127.
So before a line runs there,
the runner looks for the program of its last command,
the one whose exit is the line's,
as `cmd.exe` finds it:
at the path the line names,
or,
for a name with no folder,
in each folder of the search path,
each with the endings `PATHEXT` names (`missingWindowsProgram`,
`src/core/hooks/windowsProgram.ts`);
a program it does not find is a hook that cannot start.
A program named with no folder comes from the search path alone,
never from the crewmate's working copy:
the line runs with Windows' search of the folder it runs in turned off,
and with only the search path's entries that are full paths (`searchPathOnly`).
A hook with `args`, which no shell starts, has its program looked for in those entries too, by its name or with `.com` or `.exe` after it, and starts the file found there (`programOnSearchPath`).
A program a line hands to `start` is Windows' to find, so such a line names it by its full path.
`cmd.exe` runs only a line's first line, so only that line is read.
The runner leaves the line to `cmd.exe` when its program is one of `cmd.exe`'s own commands, is named through a variable, an escape or a wildcard, or comes after another command without an absolute path, since an earlier `cd` or `set PATH` can move it.
A program that is there but cannot start, such as a damaged one, answers exit 1 or a code of Windows' own and lets the call go on.

- Claude: the crewmate's `PreToolUse` hook runs them before the gate, and an in-app `PostToolUse` hook runs the after-call ones, whose failure the model reads after the call (`claudeActionGate`).
  The client waits for both callbacks as long as a timer can, since a callback it gives up on lets its call run (`GATE_HOOK_TIMEOUT_SECONDS`).
- Pi: `beforeToolCall` and `afterToolCall` (`gatePiCalls`); a failed result is an error carrying the hook's words.
- Antigravity: the permission ask the program sends before every call runs them first, and a stopped call's words lead the next prompt (`CrewGate`).
  The program's own after-call hook can only replace a call's result, is not given the result, and leaves the result as it was when it fails to run or times out, so it cannot fail a result as a hook that cannot start must here.
  The app runs the after-call hooks itself when the program reports a call done; one that fails the result ends the turn, and its words lead the next prompt.

### On another computer

The approved copies travel in the personal set under `.infinitary-hooks/<sha256>/<name>` ([personal resources](personal-resources.md), "One set, kept on each computer"), sent while Hooks is on, whether or not the personal instructions and skills are.
Each prompt carries the task's turned-on hooks as they stand (`hooks`, `personal-hooks` contract change), and the computer runs them from the set it keeps.
A copy the computer does not keep yet stops the call it covers, with words saying so.
No program travels: a hook that names one runs the program installed there at the same path, and stops the call when that computer has none or another version of it.
Turning the hook on again records the program of the computer where the first mate lives,
so it does not help there:
the version the hook was turned on with has to be installed at that path,
as the stopped call's words say.
A computer without the change is sent no message while the task has a hook turned on,
so the task waits there until it updates (`hooksRefusal`);
one without the `organization-hooks` change waits the same way while the task has an organization's hook,
or a hook that stops its calls until it is turned on again,
one without `hook-args` while a hook has `args`,
and one without `hook-programs-in-place` while a hook names a native program.
An administrator's policy that keeps personal resources off a computer keeps the copies off too, so a covered call stops there.

## Cost

A hook runs outside the heavy-run line, so a slow one, such as a whole-project type check after every edit, slows every call it covers.
