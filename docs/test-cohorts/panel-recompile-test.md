# The panel rescan's parsed files

`src/core/personal/personalExtensions.recompile.test.ts` keeps the 5 s default.
It runs real git and the real panel process at the run's own priority,
and counts the files TypeScript parses while the panels are read again.
