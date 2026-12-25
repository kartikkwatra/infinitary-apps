# Own-main package build

`build-patched.sh` builds an Arch package (`infinitary-bin`) from the tip of a branch of this repository, with no replay step: nothing is cherry-picked, so the branch must already hold every change the package needs.

Until `main` holds the desktop changes, name the working branch that does in `PATCHED_REF`; the default, `main`, builds the makers' release without them.

    PATCHED_REF=my-branch ./own-main-build/build-patched.sh v0.8.20
    ./own-main-build/build-patched.sh v0.8.20   # once main holds the changes

The argument is the upstream release tag the branch contains; it sets the package version. The package's release number is 1 followed by the count of commits the branch holds past that tag, so each build sorts above the one before it.

Environment, all optional: `PATCHED_REF` (default `main`), `PATCHED_REPO` (default this repository), `PATCHED_OUT` (default `~/.cache/infinitary-patched/packages`), `PATCHED_CACHE` (default `~/.cache/infinitary-patched`).

The script installs nothing and runs no `sudo`. Installing the package is a separate step.
