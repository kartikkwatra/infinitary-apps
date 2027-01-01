# What an install builds from source

No package an install builds today needs Node's headers,
so an install on a developer's computer needs neither Python nor a writable node-gyp cache.
The build of better-sqlite3 is off in `pnpm-workspace.yaml` (`allowBuilds`),
since the Node-API builds the package carries load as they are.
`ci.yml` still builds it from source on purpose, as `docs/testing.md` says beside the Linux headers.
