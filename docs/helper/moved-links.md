# A moved task's links

A started task's pack keeps a link as a link (`docs/helper.md`, "Moving a started task"; `src/core/workspace/workMove.ts`),
with two exceptions.

- **Staged skills stay behind.**
  The skills each session stages are links into the folders of the computer they were staged on.
  Nothing reads them after their session,
  and the next session stages its own,
  so the pack leaves them out and an arriving pack that holds them,
  as an older version's does,
  has them skipped (`isStaging`, `src/core/session/stagingFolders.ts`).
- **A Windows user who may not make a link** (`makeLink`).
  A standard account without Developer Mode may make a junction to a folder and no other link.
  A carried link to a folder,
  in the task's own folders or kept from what git ignores,
  becomes a junction there.
  Any other becomes what git itself writes for a link on such a computer:
  a small file holding where the link leads.

An uncommitted link in the project takes that second form there even when it leads to a folder,
since git reads a junction as a folder of files.
It also arrives staged,
since git's index is then all that says it is a link:
committed there or moved on,
it is a link again.
The check that what arrives is what left reads the index without those links,
and the working tree with them.

`src/core/workspace/workMove.links.integration.test.ts` holds this with Windows' refusal stood in for.
