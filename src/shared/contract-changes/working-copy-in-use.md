`inf:working-copy:retire` takes the optional `tellInUse`, and to a request that carries it answers `{ refused: "in-use", reason }` for a working copy a program is using, which stays whole there.
The answer is not kept under the order's id, so the home asks again with the same order at the next contact.
A home sends `tellInUse` only to a computer that lists the change.
Without it, a computer with the change refuses in words, which the home reads as any refusal to remove a copy, and an older computer deletes the files in the copy that no program holds.
