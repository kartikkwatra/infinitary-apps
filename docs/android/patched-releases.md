# A fork's patched releases

A fork that carries its own patches publishes them from `.github/workflows/android-patched-release.yml`.
A manual dispatch from the fork's `main` with a build number builds the release APK on the hosted runner,
zip-aligns it for 16 KB pages,
signs it with the committed `android/app/debug.keystore`,
and creates a GitHub release marked Latest named `<stable version>.<build>`,
with version code `STABLE_CODE` times 1000 plus the build number.
It first writes the phone's generated files, which git does not hold ([Phone files](../testing/phone-files.md)).
A push never starts it.
Moving to a new stable release means merging its tag into `main` and editing `STABLE_VERSION` and `STABLE_CODE` in that workflow.
How this fork runs a release, and how a phone gets it, is in [Our copy of Infinitary](../our-copy.md), "Releasing the Android app".
