# The phone's generated files

Git holds none of the files the phone generators write under `ios/` and `android/`:
the string files and typed messages,
the contract,
theme and scene files,
the card and panel hosts with their fonts,
the Settings bundles and the package tests' fixtures (`PHONE_FILES` in `scripts/phone-files.ts`,
which `.gitignore` lists).
The Tailscale notice stays committed,
since writing it needs Go and the helper's modules,
and so does `scripts/phone-card-modules.generated.json`,
the record of the hosts' modules the phone chooser reads.

`node scripts/phone-files.ts` writes them all,
first removing the ones already there.
A generator that fails leaves none written and fails the command.
A set stays as it was written:
after changing a source it is written from, or bringing a branch up to date with `main`, run the command again before building a phone app or running the tests that read it.
A catalog problem does not stop the write: `node scripts/generate-messages.ts --check` names it.

## Who writes them

An install writes none.
Whatever needs them runs the command with `--if-none`,
or calls `writePhoneFiles` with `unlessWhole`,
which writes them only when no whole set is written:

- `pnpm check`,
  so a generator that refuses its sources fails the check, on a batch's version too;
- a Vitest run with a test file that reads one through `phoneFile` (`tests/helpers/phoneFiles.ts`):
  the global setup writes them once, before the workers start and inside the run's place in the load line,
  and a test that opens a file any other way finds none in a new checkout;
- every Gradle build, through the `phoneFiles` task in `android/build.gradle.kts`;
- the iPhone gate and its shared build (`scripts/test-phone.ts`, `scripts/phone-build.ts`).

Xcode and `swift test` cannot run the generators,
so the iPhone package's `shim.c` stops a build that has no whole set and names the command to run.

In CI a phone build has them written before it starts:
by `phone.yml`'s `request` job on Linux,
which hands them to the phone Macs as the `phone-files` artifact;
through `.github/actions/phone-files`,
which installs without package install scripts and writes them, in the jobs that run Gradle;
and by the command itself in the iPhone release and the Android emulator journeys.
The phone and Android choosers compare two versions by what each version's own generators write (`phoneVersion` in `scripts/phone-files.ts`):
the checked-out version's in place,
an earlier one's in a scratch checkout of it,
and a version from before the files left git by the copies it holds.

## A whole set

A writing ends by recording every path it wrote in `.phone-files`,
at the root of the working copy and ignored by git,
and starts by removing that record.
A set is whole when the record is there and so is every file it names.
A writing stopped partway leaves files and no record,
so the next build or check that needs them writes them all again.
Two that start together write them once:
the second waits on `.phone-files.lock` and keeps what the first wrote.

## Why not at install, and why not from a cache

One writing takes about a minute of processor time (56 seconds and 2.2 GB at its peak on an Apple silicon Mac),
and ten or more on a computer busy with other installs,
while most working copies never build or check a phone app.
An install ended by a time limit partway through also left some of the files and none of the later generators'.

Files kept from an earlier writing would need a key that names everything the generators read.
They bundle the card and panel hosts from the desktop's own sources,
so that key is nearly the whole tree:
most changes would miss it,
and one input left out of it would hand a phone build stale files.
