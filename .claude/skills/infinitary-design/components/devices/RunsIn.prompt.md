Whether a project's crew runs its commands in a working copy, in a local container or in a virtual machine.

**Runs in** stands right under Runs on (`RunsOn.prompt.md`) in the Tasks group of a project's page in Settings → Projects.
Runs on names the computer; Runs in names the place on that computer.
The personal workspace has no such row, and it is left out while Runs on is Cloud sandbox.

The title "Runs in", the description "Where its crewmates run their commands.
In a container or a virtual machine, commands reach the network and the task’s own copy and folders, not the computer’s other files.
The app that runs it must be installed and running on each computer that runs its tasks, or they do not start.
A computer’s first virtual machine downloads its system, often tens of gigabytes.
Antigravity models cannot work in a container or a virtual machine.
Tasks already started keep what they have.", and one native select, the same as Runs on.
It lists "Working copy", the default, then the group "Local container" with "Docker", "Podman" and "Apple container", then the group "Virtual machine" with "Tart (Linux)" and "Tart (macOS)".
A cloud sandbox is no place on a computer, so it is a choice of Runs on, never of this row.
A value this build does not know stays shown as a disabled option, never as a working copy.

When Runs on names one computer, each app that cannot hold a task there carries why after a gap, the way Runs on marks a computer: "Docker not installed", "Podman not running", "Docker not on Windows yet", or "Tart (macOS) needs a Mac with Apple silicon".
A ready app carries nothing, and a marked one can still be chosen, since the app may be installed or started later.
With Automatic, or a computer that is out of reach, gone or older than the read, no app is marked.
The marks are what the computer said when the page opened or Runs on changed, so one can be a moment old; each start checks again.
A start that finds none says which app, on which computer, and what to do.

Collapsed, a project adds where its commands run after its other words: "commands in Docker" or "commands in Tart (Linux)".
A working copy adds nothing.

Never secure or isolated: the row says what commands reach, and promises no more.
