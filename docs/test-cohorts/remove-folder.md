# The test of a folder's removal

`tests/helpers/removeFolder.test.ts` starts a Node child that removes the 4,000 empty files of a folder while the test removes the folder.
Its budget is the 5 s default.
Only a run on Linux fails when the removal stops part-way, since a Mac's goes past a file already gone (`docs/testing/leftover-run-folders.md`).
