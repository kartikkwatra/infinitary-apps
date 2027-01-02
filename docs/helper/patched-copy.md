# A patched copy's Mac

A Mac running a patched copy, a fork's own build, takes no app from its home (`StartHelperOptions.patchedCopy`), since the home's would be the makers' release in the patched copy's place.
It refuses the update order ([The helper](../helper.md), "Updated by its home"), changing nothing, and answers the download order `failed`.
Only that fork's installer replaces the app there ([Our copy of Infinitary](../our-copy.md), "Building and installing the Mac app").
