# Another user's tasks and the other computers

A task on a computer that runs as another user on the home's own Mac reads files on two computers:
its own,
with its own tools,
and the home,
as that user (`docs/files.md`,
"Another user on this Mac").
Files on every other computer are closed to it, another user on the same Mac included.

- `ls` and `get` are refused alike, in words that say to report what the task needs with `needs_firstmate`, so the first mate gets it.
- The bare command shows each of those computers as `closed to this task`, whatever its reach.
- `FileRouter.reachOf` (`src/core/files/fileRouter.ts`) is the one owner of which computers a task may read.
  The home decides it before it reads a file or asks a computer for one, so it holds whatever version that computer runs and whether or not it is in reach.

## How the home knows

Before each command of a task on a computer that runs work, the bare one included, the home finds whether that computer reads the home's own disk (`FileRouter.runnerOf`).

- A computer the devices list has on the home's own Mac runs there as another user and is not asked (`DevicePairing.onThisMac`:
  as it joined,
  or for one listed before the list kept that,
  from where its connection dials from now).
- The home asks every other one now:
  it leaves a fresh folder that every user of its machine can read,
  and that computer lists it with `inf:files:list`,
  the order it lists any folder by (`readsThisDisk`,
  `src/core/files/sameDisk.ts`).
  A computer that lists it runs on the home's machine as another user, and its task has that user's reach.
  One with nothing there is a computer of its own, and its task keeps the full reach.
  So is a Mac or Linux computer that asks for a full path when a home on Windows names its folder:
  a Windows path is none of its own.
- Any other answer, and none, says neither: nothing is read, and the task is told to ask again.
  So is a task on a computer whose own person has yet to say yes to file orders (`docs/managed-policy.md`, "A yes on this computer").

The folder is `placeLocalityChallenge`'s (`docs/devices.md`,
"Where a computer joins from"),
under `/tmp`,
or on Windows in the PC's shared app data folder,
usually `C:\ProgramData` (`everyUsersFolder`,
`src/core/platform.ts`),
and it goes once the computer answered.
The answer is kept for that command alone, and costs each command one order to the computer the task runs on.
A container that shares the home's own `/tmp` counts as another user there.

## Tests

- `src/core/files/fileRouter.test.ts`:
  the computers each task is shown as open or closed,
  and a bounded check over every pair of a task's computer and a file's,
  each way the home learns where the task runs,
  each reach a computer can have,
  and both commands:
  a closed computer is asked for nothing and nothing is delivered or noted,
  a computer the devices list has on the home's Mac is not asked where it runs,
  one that does not answer has nothing read for its task,
  and every other task keeps its reach.
- `src/core/files/sameDisk.test.ts`:
  each answer a computer gives about the folder left for it,
  a released computer's own words included,
  and the folder gone after each.
- `src/core/files/sameDisk.windows.integration.test.ts`:
  on a real Windows, that folder readable by every account of the PC, listed and removed.
- `src/core/placed/placedOutside.test.ts`, "for a task whose computer the home asks where it runs":
  the real command in a crewmate's shell on a computer that lists the folder, one that has nothing there and one whose answer says neither.
