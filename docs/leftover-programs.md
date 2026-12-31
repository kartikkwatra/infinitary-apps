# Programs a task leaves running

A crewmate sometimes starts something that outlives the command that started it: a virtual machine started with `qemu -daemonize`, a `tart run` sent to the background, a booted simulator, a container or a server.
The system or one of its services adopts such a program,
or on Linux the app's keeper does (`docs/helper/leftover-parent.md`),
so ending the crewmate's session and its shell commands at the close does not end it.
When a task closes,
the app handles disk-paused writers,
runs the stops its crewmate registered,
then ends the programs that still hold the task's working copy or temporary folder and,
on Linux,
every other program the task started that nothing says is still needed,
except a machine other work may share ("A shared machine"),
and writes one line on the task's timeline (the captain's approved plan on INF-3447,
direction A).


On a Mac, close checks the birth of each recorded disk-paused writer, sends an end request, then checks its birth again and continues it so it can exit.
A writer that cannot be verified or survives is reported with the other leftovers.
The active pause record is removed only after the process is gone; any unsent notice stays queued.

A stop registered by a task whose commands run in a container carries that mark (`inside`).
The close runs those stops in the container first,
and then the app destroys it,
which ends every program in it (`docs/worker-environments.md`,
"Its life");
a task that leaves a computer while still open does the same there (`LeftoverPrograms.leave`).
Such a stop never runs on the computer: with its container gone it counts as failed.
The task's other stops, such as those another task handed it, run on the computer as at any close.

## Registering a stop

`infinitary-stops-axi` is in every crewmate's shell that has a task channel (`docs/axi-commands.md`, "The stops command").
`add --label "<what it stops>" '<command that stops it>'` registers a stop, `drop <id>` drops one the crewmate ran itself, and the bare command or `list` lists them with their ids.
A stop keeps its label, its command, and the folder the shell was in when it was registered, where it runs.
The stops live in `stops.json` in the task's own folder on the computer that runs the task (`crewmates/<task>/` here, the task's folder under the work folder on a computer that runs work), readable only by the user, so they survive a restart (`src/core/tasks/taskStops.ts`).
A stop deletes what the task created, such as a machine or a simulator it made, and only stops what it borrowed (the captain's answer on INF-3447).

## At the close

Every record close goes through `TaskClosing.closeAndPurge`, which begins the sweep as the record closes, after the crewmate's session and shell commands have ended (`LeftoverPrograms`, `src/core/tasks/leftoverPrograms.ts`): a finished, discarded, cancelled or failed task, a stronger-model retry's earlier attempt, and a task dropped before it started alike.
The working copy's retirement and the temporary folder's removal (`TaskTempFiles`) wait for the sweep, so nothing that holds a folder is moved away under it.
Neither holds the close's answer (`docs/task-record.md`, "After the close answers").

1. Each registered stop runs once, newest first, in its own process group with the host's environment, for at most a minute; the file is emptied first, so a close asked again runs none, and a stop that failed or did not finish is kept (see "What a close leaves").
   The task's own git key already opens nothing then,
   and the key every other child carries only fetches,
   so before the stops run the close marks each one with the branches the task created through the computer's git endpoint (`git`,
   `stampGitBranches`),
   which the endpoint then forgets.
   Each run of a marked stop,
   a hand-over's or a cleanup look's `rerun` included,
   carries a key that may only delete those branches and closes when the stop ends (`docs/forge.md`,
   "Crew git through the app");
   a push the endpoint refused under it fails the stop even when its command exits cleanly,
   as one ending in `|| true` does.
   A stop handed on from another task keeps that task's branches.
   A task's branches stay on the computer whose endpoint they were pushed through: a stop that runs on another computer gets a key for none of them there.
   The task's keeps follow the stops: a merged or answered close leaves each job running, and any other close runs each keep's remove once, in the job's kept folder (see "A job the captain asked to keep").
2. The app lists the programs that hold a file open under the working copy or the temporary folder, or work in one of them: through `lsof` on a Mac, `/proc` on Linux, and on Windows each program's working folder and program file as the system lists them (`src/core/placed/folderHolders.ts`).
   Only the names under those folders are kept from what the system lists.
   A reading cut short at its time limit counts as unreadable, never as a list with no holders.
3. A holder is left alone when it is the app,
   one of its ancestors or anything the app started (a live task's shell commands among them),
   when it runs in a heavy-run group another live task declared (`docs/heavy-runs.md`),
   when it was already running before the task started,
   or when it is a virtual machine or container runtime other work may share ("A shared machine").
4. Each other holder gets an end request, then a kill after five seconds; its birth is read before each signal, so a number the system gave a new program is never signalled.
   While the process table cannot be read, its birth is unconfirmed, so it gets no signal and counts as surviving (`endHolder`).
5. On Linux with crew groups on, the rest of the task's own group is sorted and what nothing says is needed ends the same way (see "A task's own group").
6. One timeline line names each stop and program and how it went,
   and each program left running and why;
   its data carries the typed report (`leftoversReportSchema`,
   `src/shared/leftoverPrograms.ts`) under `leftoverPrograms`.
   A stop that failed or did not finish, or a program that survived, makes the line news, and `leftoversKept` reads them back for later work.
   New reports also retain their computer (`leftoversComputerId`, null for this computer) and whether they left an unresolved outcome (`leftoversUnresolved`), so memory pressure can seek those reports without reading the closed history.

## A task's own group

A program that detached and works outside the task's folders, such as a server in a shared folder or a build daemon in the home folder, holds neither folder.
On Linux with crew groups on (`docs/heavy-runs.md`),
everything a task starts stays in the task's systemd slice whatever it detaches from,
so the slice names a program's task without a guess (`slicePrograms`,
`src/core/crewGroups.ts`).
The close reads that slice and ends each program in it, unless one of these says it may still be needed (`src/core/tasks/taskGroupPrograms.ts`):

- Another open task's program is connected to it, or it to one, as when two tasks share a build daemon.
- A program outside the group is connected to it, such as a browser showing its page.
  A connection seen once gets six seconds to close, since a browser keeps an idle one a little longer than its page.
- It shows a window on the desktop.
- It holds the kept folder of a job the captain asked to keep; the job's line already names it.
  A job none of whose programs can be found leaves the whole group running, since any of them may be the job.
- The task was carried on by another, which may use it.
  It ends with the close of the task that carried it on, under the same rules.
- It is a virtual machine or container runtime other work may share ("A shared machine"), and with it the containers tied to it.
- The connections, read through `ss`, could not be read.

A program is left with every program tied to it by birth or by a connection inside the group, so a build daemon keeps the compiler it works through.
Each one left is named on the timeline with its reason (`left` in the report) and kept in `leftovers.json` as a program that survived is.
A program left for an open task that later closes stays running and named: the later close does not end a program of another task.
A program holding the working copy or temporary folder still ends whatever is connected to it, except for another open task's program or a kept job's.

At its start the app reads the slices of closed tasks and names each program still running there once, on that task's timeline and in its `leftovers.json` (`LeftoverPrograms.nameLeft`).
It ends none of them: what may use one since its task closed is not known.
A computer that runs work does not do this at its start.

What leaves the slice is not seen: a unit started through `systemd-run` or `systemctl`, an installed service and a container belong to the system, and a stop registered for one still ends it.
A Mac, Windows and a Linux without crew groups keep to the folder holders.

## A shared machine

A close or a move never ends a virtual machine or container runtime that other work may share,
such as Docker Desktop's or Colima's:
ending it stops every container in it,
whichever task or person runs them.
Such a machine holds a task's folder from the moment a container or guest mounts it, however it was started, so holding the folder says nothing about whose machine it is.
`src/core/placed/sharedRuntimes.ts` decides, from two facts the system lists:

- **What it is.**
  The program's name is one of the virtual machine programs and container runtimes that file lists.
- **Where it writes.**
  It is the task's own,
  and ended as any holder is,
  only when it has a file or disk open for writing under the working copy or temporary folder and none anywhere else,
  as a machine whose disk the crewmate kept in its temporary folder does.
  Any other counts as shared: one whose disk or log is elsewhere, and one whose files do not tell.
  The program that serves a machine's mounted folders (`virtiofsd`) writes only what a guest writes there, so it always counts as shared.

On Windows, which does not list open files, such a program is the task's own only when its program file is under the task's folders.
The choice errs toward leaving a machine running, since a machine left behind costs memory and a shared one ended costs other work.
So a machine a task started whose disk is elsewhere,
such as one in `tart`'s or Lima's own folder,
ends at the close through its registered stop,
never through this sweep;
the program that started it is still ended when it holds the folders itself and is none of the listed ones,
as `tart run` is.
The close writes no line for a machine it leaves alone, as for any other holder it leaves alone,
unless the machine runs in the task's own group,
whose line names every program left there.
A cleanup look's `end` still ends a program an earlier close recorded, on the captain's pick.
A reset of the app ends every holder of the data folder, a shared machine included (`docs/reset.md`).

## What a close leaves

A close keeps what it could not finish in `leftovers.json` in the task's own folder on the computer that ran it,
readable only by the user (`src/core/tasks/leftBehind.ts`):
each stop that failed or did not finish,
with its command and folder,
and each program that survived or was left running,
with its number,
name and start time as the system listed it.
The report on the timeline carries each program's start time too (`started`), never a command.
The file is one of the parts retention keeps (`docs/task-retention.md`), and goes only with the task's folder.
Beside the task folders, `.left-behind/` holds one empty marker per task that keeps a file, so the list reads only those tasks, never every folder the computer holds; a marker whose file is gone is removed when the list next reads it.

Each computer lists what its finished tasks left (`LeftBehindHere.list`): the kept stops, by label; the kept programs still running with the same number and start time; the finished tasks' runs still in its heavy-run line (`docs/heavy-runs.md`); and every task that still keeps something there.
A task whose kept programs have all ended, and that keeps no stop, counts as keeping nothing there.
A task counts as finished there only once its close has finished its own cleanup (`LeftoverPrograms.sweeping` here, `LeftBehindHere.sweep` around the close order on a computer that runs work), so nothing the close is about to end is listed.
Only the stops command's own `left`, read by a cleanup look on that computer, carries each kept stop's command; the order and the notices never do.
A program the process table cannot be read for is left out, never guessed alive.
A computer that runs work answers the list through `inf:computer:left-behind`; the home keeps only the tasks it records as finished and names each by its key (`src/core/placed/leftBehindNotices.ts`).
The pressure notice and the line-blocked notice carry that list (`docs/heavy-runs.md`, "Capacity and pressure").
A close that kept a file marks its report on the timeline (`leftoversKeptInFile`); once a list read for a notice shows that task keeps nothing there any more, the home marks the report resolved, so later notices and their Activity line stop naming it (`resolveClearedLeftovers`, `src/core/placed/pressureLeftovers.ts`).
A report from a close that kept no file stays as it was.

A cleanup look acts on the list through the stops command (`docs/axi-commands.md`, "The stops command") after the captain's pick.
`rerun` runs a kept stop once again as the close did, and drops it from the file when it runs cleanly or keeps its new outcome.
`end` sends an end request, then a kill after the grace period, each only when the program's start time reads equal to the kept one; a program gone or replaced by a new one with the same number leaves the file.
As at the close, `end` signals nothing while the process table cannot be read, and keeps the program in the file.
`drop <task> <stop id>` removes a kept stop without running it; a cleanup look uses it, without asking, for a stop whose target it found already gone.
All three refuse a task that is not finished on that computer, or whose close is still cleaning up.

A memory warning's one notice names those recorded unresolved outcomes by task on their recorded computer, without claiming the programs are still running or assigning them measured memory (`docs/heavy-runs.md`, "Capacity and pressure").
Older reports without computer provenance are not guessed onto a computer, and a successful stop or ended program is not named as a leftover.
A report recorded while that warning is open is named in the next warning's notice, not in a notice of its own.
The pressure notice offers no cleanup action.

A close with no stops and no holders writes nothing.
On Windows a holder is a program whose working folder or program file is under the task's folders, read from the system itself; Windows does not list which program holds a file open, so a program that only keeps a file there open is not found.

## A job the captain asked to keep

A job the captain's words ask to keep running after the task, such as a scheduled backup, is the captain's, not scaffolding (the captain's approved plan on INF-4381, direction A).
Its crewmate sets it up with the system's own scheduler as the account its shell runs as, and records a keep instead of a stop: `keep --label "<the job>" --check '<command that checks it runs>' '<command that removes it>'` (`docs/axi-commands.md`, "The stops command").
The app never reads the job's own files; the keep carries what the crewmate declared.
A keep is saved in the same `stops.json`, under `keeps`, with its label, its check and remove commands, the folder the shell was in, the account the shell runs as, when it was recorded, and its kept folder; keeps and stops share one count of ids (`src/core/tasks/taskStops.ts`).
Recording one answers a kept folder for the job's files, `kept/<task>-<id>` beside the task folders (`<userData>/kept` here, `kept` in the work folder of a computer that runs work), made readable only by the user.
It is outside the task's working copy and temporary folder, so no close removes it, and a removal of a computer that runs work leaves it, as it leaves the person's other files.
A hand-over leaves it where it is;
one by an earlier version set it aside with the work,
and removing what a move set aside leaves such a folder in place (`docs/devices.md`,
"What a move set aside").
The job's remove runs in that kept folder at a close, as its check and remove do under Kept running (`runKeptCommand`, `src/core/tasks/leftoverPrograms.ts`), never in the folder the shell was in, which is usually the working copy: a command written with a relative path does the same from each, here and on a computer that runs work.
A kept folder that is gone is made again before the command runs, so it never runs among other jobs' folders; one that cannot be made runs nothing and counts as a remove that failed.

What the close does with a keep follows its close reason (`keepsAtClose`, `src/shared/leftoverPrograms.ts`):

- A close by a merge, a release, an answer or the captain's word (`landed`, `merged`, `released`, `answered`, `settled`, `finished`) leaves the job running and its kept folder in place.
  The keep leaves the task's file,
  and the home records the job in `kept/jobs.json` beside its task folders (`KeptJobs`,
  `src/core/tasks/keptJobs.ts`,
  its one writer while a first mate runs,
  which reads the file once and answers from memory after that;
  a hand-over writes it before one starts,
  below,
  "A first mate's move"),
  naming the computer (null for this one),
  the account,
  the label,
  its check and remove,
  its kept folder,
  the task and when;
  retention never removes it.
  The close's one line names each kept job ("job "<label>" keeps running"), and its report carries the jobs (`kept`).
- A superseded close leaves each job to the task that goes on, as "A task carried on by another" says.
- A discard,
  cancel or failure,
  or a superseded task with no task that goes on,
  runs each keep's remove once,
  newest first,
  in its kept folder,
  after the stops and before the programs holding the task's folders are ended (the captain's answer on INF-4381).
  A remove that ran cleanly takes the kept folder with it; one that failed or did not finish keeps the folder and is kept in `leftovers.json` as a failed stop is, naming that folder, where a cleanup look can run it again.
  The line names each remove and how it went, and the report carries them (`removed`).
- A task that leaves a computer that runs work while still open, as a move off it does, leaves each job running there, since its own close has not decided it yet (`PlacedCloses.closeThere`).
  The home records the job under that computer as any kept job, marked as kept until the task's close (`untilClose`), so Kept running lists it from the move on.
  The task's close then decides it as it decides the keeps the task holds then (`LeftoverPrograms.decideKept`):
  a keeping close leaves it running,
  a task carried on by another leaves it to that task's close,
  wherever that task runs,
  and any other close runs its remove where it runs,
  as Kept running's Remove does,
  the timeline saying how it went.
  A remove that did not finish, or a computer out of reach, keeps the job listed with how it went, and one that could not start keeps neither the task's other jobs nor the decision from going.
  A close order answered after the task closed, as when the task closes while that computer runs its stops, is decided at once by the close the task has then, even while that close still decides the jobs it read before, and the next start decides the jobs of a closed task that a quit left undecided.
  A move's close order keeps one id for every try of that move (`computer_move.at`), so a try after an answer that never arrived is answered as the first was, with the jobs it kept.
  Back on that computer, the task counts its keeps from 1 again, and a new keep takes the next id whose kept folder is free, never the folder of the job it left running.
  Free means free in both kept folders of that computer's data folder,
  its first mate's `kept` and its work's `work/kept` (`keptRootsBeside`),
  whose jobs Kept running lists under one computer after a first mate's move (below,
  "A first mate's move").

A crewmate whose task runs as another user on the home's own computer is refused a keep: the job would run as that user, not as the captain, so it says so on its card, and the first mate can start the job as a task under the captain's own account.
An administrator's step, such as a system-wide unit or letting a job run while the captain is logged out, is one required action on the crewmate's card naming its one command; no password or sign-in is ever asked for.
A job made before this shipped is not recorded.

### Kept running

Settings → Automation and the Automation panel list each recorded job under Kept running, by its label, the computer it runs on, the account it runs as and the task that set it up (`KeptRunning`, `src/core/tasks/keptRunning.ts`; the read `automation.kept`).
A job's id is its kept folder's own name, `<task>-<id>`, and for a job on a computer that runs work `@` and that computer's id too, since a task that moved computers counts its keeps again from 1 there.
Check runs the job's check where it runs and notes on its record whether it exited 0 (running), exited otherwise (not running), ran past the stops' minute, or could not reach that computer.
Remove asks once, as its button turns into Remove for good, then runs the job's remove there through the catalog's `kept-job-remove`, which the first mate can also run when the captain asks.
A remove that ran cleanly takes the kept folder and drops the job from `kept/jobs.json`; one that failed, did not finish, or could not reach the computer keeps the job listed with how it went.
Here the command runs in the kept folder,
as a close runs the job's remove;
on a computer that runs work the home sends `inf:computer:kept-job` (`kept-job-orders.md`) with the command it keeps,
and that computer runs it only in a folder directly inside its own kept folder,
or inside the kept folder of the data folder its work sits in while no first mate lives there (below,
"A first mate's move").
A computer out of reach, or one without that change, runs nothing, and the job stays.
Beside a remove that did not finish, Forget takes the job off the list without running anything (`inf:automation:kept-forget`, through `KeptJobs.forget`); its words say the job may still run on that computer, whose kept folder stays.
Forget stays the captain's click:
asked to forget one,
the first mate's `kept-job-forget` puts up a card naming the job and its computer,
whose Forget takes it off the list,
and it is refused for a job whose remove did not fail.

## A task carried on by another

A task closed as carried on by a successor (`carriedOnClose`),
or as the earlier attempt of a stronger-model retry,
hands its stops to that task,
after the successor's own,
and runs none of them:
what it registered belongs to the work that goes on (`keepsDecision`).

The successor's own close decides its keeps (`keepsDecision`, the one rule the home's sweep, each close order and each later decision read), and until then each job runs on, its kept folder in place:

- One that runs on the same computer gets them with the stops and holds them as its own.
- One that runs on another computer, or has no computer yet, leaves each job running where it runs.
  The home records it under that computer, kept until the successor's close (`untilClose`), so Kept running lists it from this close on, for a job at the home as for one on a computer that runs work.
- One that already closed has decided them: its close's own reason keeps them or removes them.
- A successor that was itself superseded leaves them to the next task in turn, a retry or one that carries it on alike.

`src/core/placed/nextTaskKeeps.bounded.test.ts` runs every place, way and close of the next task, before and after the first one's.

A stop registered inside a container is not handed on: it runs there as that container goes with this close.
Its working copy and temporary folder still go, so the programs holding them are ended as at any other close, here and on a computer that runs work (the captain's answer on the review of INF-3447's piece 1).
A successor that is already closed would never run them, so they run at this close instead; one that closes later, even before it started, runs them at its own close.
The line says how many stops and kept jobs went to which task.
A successor already on another computer cannot run them there, so they run at this close instead.
One with no computer yet, as a stronger-model retry has none when its earlier attempt closes, gets them on the computer they were registered on, here or there (below, "On a computer that runs work").
Stops kept in a task's folder here run at its close here whatever computer it ran on, so stops handed to a successor before it started on a computer that runs work, or registered before a task moved off this computer, still run.

## On a computer that runs work

A computer that runs work gives its crewmates the command (the placed spec's `stops`) and keeps their stops in each task's folder there.
Its close order, `inf:session:close`, runs the same sweep there once the conversation, its shell commands and its task channel have closed, and before the home retires the working copy or removes the temporary folder, which both follow that order.
The home names the task that carries the work on when it runs on that same computer or has no computer yet (`carriedTo`),
when the task started (`startedAt`),
and `keeps: "keep"` for a merged or answered close,
for a task still open,
as after a move off that computer (`kept-jobs.md`),
or for one carried on by a task that does not run there,
and the order's answer carries the report (`leftovers`),
which the home takes once (`PlacedCloses.closeThere`):
it records the kept jobs,
then writes the report on the task's timeline with the order it answers (`leftoversOrder`).
A computer answers an order asked again as it answered it first,
and a closed task's order is asked again after each start and at its file cleanup,
so that line, matched by order and report and outlasting a restart, keeps a job removed or forgotten since from being listed, or removed, again.
An order that says nothing on keeps, as from a home without the change, removes them, or hands them on with the stops when it names a task that carries the work on.
With both, the stops go to that task and the jobs stay running; an older version hands both on, and they are decided there by that task's close.

Stops handed there to a task with no computer yet wait in its folder on that computer (`HandedAhead`, `src/core/placed/handedAhead.ts`).
A start there finds them as its own.
Another computer chosen for the task,
its start here,
or a close before any start,
leaves them to the leftover rule (`PlacedCopies.retireLeftover`),
which runs them there at once,
or at the next contact after a restart of the app;
until then that rule leaves the folder alone.
That task's crewmate, which started none of what they stop, hears nothing of them; the task's timeline names them.
A close there of a task still open that ran a stop, ended a program or left a job running also tells the task's crewmate what it did, once per close order, as guidance its next turn carries (`left-computer-leftovers`, `TaskMoves.tellLeftComputer`): what ran or stopped there is not started again for it; what did not stop may still run there, with no record a cleanup look finds, since the task's folder there is removed with what that close kept in it, so the crewmate names it in its report; and a job left running stays listed under Kept running.
The report's kept jobs are recorded at the home under that computer, once per kept folder.
The placed spec's `keeps` grants the command's `keep` there: the home sends true to a computer that lists the change, and false to one that runs as another user on the home's own computer, whose crewmate hears that refusal; a computer the home sent nothing refuses a keep too.
Every close order the home sends goes through that one sender: the close of a closed task, the close before a task's working copy there is retired after it moved off that computer (`PlacedCopies.retireMoved`), and the close of a leftover a computer holds for a task the home no longer records there (`PlacedCopies.retireLeftover`).
The same holders are left alone there: the computer's own run and what it started, a group another task still open there declared, a program running before the task started, and a shared machine.
A leftover close after the task's record was purged carries no start time, so there every program holding the task's folders is ended, a shared machine excepted.
It also says `keeps: "keep"`,
as for any task the home has no record of,
so its kept jobs keep running there,
listed under that computer for good:
as the record of kept jobs says,
retention's purge of a task removes none of them.
The home takes that close's answer once per close order while it runs,
its feed lines and kept jobs alike,
though the leftover rule asks the close again at every contact while the task's folder there stays,
so a job the person removed or forgot is not listed again.
A computer without the change gets neither, and its tasks keep today's close.

## A first mate's move

A first mate that moves to another computer (`docs/devices.md`,
"Moving the first mate") leaves each kept job running where it runs,
in its kept folder at its path,
and each task's stops and keeps with the computer that registered them.

- The record of kept jobs, `kept/jobs.json`, crosses with the record (`crossesInMove`, `src/core/homeMove/record.ts`), and a copy holds it too (below, "A takeover").
  No kept folder crosses, and no task's `stops.json`.
- At the stop,
  the old home waits for the closes' sweeps already begun,
  so each job one keeps is recorded (`LeftoverPrograms.allSettled`),
  then names each job it ran itself under the entry it makes for itself as a computer that runs work (`KeptJobs.leave`);
  a move that does not finish names them its own again (`KeptJobs.stay`),
  and its undo goes on even when that list cannot be written.
  As the record arrives, the destination names each job recorded on itself as its own (`handOverKeptJobs`, `src/core/homeMove/handOver.ts`), and an arrive it undoes puts the file back as it came.
  A job on any other computer stays listed there, so Kept running lists every job under the computer it runs on.
- The old home's kept folders stay in `<userData>/kept`,
  which its work answers Kept running's orders for while no first mate lives in that data folder (`keptRoots`,
  `src/core/tasks/keptRunning.ts`);
  the destination's stay in its work's `kept`,
  which its work never sets aside (`KEPT_IN_WORK`).
- Once the old home's record goes aside,
  each task's stops and keeps there go to that task's folder in its own work,
  after any that folder holds (`takeStopsLeftHere`,
  `src/core/homeMove/leavingStops.ts`),
  under the work folder's lock;
  while a run already holds it they stay in the set-aside record.
  The new home then finds the folder as one a task left there and closes it (`PlacedCopies.retireLeftover`):
  the stops run on that computer,
  and a task still open leaves each keep running,
  recorded under that computer as kept until the task's close (above,
  "A job the captain asked to keep").
- On the destination,
  the stops and keeps its work holds for a task come after the first mate's own for it (`docs/devices.md`,
  "The work already there"),
  so the task's close there runs or decides them.
- What the old home's closes could not stop stays on it too:
  no task's `leftovers.json` crosses (`staysWithComputer`, `src/core/homeMove/record.ts`),
  and at the same step as the stops each task's list goes to its folder in the work's `first-mate-left`,
  after what that folder keeps (`takeKept`, `src/core/tasks/leftBehind.ts`).
  The work lists it as that computer's own (`LeftBehindHere`, "What a close leaves"),
  though the task never ran in that work,
  and a cleanup look there acts on it;
  the folder goes once a look has cleared it.
  At the stop,
  each unresolved close report saved for the old home names the entry it made for itself (`TaskService.moveLeftoverNotes`),
  so the memory warning names those leftovers under the old home,
  and a move that does not finish names them its own again.
  A first mate that comes back to that computer takes each list into its own task folders again,
  and those reports with it (`bringFirstMateLeft`, `src/core/homeMove/handOver.ts`).

A first mate that joins the work service a move left beside it (`docs/devices.md`,
"Work a move left beside the first mate") hands that work over the same way,
so the service's jobs keep running in their folders and are this computer's from then on.

## A takeover

A computer that takes over from its kept copy (`docs/devices.md`,
"Taking over") follows the rule a move does:
each kept job stays listed under the computer it runs on,
and each task's stops and keeps stay with the computer that registered them,
since a stop's command was written for that computer.
The takeover makes this of the files it lays out from the copy,
before they arrive (`takeOverKept`, `src/core/standby/takeOverKept.ts`):

- The copy holds the record of kept jobs.
  Each job the old home ran itself goes under the old home's way back,
  the entry it returns as (`devices/returning.json`, `docs/devices.md`,
  "An old home that returns"),
  which carries the old home's own name;
  the arrive's hand-over names this computer's own jobs as its own,
  and a job on any other computer stays listed there.
- Each task's `stops.json` goes,
  and the task's folder keeps what it registered on the old home in `stops-left-with.json` (`src/core/tasks/stopsLeftWith.ts`):
  each stop's label,
  never its command,
  and each keep.
  Nothing on the new home runs them.
- Each task's `leftovers.json` goes,
  since the old home's own record keeps it for its work when it returns (above, "A first mate's move"),
  and each unresolved close report saved for the old home names its way back;
  with no way back those reports leave the notices,
  as its jobs leave the list.
- The task's close on the new home names each of those stops as not run there,
  and records each keep as a job on the old home,
  kept until the task's close,
  which then decides it as it decides a job the task left on a computer it moved off (above,
  "A job the captain asked to keep").

An old home that returns steps down (`docs/devices.md`,
"An old home that returns") and takes each task's stops and keeps from its set-aside record into its own work, as after a move (`takeStopsLeftHere`),
and so with what its closes could not stop.
The new home closes each such task folder as one a task left there (`PlacedCopies.retireLeftover`),
so the stops run there,
and that close order's answer takes what the task's folder on the new home keeps for that computer off it (`PlacedCloses.closeThere`).
Its kept folders answer Kept running's orders,
since no first mate lives in its data folder then.
A task the new home has no record of,
such as one the old home started after its copy's last change,
gets a close order that keeps its kept jobs running:
no close on the new home could ever decide them,
so they stay listed under the old home for good,
and Activity names the stops that ran there and the jobs it keeps (`feedUnrecordedTaskStops`, `feedUnrecordedTaskJobs`).

The rule holds in every order of takeover, close and return:
a stop or kept job the old home registered runs its command only on the old home,
and a kept job there goes only by a close that discards its task.
`src/core/tasks/takeoverCommandsStay.bounded.test.ts` runs every case of way back or none,
the task open, merged, discarded or never recorded on the new home,
and the old home returning before the close, after it or never.

A copy carries the record of kept jobs only to a computer whose version lists `standby-kept-jobs` (`src/shared/contract-changes/standby-kept-jobs.md`),
and a copy hands it to another copy only when that one lists it too:
a computer from before would take the old home's jobs for its own on a takeover,
and run their Check and Remove there.
A computer that takes up the change later gets the record at its next hello.
A takeover that brings in a newer copy holding no record of kept jobs,
as from a computer from before or one updated after the old home was lost,
takes the record from its own copy instead,
when both name the same way back.

An old home that never returns stays listed under its name, out of reach:
Check reads that it cannot reach that computer,
a Remove that cannot reach it keeps the job listed,
and Forget takes it off.
Its stops never run,
and the task's close says so.

A copy from an old home that kept no way back,
from a version before the way back,
gives its jobs no computer to be listed under:
they leave the list,
and Activity names them once at the new home's first start (`kept/left-out.json`, `devicesTakeOverKeptLeftOut`).
The task's close still names its stops and keeps as not run,
and records none of them.

## A page's saved start

A program the host started from a page's saved start (`docs/task-browser.md`, "Starting a page again") is the host's own, not the crewmate's: it needs no registered stop, and the host stops it when the task's browser stops (at the end of a crewmate's turn, if the browser stopped during one), at the task's close before the sweep, and when Infinitary quits.

## What it leaves alone

The programs of open tasks and their heavy-run bookings (`docs/heavy-runs.md`),
programs that hold no closed task's folder,
are in no closed task's group and were never registered,
programs already running before the task started,
the programs of tasks closed before this shipped,
which it only names,
and a virtual machine or container runtime other work may share ("A shared machine").
It never sweeps by age and never reaches other programs on the computer.
Any other program holding the task's working copy or temporary folder is ended at close whoever started it,
including a terminal or editor a person opened there after the task started (the captain's answer on the review of INF-3447's piece 1).
