# A task's folder something is mounted in stays, and says why

Before a computer that runs work deletes anything of a task, it reads whether a disk or folder is mounted in it, and leaves what holds one where it is (`src/core/folderMounts.ts`; docs/task-retention.md, "What is mounted in a task's folder").
`inf:session:clean-files` answers the optional `mounts` when some of the leftovers stay for that: `mounted`, or `unknown` when that computer could not read its mounts.
An answer with `mounts` is not final: the home asks again under the same order id, and the computer tries again instead of repeating it.
`inf:working-copy:keep` and `inf:working-copy:retire` take the optional `sayMounts`, with which a working copy that stays for that is answered with `mounts`: nothing was saved, or nothing was removed.
A disk mounted on the copy itself hides its checkout, so its save is what finds it.
Without `sayMounts`, as from an older home, the order fails in words, as every other refusal of it does, so an older home never takes a copy that stays for a saved or removed one.
An older home reads no `mounts` on `inf:session:clean-files`: it notes only what went, and asks again after its next start.
An older computer ignores `sayMounts` and answers as before.
