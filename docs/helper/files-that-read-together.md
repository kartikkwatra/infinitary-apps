# Files that only read right together

A newer copy of a task's folder is put over an older one file by file in three places:
the work on a computer handed to the first mate arriving there (`bringTaskFolders`),
a moved task's work unpacked where the task was before (`unpackWork`),
and a conversation's history brought home again (`RecordCopy.copyAgain`).
All three take one rule from `src/core/files/heldTogether.ts`, before the first newer file lands, so the order a disk lists files in never matters.

- **A database.**
  The older one's log (`-wal`), shared index (`-shm`) and undo journal (`-journal`) go with it.
  SQLite opens them by name, and would apply an older log to the newer file: its newest rows go, and SQLite's own check may still pass.
  A `-journal` file goes only when it starts as SQLite's does, since a person's own file can end that way.
  In a working copy, a side file git does not ignore stays: the checkout, the moved edits or a first unpacking put it there with the newer file.
- **A log without its database.**
  One that arrives while its database does not stays out of the older database standing there, to which it does not belong.
- **A git folder, bare or not.**
  The older one goes whole, not file by file: a branch in a file of its own wins over the same branch in `packed-refs`, so an older branch file would point the branch back at an older commit.
  The files beside a git folder still come one by one, so one only the older copy holds stays where the crewmate finds it.
- **What goes.**
  A hand-over sets it aside beside the file it belongs to, so the older database and repository still open whole there.
  A task's return deletes it, since all of it crossed when the task left.
  A conversation's history coming home deletes it too, and there it may hold what was written here since:
  a task that moved off a computer out of reach goes on here before its older history comes home.
  The database or branch it belongs to is itself replaced by the one that arrives, so it would have nothing left to read right with.
  Both keep a git folder's `objects`:
  they are named by their content,
  so they agree with the newer ones,
  and a commit made only there stays readable.
- **An empty `refs` folder.**
  A move's pack and a record's copy name files only, and git takes a folder without `refs` for no repository, so both make it again.
