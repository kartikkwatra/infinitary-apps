# Own-main builds

`build-patched.sh`, which the sections below describe except "The Mac build", builds an Arch package (`infinitary-bin`) from the tip of `main`, which holds an upstream release and every patch of ours.
Nothing is cherry-picked or replayed.
`install-patched.sh <package file>` installs that package into the home folder with no root.
What the patches are, and how installing works, is in [Our copy of Infinitary](../docs/our-copy.md).

    ./own-main-build/build-patched.sh v0.8.23 4

The first argument is the upstream release tag `main` contains.
The second is which build of that release this is: 1 for the first, one more for each later build, and 1 again on the next release.
`v0.8.23` and `4` make package `0.8.23.4`, which sorts above 0.8.23 and every earlier build of it, and below 0.8.24.
Android releases count their own builds, so the two apps can carry different numbers.

The app inside keeps the three-number version: its update check, release notes and paired computers compare it and cannot read four numbers.
The build number is stamped into the package's `package.json` as `infinitaryPatchedBuild`, and Settings, General, Version shows all four.

## The Mac build

`.github/workflows/mac-patched-build.yml` builds the Mac app on GitHub, and its artifact carries `install-mac.sh` and `swap-mac.sh`, which install it ([Our copy of Infinitary](../docs/our-copy.md), "Installing the Mac app").

## Settings

Each is an optional environment variable:

| Name | What it sets | Default |
| --- | --- | --- |
| `PATCHED_REF` | The branch or commit to build | `main` |
| `PATCHED_REPO` | The repository to build from | This repository |
| `PATCHED_OUT` | Where the package goes | `~/.cache/infinitary-patched/packages` |
| `PATCHED_CACHE` | Downloads, build caches and the temporary working copy | `~/.cache/infinitary-patched` |

The script reads the local `main` and the release tag, so bring `main` up to date first and fetch the tag from upstream where it is missing ([Our copy of Infinitary](../docs/our-copy.md) gives the command).
It builds in a working copy of its own and removes it at the end, so the checkout it runs from is not touched.

## What it needs

- An x64 Arch Linux computer with `git`, `curl`, `gpg`, `bsdtar`, `makepkg`, `pnpm` and Go.
- Memory for the app build step: it has run out on a busy computer, and 8 GB was enough for it.
  On a computer that runs tasks, each heavy step takes its own place in the heavy-run line ([Our copy of Infinitary](../docs/our-copy.md), "Building the desktop package").

It downloads Node 24 itself, and `libcrypt.so.1` from Arch's own packages where the computer has none, each checked before use.

Neither script runs `sudo`; `build-patched.sh` installs nothing.
