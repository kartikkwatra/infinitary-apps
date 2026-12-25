# Own-main package build

`build-patched.sh` builds an Arch package (`infinitary-bin`) from the tip of a branch of this repository, with no replay step: nothing is cherry-picked, so the branch must already hold every change the package needs.

Until `main` holds the desktop changes, name the working branch that does in `PATCHED_REF`; the default, `main`, builds the makers' release without them.

    PATCHED_REF=my-branch ./own-main-build/build-patched.sh v0.8.21 1
    ./own-main-build/build-patched.sh v0.8.21 1   # once main holds the changes

The first argument is the upstream release tag the branch contains. The second is which build of that release this is: 1 for the first, one more for each later build, and 1 again on the next release. `v0.8.21` and `1` make package `0.8.21.1`, which sorts above 0.8.21 and below 0.8.22. The Android release workflow takes the same build number, so both apps carry one version.

The app inside keeps the three-number version: its update check, release notes and paired computers compare it and cannot read four numbers. The build number is stamped into the package's `package.json` as `infinitaryPatchedBuild`, and Settings, General, Version shows all four.

Environment, all optional: `PATCHED_REF` (default `main`), `PATCHED_REPO` (default this repository), `PATCHED_OUT` (default `~/.cache/infinitary-patched/packages`), `PATCHED_CACHE` (default `~/.cache/infinitary-patched`).

The script installs nothing and runs no `sudo`. Installing the package is a separate step.
