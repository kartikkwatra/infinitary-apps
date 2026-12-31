# A saved file a Windows account cannot read

`src/core/storage/unreadableFile.windows.integration.test.ts` denies every account reading one throwaway database through `icacls`,
runs the start's check on it and takes the denial back (`docs/saved-data/temporary-folder.md`).
It needs a real Windows, whose answer to a question about access leaves the file's access list out, so it is one of the Windows-only tests (`docs/testing.md`) and skips elsewhere.
