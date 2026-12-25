# When the Mac file change service uses too much memory

Each Mac that runs work reads the macOS file change service, `fseventsd`, about once a minute without administrator access, but only while an enabled runbook offers the watch (`fseventsd-watch`, which Computer cleanup's manifest names).
With Computer cleanup off, the home asks no computer to read it (the resource order's `{ fseventsd: false }`) and drops a reading an older computer still sends, so no notice, card or note about it appears.
The home remembers each Mac a reading named opted in to the automatic restart (`file-events:opted-in` in settings) and, when Computer cleanup goes off, raises one card per such Mac: Turn automatic restart off runs the off line behind an administrator prompt on that Mac (the `inf:computer:fseventsd-auto-off` order for a Mac that runs work), and Keep it on leaves the job and forgets the Mac.
The prompt opens only on the Mac in front of the person; a Mac not yet in reach, or whose version lacks the order, shows only the Terminal line until it can take the order, and turning Computer cleanup on again withdraws the card.
Turning it off withdraws an open card, except one whose restart prompt is still waiting, which is withdrawn once that prompt's three minutes pass.
The optional daemon reading does not hold up ordinary CPU or memory sampling.
The reading uses the footprint that `top` reports, already including compressed memory, and processor use as a percentage of one core.
The memory warning identifies this footprint separately from task resident memory and swap.
A footprint over 1 GB raises one first-mate notice per process identity and a card naming the Mac and its reading.
A healthy copy typically uses a few megabytes; brief growth can subside, so Infinitary restarts the service on its own only where the person turned on automatic restart, and only past 2 GB.

## Restart on that Mac

Choose Restart file change service on the affected Mac to open the macOS administrator prompt.
That local prompt belongs to macOS; Infinitary receives no password from it.
If that Mac runs the first mate, Restart file change service in a paired computer's window reviews the same one-time command over SSH (`docs/required-actions.md`, "Running from another computer").
The current incident must still name that Mac and process; the first mate records the pending restart before allowing the command and waits for a replacement reading afterwards.
During the SSH run the card in every window says Running over SSH instead of asking for approval in a macOS prompt.
The SSH choice does not install the separate automatic restart job.
Restart from Terminal on the card still gives the manual command for the affected Mac.
All paths check the daemon’s identity and footprint, save a ten-second diagnostic, then recheck identity and ensure the footprint still exceeds 1 GB before signaling it.
An identity mismatch, a healthy reading, or a failed sample does not signal the daemon.
After the sample, the same step sends `SIGUSR1`, which makes the daemon log its client list (each client's process, path count, events and bytes held), and saves the next ten seconds of the daemon's log beside the sample as `fseventsd.clients.txt`; a failure there does not hold up the restart.
The sample and client list stay on that Mac in a private administrator-owned directory under `/private/var/tmp`. macOS starts a fresh copy; the card measures the new footprint before reporting the difference.
The native restart uses the footprint measured immediately before signaling; the SSH restart compares the last reading before the request with the replacement.
The card reports an unconfirmed restart if the replacement cannot be measured within the confirmation window.
Reopening Infinitary does not replay a pending restart.
Do not assume this difference is the change in free RAM or swap.

Restarting does not change your file contents, but applications watching files can miss changes, lose a watch or rescan files.
Infinitary reopens its own long-running Claude Code attachments on their next turn once it observes a new copy, without interrupting the current turn.
It does not reopen other applications’ watches.

## Automatic restart

Automatic restart is off until the person turns it on for one Mac, and it stays per Mac.
The restart card offers Restart and keep it in check beside Restart on a Mac whose reading says the job is off; a computer built before it, whose reading carries no automatic field, is offered only Restart.
That button restarts the service and turns the job on in the same macOS administrator prompt, so it works only on that Mac's own screen; from another computer the card says to press it there.
It is the only place to turn the job on, and the one administrator line the card shows turns it off: `sudo /bin/sh -c '/bin/launchctl bootout system/com.getinfinitary.infinitary.fseventsd-restart; /bin/rm -f /Library/LaunchDaemons/com.getinfinitary.infinitary.fseventsd-restart.plist /Library/PrivilegedHelperTools/com.getinfinitary.infinitary.fseventsd-restart.sh /Library/PrivilegedHelperTools/com.getinfinitary.infinitary.fseventsd-restart'`.
Turning it on adds a system job by the person's choice, where starting Infinitary at boot on a Mac deliberately needs no administrator (`docs/run.md`, "Starting at boot").

The job is fixed text this build writes whole (`src/core/placed/fseventsdAutoRestart.ts`) and one small program it copies: the program and the script in `/Library/PrivilegedHelperTools`, its launchd definition in `/Library/LaunchDaemons` and its log in `/Library/Logs`, each owned by root and writable by nobody else, in folders only root can write.
The job runs the program (`scripts/fseventsd-restart.c`), which hands the script its definition names to the system shell with nothing else passed on.
Login Items names a job after the signed program it runs, so the release signs this program with the app's identity and the definition names the app's bundle id; Login Items then lists the job under Infinitary, while a build from source, signed only on the person's computer, reads as an unidentified developer's.
The program ships in the app's `load-bin`, and the release gate (`scripts/verify-app.sh`) refuses a build whose copy lacks the release signature.
The install copies it and checks the copy against the SHA-256 Infinitary read when it built the command, so a copy changed in between stops the step before anything is replaced.
Every release signs the program afresh, so after an update root's copy differs from the new build's and still reads as on by its release signature.
It reads no setting or file Infinitary or the account could change, and its one argument comes from its root-owned definition, so nothing the app sends reaches what root runs.
Every five minutes launchd runs it, the first time one interval after it loads, so a restart in the same prompt has finished first; one label serves every build on the Mac.
Each run reads the system's own fseventsd (parent launchd, owner root, its system path) and its footprint as `top` reports it.
Past 2 GB, and at least a day after the last attempt its log names, it saves a ten-second sample in a private folder under `/private/var/tmp`, rereads the same copy and its footprint, stops it for launchd to start a fresh copy, and appends one line: the time, `restarted`, the process number and the footprint.
A sample that fails leaves the service running and appends a `failed` line, so the next attempt waits a day.
A link in place of the log stops the run before it writes.

Every Mac's reading says, without administrator access, whether the job is on (its program is this build's own or one a release of Infinitary signed, its script and launchd definition match this build's text, all three belong to root, and launchd holds it) and the log's last line.
When the person chose Restart and keep it in check and the next reading says the job is off, the recovered card says it did not turn on.
A restarted line Infinitary has not seen raises one note naming the Mac, what the old copy held and, once read, what the new copy uses, with the line that turns the job off.
A line already a day old the first time it is read is history and raises nothing.
A restart card the job answered first is withdrawn in place of a second story.
The new copy reopens Infinitary's own Claude Code attachments as any restart does.
